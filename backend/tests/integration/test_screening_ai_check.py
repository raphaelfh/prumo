"""The random check of the AI match: who starts it, what it draws, what counts, and its result."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from itertools import permutations
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import ArticleDuplicatePair
from app.models.external_selection import ExternalSelection
from app.models.screening import ScreeningAssignment
from app.models.screening_ai import ScreeningAiCheck
from app.services import screening_ai_only
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.screening_ai_only import start_check
from app.worker.tasks import screening_ai_tasks
from tests.factories.template_factory import TemplateFactory
from tests.integration.helpers.ai_check import (
    AGAINST,
    answer_all,
    ask_check,
    check_project,
    check_read,
    drawn,
    finished,
    missed,
    reading_of,
    start_in,
    started,
)
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    answer,
    code,
    consents,
    new_run,
    ready_to_read,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
    views,
)
from tests.integration.helpers.screening_ai_fixtures import add_view, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project

OPEN = "SCREENING_AI_CHECK_OPEN"
NOT_READY = "SCREENING_AI_CHECK_NOT_READY"
OTHER_CRITERIA = {"inclusion": ["Children"], "exclusion": ["Animal study"]}
#: Past the five minutes in which a pair's answers are held.
SETTLED = timedelta(hours=1)


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _article(db: AsyncSession, assignment: UUID) -> UUID:
    stmt = select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == assignment)
    return (await db.execute(stmt)).scalar_one()


async def _select_elsewhere(db: AsyncSession, project: UUID, assignment: UUID) -> None:
    db.add(
        ExternalSelection(
            project_id=project,
            article_id=await _article(db, assignment),
            source="Registry",
            created_by=MANAGER,
        )
    )
    await db.flush()


async def _hold(db: AsyncSession, project: UUID, kept: UUID, copy: UUID) -> None:
    """The two are possible duplicates of each other that nobody has settled."""
    db.add(
        ArticleDuplicatePair(
            project_id=project,
            article_id=await _article(db, copy),
            kept_article_id=await _article(db, kept),
            certain=False,
            label="title",
            score=1.0,
        )
    )
    await db.flush()


async def _undo(db: AsyncSession, who: UUID, project: UUID, decision_id: Any) -> None:
    body = {"phase": "title_abstract", "decision_id": str(decision_id)}
    response = await request(db, who, "POST", url(project, "undo"), body)
    assert response.status_code == 200, response.text


async def _refused(db: AsyncSession, project: UUID, why: str) -> None:
    """The read says why a check cannot start, and the start is refused for the same."""
    read = await check_read(db, project)
    assert (read["can_start"], read["why_not"]) == (False, why)
    response = await ask_check(db, project, "start")
    assert response.status_code == 409, response.text
    assert code(response) == (OPEN if why == "check_open" else NOT_READY)
    if why != "check_open":
        assert response.json()["error"]["details"] == {"why": why}


# --- the pool -------------------------------------------------------------------------------


async def test_the_pool_leaves_out(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await check_project(db, 22)
    reviewer = await add_member(db, project, "reviewer")
    left_out = dict(
        zip(
            ("answered", "withdrawn", "ruled", "seen", "selected", "work", "bare"),
            records,
            strict=False,
        )
    )
    await add_decision(db, left_out["answered"], reviewer, "include")
    old = await add_decision(db, left_out["withdrawn"], reviewer, "include")
    await withdraw_decision(db, left_out["withdrawn"], reviewer, old)
    await add_ruling(db, left_out["ruled"], MANAGER, "exclude")
    seen = await reading_of(db, project, left_out["seen"])
    await add_view(db, seen, left_out["seen"], reviewer, what="findings")
    await _select_elsewhere(db, project, left_out["selected"])
    template = await TemplateFactory(db, project, MANAGER).create()
    await RunLifecycleService(db).create_run(
        project_id=project,
        article_id=await _article(db, left_out["work"]),
        project_template_id=template,
        user_id=MANAGER,
    )
    await _hold(db, project, records[20], records[21])
    await db.execute(
        text("UPDATE articles SET abstract = '  ' WHERE id = :a"),
        {"a": await _article(db, left_out["bare"])},
    )
    await db.commit()

    pool = (await check_read(db, project))["pool"]
    await started(db, project)
    order = {r.assignment_id for r in await drawn(db, project)}
    assert order & set(left_out.values()) == set()
    # Of two possible duplicates one waits outside the queue.
    assert len(order & {records[20], records[21]}) == 1
    assert len(order) == pool == 22 - 7 - 1


@pytest.mark.parametrize("touched", ["answered", "withdrawn", "ruled", "seen"])
async def test_the_pool_leaves_out_what_stands_for_a_touched_copy(
    db_session: AsyncSession, touched: str
) -> None:
    """The removed copy is the same paper: who answered it, or saw what the AI found in it, would
    answer the kept record with that in mind. Also through a copy that was removed in turn."""
    db = db_session
    project, records, _ = await check_project(db, 14)
    copy, between, kept, *rest = records
    if touched == "ruled":
        await add_ruling(db, copy, MANAGER, "exclude")
    elif touched == "seen":
        await add_view(db, await reading_of(db, project, copy), copy, MANAGER, what="findings")
    else:
        given = await add_decision(db, copy, MANAGER, "include")
        if touched == "withdrawn":
            await withdraw_decision(db, copy, MANAGER, given)
    for gone, into in ((copy, between), (between, kept)):
        await remove_duplicate(db, project, await _article(db, gone), await _article(db, into))
    await db.commit()
    assert (await check_read(db, project))["pool"] == len(rest)
    await started(db, project)
    assert {r.assignment_id for r in await drawn(db, project)} == set(rest)


async def test_an_untouched_copy_leaves_the_kept_record_in(db_session: AsyncSession) -> None:
    db = db_session
    project, (copy, *rest), _ = await check_project(db)
    await remove_duplicate(db, project, await _article(db, copy), await _article(db, rest[0]))
    await add_view(db, await reading_of(db, project, copy), copy, MANAGER, what="order")
    await db.commit()
    assert (await check_read(db, project))["pool"] == len(rest)


async def test_an_order_view_does_not_leave_it_out(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await check_project(db, 10)
    await add_view(db, await reading_of(db, project, records[0]), records[0], MANAGER, what="order")
    await db.commit()
    await started(db, project)
    assert {r.assignment_id for r in await drawn(db, project)} == set(records)


async def test_a_failed_reading_is_in_and_is_never_dropped(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await check_project(db, 10, read=False)
    for record in records[1:]:
        await store_reading(db, run, record, **AGAINST)
    for tried in (run, await new_run(db, project)):  # the second failure counts as handled
        await store_reading(db, tried, records[0], outcome="failed")
    await db.commit()
    check = await start_in(db, project, records)
    assert (await drawn(db, project))[0].suggestion_id is None
    await answer_all(db, MANAGER, records)
    assert (await finished(db, project, check))["result"]["dropped"] == 9


async def test_what_a_start_needs(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await check_project(db, 10)
    await add_decision(db, records[0], MANAGER, "include")
    await db.commit()
    await _refused(db, project, "too_few")

    # A record added later is not read yet.
    article = await make_screening_article(db, project, title="Later", abstract=ABSTRACT)
    (later,) = await enroll_articles(db, project, [article], by=MANAGER)
    await db.commit()
    await _refused(db, project, "not_read")
    assert (await check_read(db, project))["pool"] is None  # not counted, which is not none
    await store_reading(db, run, later)
    await db.commit()
    assert (await check_read(db, project))["can_start"] is True

    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await _refused(db, project, "not_read")
    await set_criteria(db, project, {})
    await db.commit()
    await _refused(db, project, "no_criteria")
    await set_criteria(db, project, CRITERIA)
    await db.execute(
        text("DELETE FROM screening_policies WHERE project_id = :p AND phase = 'full_text'"),
        {"p": project},
    )
    await db.commit()
    await _refused(db, project, "no_full_text")
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    await _refused(db, project, "ai_off")


# --- the draw -------------------------------------------------------------------------------


async def test_the_order_is_stored_before_any_answer_and_never_changes(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    read = await started(db, project)
    order = [r.assignment_id for r in await drawn(db, project)]
    assert [r.position for r in await drawn(db, project)] == list(range(1, 13))
    assert set(order) == set(records)
    assert (read["state"], read["number"], read["pool"]) == ("open", 1, 12)
    assert (read["answered"], read["kept"], read["left_the_review"]) == (0, 0, 0)
    await answer(db, MANAGER, order[3], "exclude")
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    assert [r.assignment_id for r in await drawn(db, project)] == order


def test_the_shuffle_is_the_system_s() -> None:
    """Not a seeded generator, whose draw could be known or tried again."""
    assert start_check.__kwdefaults__ is not None
    shuffle = start_check.__kwdefaults__["shuffle"]
    assert type(shuffle.__self__).__name__ == "SystemRandom"


async def test_every_order_can_come(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    monkeypatch.setattr(screening_ai_only, "KEPT", 3)
    for order in permutations(range(3)):
        project, records, _ = await check_project(db, 3)
        await start_in(db, project, [records[i] for i in order])
        assert [records.index(r.assignment_id) for r in await drawn(db, project)] == list(order)


async def test_only_the_next_25_are_served(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, 30)
    await start_in(db, project, records)
    reviewer = await add_member(db, project, "reviewer")
    viewer = await add_member(db, project, "viewer")
    await db.commit()
    assert (await check_read(db, project, who=reviewer))["next"] == [str(r) for r in records[:25]]
    assert (await check_read(db, project, who=viewer))["next"] == []
    await answer(db, reviewer, records[1], "exclude")
    left = [records[0], *records[2:26]]
    assert (await check_read(db, project, who=reviewer))["next"] == [str(r) for r in left]


# --- what counts ----------------------------------------------------------------------------


async def test_a_gap_stops_the_finish(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, [*records[:4], *records[5:]])
    read = await check_read(db, project)
    assert (read["state"], read["answered"], read["kept"]) == ("open", 4, 4)
    assert (read["waiting_for_me"], read["next"]) == ([str(records[4])], [str(records[4])])
    refused = await ask_check(db, project, "finish", check)
    assert (refused.status_code, code(refused)) == (409, NOT_READY)


async def test_answers_out_of_order_count_when_reached(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=[0])
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[1:10])
    assert (await check_read(db, project))["kept"] == 0
    await answer(db, MANAGER, records[0], "maybe")
    read = await check_read(db, project)
    assert (read["state"], read["answered"], read["kept"]) == ("ready", 10, 10)
    assert (read["next"], read["waiting_for_me"], read["result"]) == ([], [], None)
    result = (await finished(db, project, check))["result"]
    assert (result["answered"], result["kept"], result["dropped"]) == (10, 10, 1)
    assert result["shown_percent"] == 40


async def test_an_eleventh_kept_record_does_not_count(db_session: AsyncSession) -> None:
    """Nor does one that people and the AI exclude alike count as dropped."""
    db = db_session
    project, records, _ = await check_project(db, 13, against=[0, 1, 11, 12])
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, [records[0]], "exclude")
    await answer_all(db, MANAGER, records[1:])
    read = await finished(db, project, check)
    assert read["state"] == "result"
    assert {k: read["result"][k] for k in ("answered", "kept", "dropped")} == {
        "answered": 11,
        "kept": 10,
        "dropped": 1,
    }
    judged = [(r.person_outcome, r.would_drop) for r in await drawn(db, project)]
    assert judged[:2] == [("exclude", True), ("include", True)]
    assert judged[11:] == [(None, None), (None, None)]


async def test_a_record_that_left_is_passed_and_counted(db_session: AsyncSession) -> None:
    """A removed duplicate, a deleted article and one selected elsewhere: each leaves no gap."""
    db = db_session
    project, records, _ = await check_project(db, 14)
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[3:14])
    assert (await check_read(db, project))["kept"] == 0
    await remove_duplicate(
        db, project, await _article(db, records[0]), await _article(db, records[3])
    )
    await db.execute(
        text("DELETE FROM articles WHERE id = :a"), {"a": await _article(db, records[1])}
    )
    await _select_elsewhere(db, project, records[2])
    await db.commit()
    read = await check_read(db, project)
    assert (read["state"], read["kept"], read["left_the_review"]) == ("ready", 10, 3)
    read = await finished(db, project, check)
    assert (read["left_the_review"], read["result"]["answered"]) == (3, 10)


async def test_a_drawn_record_that_becomes_a_possible_duplicate_is_still_served(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    await start_in(db, project, records)
    await _hold(db, project, records[0], records[1])
    await db.commit()
    read = await check_read(db, project)
    assert read["next"][:2] == [str(records[0]), str(records[1])]
    assert read["left_the_review"] == 0
    for record in records[:2]:
        await answer(db, MANAGER, record, "include")
    assert (await check_read(db, project))["kept"] == 2


async def test_undo_of_the_tenth_before_the_finish(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:9])
    tenth = await answer(db, MANAGER, records[9], "include")
    assert (await check_read(db, project))["state"] == "ready"
    await _undo(db, MANAGER, project, tenth["my_decision"]["id"])
    read = await check_read(db, project)
    assert (read["state"], read["kept"], read["next"][0]) == ("open", 9, str(records[9]))
    assert (await ask_check(db, project, "finish", check)).status_code == 409


async def test_an_answer_changed_after_the_result_changes_nothing(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=[0])
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:10])
    before = await finished(db, project, check)
    await answer(db, MANAGER, records[0], "exclude")
    after = await check_read(db, project)
    assert after["result"] == before["result"]
    assert (after["kept"], after["answered"]) == (10, 10)
    # Pressed twice, or by two managers: one result.
    assert (await finished(db, project, check))["result"] == before["result"]
    assert (await ask_check(db, project, "give_up", check)).status_code == 409


async def test_fewer_than_10_in_the_whole_pool_closes(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=range(12))
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:3], "exclude")
    await answer_all(db, MANAGER, records[3:])
    assert (await check_read(db, project))["state"] == "ready"
    read = await finished(db, project, check)
    assert (read["state"], read["ended_how"], read["result"]) == ("closed", "too_few", None)
    assert (read["answered"], read["kept"]) == (12, 9)
    # What the AI would have dropped is told of a result only.
    refused = await missed(db, project, check)
    assert (refused.status_code, code(refused)) == (409, NOT_READY)
    assert refused.json()["error"]["details"] == {"why": "no_result"}
    assert await views(db, project) == []


# --- pause and give up ------------------------------------------------------------------------


async def test_changed_criteria_pause_and_putting_them_back_lets_it_finish(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:9])
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    read = await check_read(db, project)
    assert (read["state"], read["next"][0]) == ("paused", str(records[9]))
    await answer(db, MANAGER, records[9], "include")
    assert (await check_read(db, project))["state"] == "paused"
    refused = await ask_check(db, project, "finish", check)
    assert (refused.status_code, code(refused)) == (409, NOT_READY)
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    assert (await check_read(db, project))["state"] == "ready"
    assert (await finished(db, project, check))["result"]["kept"] == 10


async def test_a_paused_check_can_be_given_up_and_not_finished(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=range(12))
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:4])
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    response = await ask_check(db, project, "give_up", check)
    assert response.status_code == 200, response.text
    read = response.json()["data"]
    assert (read["state"], read["ended_how"], read["result"]) == ("closed", "given_up", None)
    assert (read["answered"], read["kept"]) == (4, 4)
    stored = await db.scalar(select(ScreeningAiCheck).where(ScreeningAiCheck.id == check))
    assert stored is not None and stored.dropped is None
    assert {r.would_drop for r in await drawn(db, project)} == {None}


async def test_the_check_goes_on_when_the_consent_ends(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    check = await start_in(db, project, records)
    (consent,) = await consents(db, project)
    consent.ended_at, consent.ended_why = datetime.now(UTC), "key_lost"
    await db.commit()
    await answer_all(db, MANAGER, records[:10])
    assert (await check_read(db, project))["state"] == "ready"
    assert (await finished(db, project, check))["state"] == "result"


async def test_a_changed_abstract_keeps_the_pinned_reading(db_session: AsyncSession) -> None:
    """Also when the record was read again meanwhile."""
    db = db_session
    project, records, run = await check_project(db, against=[0])
    check = await start_in(db, project, records)
    await db.execute(
        text("UPDATE articles SET abstract = 'Another text.' WHERE id = :a"),
        {"a": await _article(db, records[0])},
    )
    await store_reading(db, await new_run(db, project), records[0])
    await answer_all(db, MANAGER, records[:10])
    assert (await finished(db, project, check))["result"]["dropped"] == 1


# --- another check ----------------------------------------------------------------------------


@pytest.mark.parametrize("ends", ["give_up", "finish", "criteria changed and put back"])
async def test_the_same_criteria_give_no_new_pool(db_session: AsyncSession, ends: str) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    check = await start_in(db, project, records)
    if ends == "finish":
        await answer_all(db, MANAGER, records[:10])
        await finished(db, project, check)
    else:
        assert (await ask_check(db, project, "give_up", check)).status_code == 200
    if ends.startswith("criteria"):
        await set_criteria(db, project, OTHER_CRITERIA)
        await db.commit()
        await set_criteria(db, project, CRITERIA)
        await db.commit()
    read = await check_read(db, project)
    assert (read["pool"], read["why_not"]) == (0, "too_few")
    await _refused(db, project, "too_few")


async def test_new_criteria_and_new_imports_do(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await check_project(db)
    first = await start_in(db, project, records)
    await ask_check(db, project, "give_up", first)
    articles = [
        await make_screening_article(db, project, title=f"New {i}", abstract=ABSTRACT)
        for i in range(10)
    ]
    imported = await enroll_articles(
        db, project, articles, by=MANAGER, enrolled_at=datetime.now(UTC)
    )
    for record in imported:
        await store_reading(db, run, record)
    await db.commit()
    second = await started(db, project)
    assert (second["number"], second["pool"]) == (2, 10)
    assert {r.assignment_id for r in await drawn(db, project)} == set(imported)
    await ask_check(db, project, "give_up", second["check_id"])

    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await turn_on_again(db, project)
    again = await new_run(db, project)
    for record in [*records, *imported]:
        await store_reading(db, again, record)
    await db.commit()
    third = await started(db, project)
    assert (third["number"], third["pool"]) == (3, 22)
    await ask_check(db, project, "give_up", third["check_id"])
    earlier = (await check_read(db, project))["earlier"]
    assert [(e["number"], e["ended_how"]) for e in earlier] == [
        (3, "given_up"),
        (2, "given_up"),
        (1, "given_up"),
    ]


async def test_records_set_aside_during_a_check_make_no_second_pool(
    db_session: AsyncSession,
) -> None:
    """Else a manager could split the records and draw until one part looks good: only new
    criteria, another model, or records imported later give another check."""
    db = db_session
    project, records, _ = await check_project(db, 24)
    aside, kept_in = records[:12], records[12:]
    for record in aside:
        await _select_elsewhere(db, project, record)
    await db.commit()
    check = await start_in(db, project, kept_in)
    await ask_check(db, project, "give_up", check)
    await db.execute(
        text(
            "UPDATE external_selections SET removed_at = now(), removed_by = :u "
            "WHERE project_id = :p"
        ),
        {"p": project, "u": MANAGER},
    )
    await db.commit()
    assert (await check_read(db, project))["pool"] == 0
    await _refused(db, project, "too_few")


async def turn_on_again(db: AsyncSession, project: UUID) -> None:
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    await turn_on(db, project)


async def test_a_second_check_waits_for_the_end_of_the_first(db_session: AsyncSession) -> None:
    db = db_session
    project, _, _ = await check_project(db)
    await started(db, project)
    await _refused(db, project, "check_open")


# --- two people -------------------------------------------------------------------------------


async def test_two_people_count_outcomes_only(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, decides="two_people", against=[2])
    one, two = [await add_member(db, project, "reviewer") for _ in range(2)]
    check = await start_in(db, project, records)
    then = datetime.now(UTC) - SETTLED
    for record in records:
        await add_decision(db, record, one, "include", created_at=then)
    await db.commit()
    assert (await check_read(db, project))["answered"] == 0
    for record in records[1:]:
        await add_decision(db, record, two, "include", created_at=then)
    await add_decision(db, records[0], two, "exclude", created_at=then)
    await db.commit()
    assert (await check_read(db, project))["answered"] == 0  # they differ, and nobody settled it
    await add_ruling(db, records[0], MANAGER, "exclude")
    await db.commit()
    read = await check_read(db, project)
    assert (read["state"], read["answered"], read["kept"]) == ("ready", 11, 10)
    assert (await finished(db, project, check))["result"]["dropped"] == 1


async def test_progress_is_equal_whether_a_colleague_answered_or_not(
    db_session: AsyncSession,
) -> None:
    """The whole reply, for "has not answered" and for "answered, inside the five minutes"."""
    db = db_session
    project, records, _ = await check_project(db, decides="two_people")
    me, colleague = [await add_member(db, project, "reviewer") for _ in range(2)]
    await start_in(db, project, records)
    await answer_all(db, me, records[:4])
    before = await check_read(db, project, who=me)
    assert (before["waits_for_others"], before["waiting_for_me"]) == (True, [])
    held = await answer(db, colleague, records[0], "include")
    assert held["my_decision"] is not None
    assert await check_read(db, project, who=me) == before


async def test_waiting_for_me_holds_only_my_own_passed_records(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, decides="two_people")
    me, colleague = [await add_member(db, project, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project, "viewer")
    await start_in(db, project, records)
    await answer_all(db, me, [records[0], records[2], records[5]])
    await answer_all(db, colleague, [records[8]])
    mine = await check_read(db, project, who=me)
    assert mine["waiting_for_me"] == [str(records[i]) for i in (1, 3, 4)]
    assert mine["waits_for_others"] is False  # their own come first
    theirs = await check_read(db, project, who=colleague)
    assert theirs["waiting_for_me"] == [str(r) for r in records[:8]]
    assert (await check_read(db, project))["waiting_for_me"] == []
    seen = await check_read(db, project, who=viewer)
    assert (seen["waiting_for_me"], seen["next"], seen["waits_for_others"]) == ([], [], False)


# --- the result -------------------------------------------------------------------------------


async def test_answers_after_an_order_view_are_counted_in_the_result(
    db_session: AsyncSession,
) -> None:
    """And those after a result was seen, which only a server rolled back meanwhile shows."""
    db = db_session
    project, records, run = await check_project(db)
    placed = [await reading_of(db, project, record) for record in records[:3]]
    for reading, record in zip(placed, records, strict=False):
        await add_view(db, reading, record, MANAGER, what="order")
    await db.commit()
    check = await start_in(db, project, records)
    await add_view(db, placed[0], records[0], MANAGER, what="findings")
    for record in records[:10]:
        await answer(db, MANAGER, record, "include")
    await add_view(db, placed[1], records[1], MANAGER, what="findings")  # after the answer
    await db.commit()
    result = (await finished(db, project, check))["result"]
    assert (result["placed_before"], result["seen_before"]) == (3, 1)


async def test_every_member_reads_the_result_after_it(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=[4])
    people = {role: await add_member(db, project, role) for role in ("reviewer", "viewer")}
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:10])
    expected = (await finished(db, project, check))["result"]
    assert (expected["dropped"], expected["shown_percent"]) == (1, 40)
    for who in people.values():
        read = await check_read(db, project, who=who)
        assert (read["state"], read["result"]) == ("result", expected)
        assert (read["can_start"], read["why_not"], read["pool"], read["earlier"]) == (
            None,
            None,
            None,
            [],
        )
    (listed,) = (await check_read(db, project))["earlier"]
    assert (listed["dropped"], listed["shown_percent"]) == (1, 40)


async def test_no_reply_before_the_finish_holds_an_ai_figure(db_session: AsyncSession) -> None:
    """Two projects whose AI says the opposite of every record read alike until the finish."""
    db = db_session
    stories = []
    for against in ((), range(12)):
        project, records, _ = await check_project(db, against=against)
        viewer = await add_member(db, project, "viewer")
        check = await start_in(db, project, records)
        names = {str(r): i for i, r in enumerate(records)} | {str(check): "check"}
        story = []
        for step in range(11):
            for who in (MANAGER, viewer):
                body = json.dumps(await check_read(db, project, who=who), sort_keys=True)
                for real, name in names.items():
                    body = body.replace(real, str(name))
                story.append(body)
            await answer_all(db, MANAGER, [records[step]])
        refused = await missed(db, project, check)
        assert (refused.status_code, code(refused)) == (409, OPEN)
        stories.append(story)
    assert stories[0] == stories[1]


async def test_the_missed_records_store_views_and_a_viewer_gets_none(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=[2, 10])
    pinned, excluded = [await reading_of(db, project, records[i]) for i in (2, 10)]
    reviewer = await add_member(db, project, "reviewer")
    viewer = await add_member(db, project, "viewer")
    check = await start_in(db, project, [records[10], *records[:10], records[11]])
    await answer_all(db, MANAGER, [records[10]], "exclude")
    await answer_all(db, MANAGER, records[:10])
    await finished(db, project, check)
    assert await views(db, project) == []

    response = await missed(db, project, check, who=reviewer)
    assert response.status_code == 200, response.text
    assert response.json()["data"] == [
        {
            "assignment_id": str(records[2]),
            "title": "Paper 2",
            "criterion": "Adults",
            "quote": "Adults",
        }
    ]
    (view,) = await views(db, project)
    assert (view.person_id, view.suggestion_id, view.what) == (reviewer, pinned, "findings")
    assert excluded not in {v.suggestion_id for v in await views(db, project)}
    assert (await missed(db, project, check, who=viewer)).status_code == 403

    # A record that waits again is told to nobody who has not answered it.
    theirs = await db.scalar(
        text("SELECT id FROM screening_decisions WHERE assignment_id = :a"), {"a": records[2]}
    )
    await withdraw_decision(db, records[2], MANAGER, theirs)
    await db.commit()
    assert (await missed(db, project, check, who=reviewer)).json()["data"] == []
    assert len((await missed(db, project, check)).json()["data"]) == 1

    assert (await save_choice(db, project, {"match": False})).status_code == 200
    off = await missed(db, project, check, who=reviewer)
    assert (off.status_code, code(off)) == (409, "SCREENING_AI_NOT_IN_PHASE")


async def test_the_missed_records_of_an_earlier_check_are_hidden_while_another_is_open(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await check_project(db, 10, against=[0])
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records)
    await finished(db, project, check)
    articles = [
        await make_screening_article(db, project, title=f"New {i}", abstract=ABSTRACT)
        for i in range(10)
    ]
    now = datetime.now(UTC)  # of the import: the whole test is one transaction
    for record in await enroll_articles(db, project, articles, by=MANAGER, enrolled_at=now):
        await store_reading(db, run, record)
    await db.commit()
    assert len((await missed(db, project, check)).json()["data"]) == 1
    read = await started(db, project)
    assert (read["earlier"], read["result"]) == ([], None)
    refused = await missed(db, project, check)
    assert (refused.status_code, code(refused)) == (409, OPEN)


# --- what stays fixed while it is open ----------------------------------------------------------


async def _change(db: AsyncSession, project: UUID, what: str) -> tuple[int, str | None]:
    """The status of one change that could move who sees, who decides or where people read."""
    policy = (await request(db, MANAGER, "GET", url(project, "policy"))).json()["data"]
    stored = {
        "title_abstract": policy["title_abstract"]["decides"],
        "full_text": policy["full_text"]["decides"],
        "expected_title_abstract_id": policy["title_abstract"]["id"],
        "expected_full_text_id": policy["full_text"]["id"],
    }
    line = {"value": 40, "expected_policy_id": policy["title_abstract"]["id"]}
    path, body = {
        "line": ("ai/line", {"phase": "title_abstract", **line}),
        "full text": ("policy", stored | {"full_text": "none"}),
        "shows": ("policy", stored | {"title_abstract_ai": {"match": True, "shows": "before"}}),
        "tick": ("policy", stored | {"title_abstract_ai": {"match": False}}),
        "who decides": ("policy", stored | {"title_abstract": "two_people"}),
    }[what]
    response = await request(db, MANAGER, "PUT", url(project, path), body)
    return response.status_code, None if response.status_code == 200 else code(response)


CHANGES = ("line", "shows", "tick", "who decides", "full text")


async def test_who_decides_the_tick_the_line_and_removing_the_full_text_step_are_refused_while_open(
    db_session: AsyncSession,
) -> None:
    """And are free after the finish."""
    db = db_session
    project, records, _ = await check_project(db)
    await add_member(db, project, "reviewer")
    check = await start_in(db, project, records)
    assert {what: await _change(db, project, what) for what in CHANGES} == dict.fromkeys(
        CHANGES, (409, OPEN)
    )
    # What changes none of these is saved.
    assert (await save_choice(db, project)).status_code == 200
    await answer_all(db, MANAGER, records[:10])
    await finished(db, project, check)
    assert {what: await _change(db, project, what) for what in CHANGES} == dict.fromkeys(
        CHANGES, (200, None)
    )


# --- who may ------------------------------------------------------------------------------------


async def test_a_reviewer_cannot_start_or_finish(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    reviewer = await add_member(db, project, "reviewer")
    await db.commit()
    assert (await ask_check(db, project, "start", who=reviewer)).status_code == 403
    check = await start_in(db, project, records)
    for action in ("finish", "give_up"):
        assert (await ask_check(db, project, action, check, who=reviewer)).status_code == 403
    outsider = await add_member(db, await make_project(db), "reviewer")
    assert (await request(db, outsider, "GET", url(project, "ai/check"))).status_code == 403


async def test_a_foreign_check_is_404(db_session: AsyncSession) -> None:
    db = db_session
    project, _, _ = await check_project(db)
    other, records, _ = await check_project(db)
    foreign = await start_in(db, other, records)
    replies = [
        (response.status_code, response.json()["error"])
        for check in (foreign, uuid4())
        for response in (
            await ask_check(db, project, "finish", check),
            await ask_check(db, project, "give_up", check),
            await missed(db, project, check),
        )
    ]
    assert {status for status, _ in replies} == {404}
    assert replies[:3] == replies[3:]


async def test_an_action_names_its_check(db_session: AsyncSession) -> None:
    db = db_session
    project, _, _ = await check_project(db)
    assert (await ask_check(db, project, "finish")).status_code == 422
    assert (await ask_check(db, project, "start", uuid4())).status_code == 422


async def test_a_check_at_full_text_is_refused(db_session: AsyncSession) -> None:
    """And does not start the one of title and abstract instead."""
    db = db_session
    project, _, _ = await check_project(db)
    body = {"phase": "full_text", "action": "start"}
    refused = await request(db, MANAGER, "POST", url(project, "ai/check"), body)
    assert refused.status_code == 422, refused.text
    assert (await check_read(db, project))["state"] == "none"
