"""One person, AI first: the choice, the suggestion before the answer, and the list by match."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.screening_policy import load_policy
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    TITLE_ABSTRACT,
    consents,
    match_project,
    offer_of,
    reading_project,
    ready_to_read,
    runs,
    save_choice,
    set_criteria,
    turn_on,
    url,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_member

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
