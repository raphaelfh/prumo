"""Second look: what is listed, for whom, and how it is settled without telling anybody else."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.services.screening_review_service import excluded_article_ids, included_article_ids
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    answer,
    code,
    findings,
    new_run,
    reading_project,
    ready_to_read,
    results,
    save_choice,
    store_reading,
    url,
    views,
)
from tests.integration.helpers.ai_walk import blanked, seen
from tests.integration.helpers.screening_ai_fixtures import add_view, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    withdraw_decision,
)

AGAINST = ("not_met", "not_mentioned")
LONG_AGO = datetime.now(UTC) - timedelta(days=2)


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _listed(db: AsyncSession, who: UUID, project: UUID) -> list[dict[str, Any]]:
    path, body = url(project, "ai/differences"), {"phase": "title_abstract"}
    response = await request(db, who, "POST", path, body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _ids(db: AsyncSession, who: UUID, project: UUID) -> list[str]:
    return [row["assignment_id"] for row in await _listed(db, who, project)]


async def _read(db: AsyncSession, who: UUID, record: UUID) -> dict[str, Any]:
    response = await request(db, who, "GET", f"/api/v1/screening/assignments/{record}")
    return response.json()["data"]


async def _rule(db: AsyncSession, who: UUID, record: UUID, decision: str, **body: Any) -> Response:
    read = await _read(db, who, record)
    mine, theirs = read["my_decision"], read["peer_decisions"]
    path = f"/api/v1/screening/assignments/{record}/arbitration"
    ids = [d["id"] for d in ([mine] if mine else []) + (theirs or [])]
    return await request(
        db, who, "POST", path, {"ruled_on_decision_ids": ids, "decision": decision, **body}
    )


async def _rows(db: AsyncSession, record: UUID) -> int:
    stmt = select(func.count()).where(ScreeningDecision.assignment_id == record)
    return (await db.execute(stmt)).scalar_one()


async def _excluded(db: AsyncSession, **reading: Any) -> tuple[UUID, UUID, UUID]:
    """(project, record, run): the manager excluded what was read before, by default with
    nothing against it."""
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record, at=LONG_AGO, **reading)
    await add_decision(db, record, MANAGER, "exclude")
    await db.commit()
    return project, record, run


# --- what is listed ------------------------------------------------------------------------


async def test_an_exclusion_with_nothing_against_is_listed(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db, verdicts=("met", "unclear"))
    mine = (await _read(db, MANAGER, record))["my_decision"]["id"]
    settle = {"by": "answer", "confirms_decision_id": mine}
    assert await _listed(db, MANAGER, project) == [
        {"assignment_id": str(record), "unclear": ["Animal study"], "settle": settle}
    ]
    assert [v.what for v in await views(db, project)] == ["second_look"]
    # A colleague who never answered, and a viewer, read an empty list.
    for role in ("reviewer", "viewer"):
        assert await _listed(db, await add_member(db, project, role), project) == []
    # Opened, it says the same.
    assert (await findings(db, MANAGER, record))["settle"] == settle


async def test_opening_a_listed_record_marks_it_as_second_look(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    assert (await findings(db, MANAGER, record))["settle"]["by"] == "answer"
    assert {v.what for v in await views(db, project)} == {"findings", "second_look"}


@pytest.mark.parametrize(
    "reading",
    [
        {"verdicts": AGAINST},
        {"verdicts": ("met", "met")},
        {"verdicts": ("unclear", "not_mentioned"), "said": ("not_met", None)},
        {"outcome": "failed"},
    ],
    ids=["not_met", "exclusion_met", "lost_against", "failed"],
)
async def test_a_lost_finding_against_is_not(
    db_session: AsyncSession, reading: dict[str, Any]
) -> None:
    db = db_session
    project, record, _run = await _excluded(db, **reading)
    assert await _listed(db, MANAGER, project) == []
    assert (await findings(db, MANAGER, record))["settle"] is None


async def test_a_newer_reading_does_not_clear_it(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    await store_reading(db, await new_run(db, project), record, verdicts=AGAINST)
    await db.commit()
    assert await _ids(db, MANAGER, project) == [str(record)]


async def test_only_the_newest_reading_before_the_answer_counts(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    again = await new_run(db, project)
    await store_reading(db, again, record, verdicts=AGAINST, at=LONG_AGO + timedelta(hours=1))
    await db.commit()
    assert await _listed(db, MANAGER, project) == []
    await store_reading(db, await new_run(db, project), record)  # and a later one lists it
    await db.commit()
    assert await _ids(db, MANAGER, project) == [str(record)]


async def test_one_who_had_seen_it_is_not_asked(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await db.commit()
    assert (await findings(db, MANAGER, record, show_now=True))["state"] == "shown"
    await answer(db, MANAGER, record, "exclude")
    assert await _listed(db, MANAGER, project) == []


async def test_an_order_view_does_not_clear_or_prevent_it(db_session: AsyncSession) -> None:
    """A place in the list is no result seen: placed before the answer the record is listed, and
    placed again before it is answered again it does not count as settled."""
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await db.commit()
    first = {"match": True, "shows": "before"}
    assert (await save_choice(db, project, first)).status_code == 200

    async def order() -> None:
        body = {"phase": "title_abstract"}
        response = await request(db, MANAGER, "POST", url(project, "ai/order"), body)
        assert response.json()["data"]["above"] == [str(record)], response.text

    await order()
    await answer(db, MANAGER, record, "exclude")
    assert [v.what for v in await views(db, project)] == ["order"]
    # The same answer with another reason: without the list below, nobody had seen a result.
    await store_reading(db, await new_run(db, project), record)
    await db.commit()
    await order()
    await answer(db, MANAGER, record, "exclude", rationale="again")
    assert {v.what for v in await views(db, project)} == {"order"}
    assert await _ids(db, MANAGER, project) == [str(record)]
    # Seen there, the next answer settles it.
    await answer(db, MANAGER, record, "exclude", rationale="and again")
    assert await _listed(db, MANAGER, project) == []


async def test_who_had_seen_it_counts_only_behind_the_outcome(db_session: AsyncSession) -> None:
    db = db_session
    project, (one_saw, other_saw), run = await reading_project(
        db, [ABSTRACT] * 2, decides="two_people"
    )
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    for record, seen_by in ((one_saw, people[0]), (other_saw, MANAGER)):
        reading = await store_reading(db, run, record, at=LONG_AGO)
        await add_view(db, reading, record, seen_by, at=LONG_AGO)
        for who in people:
            await add_decision(db, record, who, "exclude")
    await db.commit()
    for who in people:
        assert await _ids(db, who, project) == [str(other_saw)]


async def test_one_whose_answer_no_longer_counts_sees_it_only_if_they_can_rule(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    before, author = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record, at=LONG_AGO)
    for who in (before, MANAGER):
        mine = await add_decision(db, record, who, "include")
        await withdraw_decision(db, record, who, mine)
    await add_decision(db, record, author, "exclude")
    await db.commit()
    assert await _listed(db, before, project) == []
    (row,) = await _listed(db, MANAGER, project)
    assert row["settle"] == {"by": "ruling", "seen_ruling_id": None}
    assert (await _listed(db, author, project))[0]["settle"]["by"] == "answer"


async def test_a_record_answered_at_full_text_is_not_listed(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    article = await db.scalar(
        select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
    )
    (full_text,) = await enroll_articles(db, project, [article], by=MANAGER, phase="full_text")
    assert await _ids(db, MANAGER, project) == [str(record)]
    await add_decision(db, full_text, MANAGER, "include")
    await db.commit()
    assert await _listed(db, MANAGER, project) == []


# --- keeping and changing -------------------------------------------------------------------


async def test_keeping_the_same_answer_stores_a_row_and_clears_it(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    ((row),) = await _listed(db, MANAGER, project)
    confirms = {"confirms_decision_id": row["settle"]["confirms_decision_id"]}
    read = await answer(db, MANAGER, record, "exclude", **confirms)
    assert read["my_decision"]["id"] != confirms["confirms_decision_id"]
    assert await _rows(db, record) == 2
    assert await _listed(db, MANAGER, project) == []
    # Sent twice stores one.
    again = await answer(db, MANAGER, record, "exclude", **confirms)
    assert again["my_decision"] == read["my_decision"]
    assert await _rows(db, record) == 2


async def test_the_door_of_an_answer_takes_no_ruling(db_session: AsyncSession) -> None:
    """One person's own exclusion is answered again; a ruling would close its Undo."""
    db = db_session
    project, record, _run = await _excluded(db)
    (row,) = await _listed(db, MANAGER, project)
    assert row["settle"]["by"] == "answer"
    for decision in ("exclude", "include"):
        refused = await _rule(db, MANAGER, record, decision, seen_ruling_id=None)
        assert (refused.status_code, code(refused)) == (409, "SCREENING_NOT_IN_CONFLICT")
    assert await _ids(db, MANAGER, project) == [str(record)]


async def test_a_record_shown_before_opens_only_while_it_is_listed(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT], decides="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record, at=LONG_AGO)
    for who in people:
        await add_decision(db, record, who, "exclude")
    await db.commit()
    assert await _ids(db, people[0], project) == [str(record)]
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    refused = await _rule(db, people[0], record, "exclude", seen_ruling_id=None)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_NOT_IN_CONFLICT")


async def test_an_equal_answer_without_the_id_stores_nothing(db_session: AsyncSession) -> None:
    db = db_session
    project, record, _run = await _excluded(db)
    mine = (await _read(db, MANAGER, record))["my_decision"]["id"]
    # Before it was shown in Second look, the id alone does nothing.
    await answer(db, MANAGER, record, "exclude", confirms_decision_id=mine)
    assert await _rows(db, record) == 1
    assert len(await _listed(db, MANAGER, project)) == 1
    await answer(db, MANAGER, record, "exclude")
    await answer(db, MANAGER, record, "exclude", confirms_decision_id=str(uuid4()))
    assert await _rows(db, record) == 1


async def test_the_id_does_nothing_on_a_record_that_is_not_listed(
    db_session: AsyncSession,
) -> None:
    db = db_session
    _project, record, _run = await _excluded(db, verdicts=AGAINST)
    mine = (await _read(db, MANAGER, record))["my_decision"]["id"]
    await answer(db, MANAGER, record, "exclude", confirms_decision_id=mine)
    assert await _rows(db, record) == 1


async def test_two_people_see_it_only_when_both_answered_and_either_settles_it(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 2, decides="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    for record in records:
        await store_reading(db, run, record, at=LONG_AGO)
        await add_decision(db, record, people[0], "exclude")
    await db.commit()
    assert await _listed(db, people[0], project) == []
    for record in records:
        await add_decision(db, record, people[1], "exclude")
    await db.commit()
    everything = {str(r) for r in records}
    assert await _listed(db, MANAGER, project) == []
    for who in people:
        rows = await _listed(db, who, project)
        assert {row["assignment_id"] for row in rows} == everything
        assert rows[0]["settle"] == {"by": "ruling", "seen_ruling_id": None}
    for who, record in zip(people, records, strict=True):
        ruled = await _rule(db, who, record, "exclude", seen_ruling_id=None)
        assert ruled.status_code == 200, ruled.text
        everything.discard(str(record))
        for other in people:
            assert set(await _ids(db, other, project)) == everything


@pytest.mark.parametrize("keeps", [True, False], ids=["kept", "changed"])
@pytest.mark.parametrize("moved", [False, True], ids=["as_answered", "after_a_change_of_choice"])
@pytest.mark.parametrize("how", ["one_person", "two_people", "a_ruling"])
async def test_every_listed_record_can_be_kept_and_changed(
    db_session: AsyncSession, how: str, moved: bool, keeps: bool
) -> None:
    db = db_session
    decides = "one_person" if how == "one_person" else "two_people"
    project, (record,), run = await reading_project(db, [ABSTRACT], decides=decides)
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record, at=LONG_AGO)
    await add_decision(db, record, people[0], "exclude")
    if how != "one_person":
        second = "include" if how == "a_ruling" else "exclude"
        await add_decision(db, record, people[1], second)
    if how == "a_ruling":
        await add_ruling(db, record, people[1], "exclude")
    await db.commit()
    if moved:
        other = "two_people" if decides == "one_person" else "one_person"
        assert (await save_choice(db, project, decides=other)).status_code == 200

    (row,) = await _listed(db, people[0], project)
    decision, settle = ("exclude" if keeps else "include"), row["settle"]
    if settle["by"] == "answer":
        confirms = {"confirms_decision_id": settle["confirms_decision_id"]}
        read = await answer(db, people[0], record, decision, **confirms)
    else:
        ruled = await _rule(
            db, people[0], record, decision, seen_ruling_id=settle["seen_ruling_id"]
        )
        assert ruled.status_code == 200, ruled.text
        read = ruled.json()["data"]
    assert read["outcome"]["decision"] == decision
    assert await _listed(db, people[0], project) == []


# --- nothing tells it to who was not shown it --------------------------------------------------


async def test_a_ruling_without_a_second_look_view_is_refused_as_today(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT], decides="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record, at=LONG_AGO)
    for who in people:
        await add_decision(db, record, who, "exclude")
    await db.commit()
    assert (await results(db, people[0], project, record))[0]["unfit"] is not None
    refused = await _rule(db, people[0], record, "exclude", seen_ruling_id=None)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_NOT_IN_CONFLICT")
    assert refused.json()["error"]["message"] == "This article is not in conflict."
    assert len(await _listed(db, people[1], project)) == 1  # a colleague's look opens nothing
    assert (await _rule(db, people[0], record, "exclude")).status_code == 409


async def test_the_record_read_the_answer_reply_and_the_refusal_are_equal_with_and_without_an_ai_difference(  # noqa: E501
    db_session: AsyncSession,
) -> None:
    db = db_session
    stories = []
    for verdicts in (None, AGAINST, ("met", "not_mentioned")):
        project, (record,), run = await reading_project(db, [ABSTRACT], decides="two_people")
        people = [await add_member(db, project, "reviewer") for _ in range(2)]
        if verdicts is not None:
            await store_reading(db, run, record, verdicts=verdicts, at=LONG_AGO)
        for who in people:
            await add_decision(db, record, who, "exclude")
        await db.commit()
        path = f"/api/v1/screening/assignments/{record}"
        mine = (await _read(db, people[0], record))["my_decision"]["id"]
        same = {"decision": "exclude", "confirms_decision_id": mine}
        story = [
            await request(db, people[0], "GET", path),
            await request(db, MANAGER, "GET", path),
            await request(db, people[0], "POST", f"{path}/decisions", same),
            await request(db, people[0], "POST", f"{path}/decisions", {"decision": "include"}),
            await _rule(db, people[0], record, "exclude", seen_ruling_id=None),
            await _rule(db, MANAGER, record, "include", seen_ruling_id=None),
            await request(db, MANAGER, "POST", f"{path}/decisions", {"decision": "include"}),
        ]
        stories.append([blanked(seen(reply)) for reply in story])
    assert stories[0] == stories[1] == stories[2]


async def test_nothing_served_tells_the_side_of_an_unanswered_record(
    db_session: AsyncSession,
) -> None:
    """Asked for before the answer, the reply says how many match lower, and never which side
    of the line it is on nor that it fits an answer."""
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 22)
    for i, record in enumerate(records):
        await store_reading(db, run, record, match=10 + i)
    for record in records[1:12]:
        await add_decision(db, record, MANAGER, "include")
    await db.commit()
    (listed,) = await results(db, MANAGER, project, records[0])
    assert (listed["state"], listed["above_line"], listed["unfit"]) == ("hidden", None, None)
    opened = await findings(db, MANAGER, records[0], show_now=True)
    assert opened["state"] == "shown"
    assert not {"above_line", "unfit", "line"} & opened.keys()
    assert (opened["side"], opened["settle"]) == (None, None)


async def test_outcome_included_set_and_prisma_are_equal_with_and_without_the_ai(
    db_session: AsyncSession,
) -> None:
    db = db_session
    stories = []
    for with_ai in (False, True):
        project, records, run = await reading_project(db, [ABSTRACT] * 3)
        for record, decision in zip(records, ("exclude", "include", "maybe"), strict=True):
            if with_ai:
                await store_reading(db, run, record, at=LONG_AGO)
            await add_decision(db, record, MANAGER, decision)
        await db.commit()
        assert len(await _listed(db, MANAGER, project)) == int(with_ai)
        prisma = await request(db, MANAGER, "GET", f"/api/v1/projects/{project}/prisma")
        outcomes = [(await _read(db, MANAGER, record))["outcome"] for record in records]
        sets = (
            len((await included_article_ids(db, project)).ids),
            len(await excluded_article_ids(db, project)),
        )
        stories.append((blanked(seen(prisma)), outcomes, sets))
    assert stories[0] == stories[1]
