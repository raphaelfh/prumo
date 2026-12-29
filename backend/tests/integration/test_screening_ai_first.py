"""One person, AI first: the choice, the suggestion before the answer, and the list by match."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.screening_policy import load_policy
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    TITLE_ABSTRACT,
    answer,
    ask_findings,
    consents,
    findings,
    match_project,
    new_run,
    offer_of,
    reading_project,
    ready_to_read,
    results,
    runs,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
    views,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_decision, add_member, withdraw_decision

FIRST = {"match": True, "shows": "before"}


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    kicked: list[UUID] = []

    async def kick(run_id: UUID) -> None:
        kicked.append(run_id)

    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", kick)
    return kicked


async def _choice(db: AsyncSession, project_id: UUID) -> tuple[str, bool, str, int | None]:
    latest = (await load_policy(db, project_id)).title_abstract.latest
    assert latest is not None
    return latest.decides, latest.ai_match, latest.match_shows, latest.line


async def _set_line(db: AsyncSession, project_id: UUID, value: int) -> None:
    policy = (await load_policy(db, project_id)).title_abstract.latest
    assert policy is not None
    body = {"phase": TITLE_ABSTRACT, "value": value, "expected_policy_id": str(policy.id)}
    saved = await request(db, MANAGER, "PUT", url(project_id, "ai/line"), body)
    assert saved.status_code == 200, saved.text


# --- the choice -----------------------------------------------------------------------------


async def test_ai_first_is_saved_with_its_consent(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _ = await match_project(db_session, [ABSTRACT])

    bare = await save_choice(db_session, project_id, FIRST)
    consent = await offer_of(db_session, project_id)
    saved = await save_choice(db_session, project_id, FIRST | {"consent": consent})

    assert bare.status_code == 422, bare.text
    assert saved.json()["data"]["title_abstract"]["match_shows"] == "before", saved.text
    assert len(kicks) == 1
    config = await request(db_session, MANAGER, "GET", url(project_id, "config"))
    assert config.json()["data"]["ai"]["title_abstract"] == {"match": True, "shows": "before"}


async def test_moving_from_the_tick_reads_nothing_again(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    kicks.clear()

    first = await save_choice(db_session, project_id, FIRST)
    tick = await save_choice(db_session, project_id, {"match": True, "shows": "after"})

    assert first.json()["data"]["title_abstract"]["match_shows"] == "before", first.text
    assert tick.json()["data"]["title_abstract"]["match_shows"] == "after", tick.text
    assert kicks == [] and len(await runs(db_session, project_id)) == 1
    (consent,) = await consents(db_session, project_id)
    assert consent.ended_at is None
    policy = (await load_policy(db_session, project_id)).title_abstract
    assert policy.decided_anew == (), "when the match shows is no change of who decides"


@pytest.mark.parametrize("ai", [None, {"match": True}], ids=["no word of the AI", "the tick only"])
async def test_a_page_that_does_not_know_ai_first_keeps_it(
    db_session: AsyncSession, ai: dict[str, bool] | None
) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    await save_choice(db_session, project_id, FIRST)

    saved = await save_choice(db_session, project_id, ai)

    assert saved.json()["data"]["title_abstract"]["match_shows"] == "before", saved.text


async def test_two_people_turn_ai_first_into_the_tick(db_session: AsyncSession) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    await add_member(db_session, project_id, "reviewer")
    await save_choice(db_session, project_id, FIRST)
    await _set_line(db_session, project_id, 40)
    assert await _choice(db_session, project_id) == ("one_person", True, "before", 40)

    asked = await save_choice(db_session, project_id, FIRST, decides="two_people")
    saved = await save_choice(db_session, project_id, decides="two_people")

    assert asked.status_code == 422, asked.text
    assert saved.status_code == 200, saved.text
    assert await _choice(db_session, project_id) == ("two_people", True, "after", None)
    await save_choice(db_session, project_id, decides="one_person")
    assert await _choice(db_session, project_id) == ("one_person", True, "after", None)


async def test_turning_the_ai_off_ends_ai_first(db_session: AsyncSession) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    await save_choice(db_session, project_id, FIRST)

    refused = await save_choice(db_session, project_id, {"match": False, "shows": "before"})
    await save_choice(db_session, project_id, {"match": False})

    assert refused.status_code == 422, refused.text
    assert await _choice(db_session, project_id) == ("one_person", False, "after", None)
    assert (await turn_on(db_session, project_id))["match_shows"] == "after"


async def test_the_line_by_hand_stays_when_only_ai_first_changes(
    db_session: AsyncSession,
) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    await _set_line(db_session, project_id, 40)

    await save_choice(db_session, project_id, FIRST)
    assert await _choice(db_session, project_id) == ("one_person", True, "before", 40)
    await _set_line(db_session, project_id, 30)
    assert await _choice(db_session, project_id) == ("one_person", True, "before", 30)

    # Set for other criteria, it counts no more, and a save must not bring it back.
    await set_criteria(db_session, project_id, {"inclusion": ["Children"], "exclusion": []})
    await db_session.commit()
    consent = await offer_of(db_session, project_id)
    tick = {"match": True, "shows": "after", "consent": consent}
    await save_choice(db_session, project_id, tick)
    assert await _choice(db_session, project_id) == ("one_person", True, "after", None)


# --- before the answer ----------------------------------------------------------------------


async def _first_project(
    db: AsyncSession, records: int = 1, *, decides: str = "one_person"
) -> tuple[UUID, list[UUID], UUID]:
    """A project under AI first: (project, assignments, run). Nothing is read yet."""
    project_id, assignments, run = await reading_project(db, [ABSTRACT] * records)
    if decides == "one_person":
        await _save(db, project_id, FIRST)
    else:
        await add_member(db, project_id, "reviewer")
        await _save(db, project_id, decides=decides)
    return project_id, assignments, run


async def _save(db: AsyncSession, project_id: UUID, *ai: Any, **choice: Any) -> None:
    saved = await save_choice(db, project_id, *ai, **choice)
    assert saved.status_code == 200, saved.text


async def _states(db: AsyncSession, who: UUID, project_id: UUID, record: UUID) -> str:
    """Both requests say the same."""
    (listed,) = await results(db, who, project_id, record)
    opened = await findings(db, who, record)
    assert listed["state"] == opened["state"]
    return listed["state"]


async def test_who_may_see_under_ai_first(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await _first_project(db, 3)
    reviewer = await add_member(db, project, "reviewer")
    viewer = await add_member(db, project, "viewer")
    for record in records:
        await store_reading(db, run, record)
    answered, withdrawn, untouched = records
    await add_decision(db, answered, reviewer, "include")
    old = await add_decision(db, withdrawn, reviewer, "include")
    await withdraw_decision(db, withdrawn, reviewer, old)
    await db.commit()

    for record in (answered, withdrawn, untouched):
        assert await _states(db, reviewer, project, record) == "shown"
        assert await _states(db, MANAGER, project, record) == "shown"
        assert await _states(db, viewer, project, record) == "hidden"

    await _save(db, project, {"match": False})
    for record in records:
        assert await _states(db, reviewer, project, record) == "hidden"


async def test_a_held_record_serves_nothing_under_ai_first(db_session: AsyncSession) -> None:
    """Two people answered, and one person decides inside the five minutes."""
    db = db_session
    project, (held, free), run = await _first_project(db, 2, decides="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    for record in (held, free):
        await store_reading(db, run, record, verdicts=("not_met", "not_mentioned"), match=5)
    now = datetime.now(UTC)
    for who in people:
        await add_decision(db, held, who, "exclude", created_at=now)
    await db.commit()
    await _save(db, project, FIRST, decides="one_person")

    for who in (*people, MANAGER):
        assert await _states(db, who, project, held) == "hidden"
        assert await _states(db, who, project, free) == "shown"
        pressed = await findings(db, who, held, show_now=True)
        assert (pressed["state"], pressed["side"], pressed["match"]) == ("hidden", None, None)
    assert {v.assignment_id for v in await views(db, project)} == {free}


async def test_what_ai_first_showed_opens_nothing_after_it(db_session: AsyncSession) -> None:
    """Seen under AI first is not Show now: under the tick the record is hidden again."""
    db = db_session
    project, (record, asked), run = await _first_project(db, 2)
    await store_reading(db, run, record)
    await store_reading(db, run, asked)
    await db.commit()
    assert (await findings(db, MANAGER, record))["state"] == "shown"
    assert (await findings(db, MANAGER, asked, show_now=True))["state"] == "shown"
    marks = {v.assignment_id: (v.what, v.show_now) for v in await views(db, project)}
    assert marks == {record: ("findings", False), asked: ("findings", True)}

    await _save(db, project, {"match": True, "shows": "after"})

    assert await _states(db, MANAGER, project, record) == "hidden"
    assert (await findings(db, MANAGER, asked))["state"] == "shown"


# --- the suggestion --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("side", "verdicts", "match", "shown"),
    [
        ("exclude", ("not_met", "not_mentioned"), 18, "exclude"),
        ("exclude", ("not_met", "not_mentioned"), 50, "unsure"),
        ("exclude", ("met", "not_mentioned"), 18, "unsure"),
        ("include", ("met", "not_mentioned"), 71, "include"),
        ("include", ("met", "met"), 71, "unsure"),
        ("unsure", ("met", "not_mentioned"), 71, "unsure"),
    ],
)
async def test_the_suggestion_comes_with_its_match(
    db_session: AsyncSession, side: str, verdicts: tuple[str, str], match: int, shown: str
) -> None:
    db = db_session
    _, (record,), run = await _first_project(db)
    await store_reading(db, run, record, side=side, verdicts=verdicts, match=match)
    await db.commit()

    read = await findings(db, MANAGER, record)

    assert (read["state"], read["match"], read["side"]) == ("shown", match, shown)


async def test_a_side_is_never_served_without_its_match_or_outside_ai_first(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await _first_project(db, 4)
    read, failed, unread, outdated = records
    await store_reading(db, run, read)
    await store_reading(db, run, failed, outcome="failed")
    await store_reading(db, run, outdated)
    await db.commit()

    async def sides() -> dict[UUID, tuple[str, Any]]:
        """And a list gives none, whatever the choice."""
        assert '"side"' not in json.dumps(await results(db, MANAGER, project, *records))
        opened = {i: await findings(db, MANAGER, i) for i in records}
        return {i: (found["state"], found["side"]) for i, found in opened.items()}

    assert await sides() == {
        read: ("shown", "include"),
        failed: ("not_scored", None),
        unread: ("not_read", None),
        outdated: ("shown", "include"),
    }

    # Read with earlier criteria: it keeps its match as history, and suggests nothing.
    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    assert await sides() == {
        read: ("outdated", None),
        failed: ("not_read", None),
        unread: ("not_read", None),
        outdated: ("outdated", None),
    }
    await _save(db, project, {"match": True, "consent": await offer_of(db, project)})
    again = await new_run(db, project)
    await store_reading(db, again, read, verdicts=("met",), said=(None,), quotes=((),))
    await db.commit()
    assert (await sides())[read] == ("shown", "include")

    # The tick shows the match after the answer, and never the side.
    await _save(db, project, {"match": True, "shows": "after"})
    await answer(db, MANAGER, read, "include")
    assert (await sides())[read] == ("shown", None)
    pressed = await ask_findings(db, MANAGER, unread, show_now=True)
    assert pressed.json()["data"]["side"] is None
