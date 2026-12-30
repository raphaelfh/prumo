"""A record that the AI decided alone, as screening and the scope read it.

The rows are stored as the batch and a take-back store them; every answer goes through its route.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from app.models.screening_ai import ScreeningAiDecision
from app.repositories.duplicate_repository import protected
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service
from app.services.screening_assignment_states import AssignmentSnapshot, assignment_states
from app.services.screening_policy import load_policy, screening_began_at
from app.services.screening_review_service import excluded_article_ids, included_article_ids
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_check import check_project
from tests.integration.helpers.ai_match import (
    MANAGER,
    answer,
    code,
    ready_to_read,
    save_choice,
    url,
)
from tests.integration.helpers.ai_only import (
    CRITERION,
    accepted_check,
    add_choice,
    ai_decides,
    ai_only_project,
    ai_taken_back,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    remove_duplicate,
    withdraw_decision,
)


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _article(db: AsyncSession, record: UUID) -> UUID:
    found = await db.scalar(
        select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
    )
    assert found is not None
    return found


async def _report(db: AsyncSession, record: UUID) -> UUID | None:
    """The full-text assignment of the record's article."""
    return await db.scalar(
        select(ScreeningAssignment.id).where(
            ScreeningAssignment.article_id == await _article(db, record),
            ScreeningAssignment.phase == FULL_TEXT,
        )
    )


async def _snapshot(db: AsyncSession, project: UUID, record: UUID) -> AssignmentSnapshot:
    policy = await load_policy(db, project)
    states = await assignment_states(
        db, project_id=project, phase=TITLE_ABSTRACT, policy=policy, assignment_ids=[record]
    )
    return states[record]


async def _outcome(db: AsyncSession, project: UUID, record: UUID) -> tuple[str, str] | str:
    """(kind, decision), or the phase of a record without an outcome."""
    state = (await _snapshot(db, project, record)).state
    return (state.outcome.kind, state.outcome.decision) if state.outcome else state.phase


async def _read(db: AsyncSession, who: UUID, record: UUID) -> dict[str, Any]:
    response = await request(db, who, "GET", f"/api/v1/screening/assignments/{record}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _rows(
    db: AsyncSession, who: UUID, project: UUID, phase: str = TITLE_ABSTRACT
) -> dict[str, dict[str, Any]]:
    response = await request(db, who, "GET", url(project, f"records?phase={phase}"))
    assert response.status_code == 200, response.text
    return {row["assignment_id"]: row for row in response.json()["data"]["rows"]}


async def _try(db: AsyncSession, who: UUID, record: UUID, decision: str) -> Response:
    path = f"/api/v1/screening/assignments/{record}/decisions"
    return await request(db, who, "POST", path, {"decision": decision})


async def _undo(db: AsyncSession, who: UUID, project: UUID, decision_id: str) -> Response:
    body = {"phase": TITLE_ABSTRACT, "decision_id": decision_id}
    return await request(db, who, "POST", url(project, "undo"), body)


async def test_the_record_says_the_ai_decided_it_and_takes_an_answer(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (out, kept, left), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, out, "exclude")
    await ai_decides(db, check, kept, "include")
    viewer = await add_member(db, project, "viewer")
    for who in (MANAGER, viewer):
        rows = await _rows(db, who, project)
        row = rows[str(out)]
        assert (row["status"], row["outcome"], row["outcome_kind"]) == ("excluded", "exclude", "ai")
        assert row["outcome_exclusion_reason"] is None
        assert row["ai_decision"] == {"decision": "exclude", "criterion": CRITERION}
        assert rows[str(kept)]["ai_decision"] == {"decision": "include", "criterion": None}
        assert (rows[str(left)]["status"] != "decided", rows[str(left)]["ai_decision"]) == (
            True,
            None,
        )
    read = await _read(db, MANAGER, out)
    assert (read["status"], read["outcome"]["kind"]) == ("decided", "ai")
    assert (read["can_answer"], read["can_change"], read["can_resolve"]) == (True, False, False)
    assert (await _read(db, viewer, out))["can_answer"] is False
    ((_, report),) = (await _rows(db, MANAGER, project, FULL_TEXT)).items()
    assert (report["ta_outcome"], report["ta_outcome_kind"], report["ta_reviewer_count"]) == (
        "include",
        "ai",
        0,
    )
    assert report["ai_decision"] is None


async def test_the_criterion_is_hidden_while_a_later_check_is_open(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db, 11, against=[0])
    check = await accepted_check(db, project, records[:1])
    await add_choice(db, project, "ai_only", ai_match=True, set_by=MANAGER)
    await ai_decides(db, check, records[0], "exclude")
    await ScreeningAiOnlyRepository(db).add_check(
        project_id=project,
        phase=TITLE_ABSTRACT,
        identity="another",
        needed=1,
        started_by=MANAGER,
        drawn=[(record, None) for record in records[1:]],
    )
    await db.commit()
    row = (await _rows(db, MANAGER, project))[str(records[0])]
    assert row["outcome_kind"] == "ai"
    assert row["ai_decision"] == {"decision": "exclude", "criterion": None}


async def test_one_answer_replaces_it_and_undo_brings_it_back(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, record, "exclude")
    read = await answer(db, MANAGER, record, "include")
    assert read["outcome"]["kind"] == "solo"
    assert await _outcome(db, project, record) == ("solo", "include")
    assert (await _rows(db, MANAGER, project))[str(record)]["ai_decision"] is None
    response = await _undo(db, MANAGER, project, read["my_decision"]["id"])
    assert response.status_code == 200, response.text
    assert await _outcome(db, project, record) == ("ai", "exclude")
    assert await db.scalar(
        select(func.count()).where(ScreeningAiDecision.assignment_id == record)
    ) == 1  # fmt: skip


async def test_undo_after_a_withdrawal_gives_a_waiting_record(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    made = await ai_decides(db, check, record, "exclude")
    read = await answer(db, MANAGER, record, "include")
    await ai_taken_back(db, made)
    assert await _outcome(db, project, record) == ("solo", "include")
    await _undo(db, MANAGER, project, read["my_decision"]["id"])
    assert await _outcome(db, project, record) == "pending"


@pytest.mark.parametrize("taken_back", [False, True])
async def test_that_answer_stays_enough_after_two_people_decide(
    db_session: AsyncSession, taken_back: bool
) -> None:
    db = db_session
    project, (record, untouched, plain), check = await ai_only_project(db, against=[0])
    made = await ai_decides(db, check, record, "exclude")
    await ai_decides(db, check, untouched, "include")
    await add_choice(db, project, "two_people")
    await db.commit()
    assert await _outcome(db, project, untouched) == ("ai", "include")
    await answer(db, MANAGER, record, "include")  # one answer, though two people decide now
    await answer(db, MANAGER, plain, "include")
    if taken_back:
        await ai_taken_back(db, made)
    assert await _outcome(db, project, record) == ("solo", "include")
    assert await _outcome(db, project, plain) == "pending"


async def test_a_second_person_is_refused_after_the_first_answer(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    other = await add_member(db, project, "reviewer")
    await ai_decides(db, check, record, "exclude")
    await answer(db, MANAGER, record, "include")
    refused = await _try(db, other, record, "exclude")
    assert (refused.status_code, code(refused)) == (409, "SCREENING_REVIEWER_CAP")
    assert (await _read(db, other, record))["can_answer"] is False


async def test_under_ai_only_a_person_can_change_their_answer(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, left, _), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, record, "exclude")
    for each in (record, left):
        read = await answer(db, MANAGER, each, "include")
        assert (read["can_answer"], read["can_change"]) == (True, True)
        await answer(db, MANAGER, each, "exclude")
        assert await _outcome(db, project, each) == ("solo", "exclude")


async def test_no_answer_over_an_ai_include_after_full_text_has_one(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db)
    await ai_decides(db, check, record, "include")
    report = await _report(db, record)
    assert report is not None
    assert (await _read(db, MANAGER, record))["can_answer"] is True
    await answer(db, MANAGER, report, "include")
    refused = await _try(db, MANAGER, record, "exclude")
    assert (refused.status_code, code(refused)) == (409, "SCREENING_PHASE_ADVANCED")
    assert (await _read(db, MANAGER, record))["can_answer"] is False
    assert await _outcome(db, project, record) == ("ai", "include")


@pytest.mark.parametrize("choice", ["ai_only", "one_person", "two_people"])
async def test_can_answer_says_exactly_what_decide_accepts(
    db_session: AsyncSession, choice: str
) -> None:
    """For each state a record can be in, and three people."""
    db = db_session
    project, records, check = await ai_only_project(db, 7, against=[0])
    out, kept, read_at_full_text, answered, both, differ, _ = records
    one, two = [await add_member(db, project, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project, "viewer")
    await ai_decides(db, check, out, "exclude")
    await ai_decides(db, check, kept, "include")
    await ai_decides(db, check, read_at_full_text, "include")
    report = await _report(db, read_at_full_text)
    assert report is not None
    await add_decision(db, report, one, "include")
    await add_decision(db, answered, one, "include")
    for record, second in ((both, "include"), (differ, "exclude")):
        await add_decision(db, record, one, "include")
        await add_decision(db, record, two, second)
    if choice != "ai_only":
        await add_choice(db, project, choice, ai_match=True)
    await db.commit()
    seen = set()
    for record in records:
        for who in (one, two, viewer):
            before = await _read(db, who, record)
            # Nobody gave it yet, so no answer passes as one sent twice.
            response = await _try(db, who, record, "maybe")
            accepted = response.status_code == 200
            assert before["can_answer"] is accepted, response.text
            seen.add(accepted)
    assert seen == {True, False}


async def test_an_ai_exclusion_is_in_no_included_set(db_session: AsyncSession) -> None:
    db = db_session
    project, (out, kept, _), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, out, "exclude")
    await ai_decides(db, check, kept, "include")
    scope = await included_article_ids(db, project)
    assert (scope.ids, scope.awaiting_full_text) == ((), 1)


async def test_an_ai_include_reaches_extraction_only_through_people(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (kept, *_), check = await ai_only_project(db)
    await ai_decides(db, check, kept, "include")
    report = await _report(db, kept)
    assert report is not None
    await answer(db, MANAGER, report, "include")
    assert (await included_article_ids(db, project)).ids == (await _article(db, kept),)
    # Without the step nobody would read it, so it says nothing.
    await add_choice(db, project, "one_person", ai_match=True)
    db.add(ScreeningPolicy(project_id=project, phase=FULL_TEXT, decides="none"))
    await db.commit()
    assert await _outcome(db, project, kept) == "pending"
    assert (await included_article_ids(db, project)).ids == ()


async def test_a_selection_outside_prumo_wins_over_an_ai_exclusion(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (out, kept, _), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, out, "exclude")
    await ai_decides(db, check, kept, "include")
    articles = [await _article(db, record) for record in (out, kept)]
    asked = await external_selection_service.preview(db, project, articles)
    assert [item.status for item in asked.items] == ["will_enter", "will_enter"]
    body = ExternalSelectionWrite(article_ids=articles, source="Paper")
    assert (await external_selection_service.select_articles(db, project, MANAGER, body)).overlapping == 0  # fmt: skip
    await db.commit()
    assert await _outcome(db, project, out) == "pending"
    assert await _outcome(db, project, kept) == ("ai", "include")
    row = (await _rows(db, MANAGER, project))[str(out)]
    assert (row["selected_elsewhere"], row["ai_decision"]) == (True, None)
    assert await excluded_article_ids(db, project) == frozenset()
    assert await external_selection_service.external_scope_ids(db, project) == sorted(articles)
    await external_selection_service.remove(db, project, articles, MANAGER)
    assert await _outcome(db, project, out) == ("ai", "exclude")


@pytest.mark.parametrize("copy_says", ["include", "exclude"])
async def test_a_merged_copy_with_a_persons_answer_silences_the_ai(
    db_session: AsyncSession, copy_says: str
) -> None:
    db = db_session
    project, (record, copy, unanswered), check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, record, "exclude")
    article = await _article(db, record)
    await remove_duplicate(db, project, await _article(db, unanswered), article)
    await db.commit()
    assert await _outcome(db, project, record) == ("ai", "exclude")
    await answer(db, MANAGER, copy, copy_says)
    await remove_duplicate(db, project, await _article(db, copy), article)
    await db.commit()
    snapshot = await _snapshot(db, project, record)
    assert (snapshot.state.phase, snapshot.copies_differ) == ("pending", False)
    assert (await _read(db, MANAGER, record))["can_answer"] is True


async def test_a_merged_copy_takes_no_report_away_that_people_read(
    db_session: AsyncSession,
) -> None:
    """People included the report the AI had kept; then a copy that somebody had excluded at
    title/abstract is removed into it."""
    db = db_session
    project, (record, copy, _), check = await ai_only_project(db)
    await ai_decides(db, check, record, "include")
    article = await _article(db, record)
    report = await _report(db, record)
    assert report is not None
    await answer(db, MANAGER, report, "include")
    await answer(db, MANAGER, copy, "exclude")
    await remove_duplicate(db, project, await _article(db, copy), article)
    await db.commit()
    assert await _outcome(db, project, record) == ("ai", "include")
    assert (await _snapshot(db, project, record)).ai is not None
    assert (await included_article_ids(db, project)).ids == (article,)
    read = await _read(db, MANAGER, record)
    assert (read["status"], read["can_answer"]) == ("decided", False)
    assert code(await _try(db, MANAGER, record, "exclude")) == "SCREENING_PHASE_ADVANCED"
    # Without that answer the copy's sends the record back to people.
    given = UUID((await _read(db, MANAGER, report))["my_decision"]["id"])
    await withdraw_decision(db, report, MANAGER, given)
    await db.commit()
    assert await _outcome(db, project, record) == "pending"


async def test_an_ai_decision_is_not_an_answer(db_session: AsyncSession) -> None:
    db = db_session
    project, (out, kept, _), check = await ai_only_project(db, against=[0])
    began = await screening_began_at(db, project)
    assert began is not None
    policies = ScreeningPolicyRepository(db)
    await ai_decides(db, check, out, "exclude", at=began - timedelta(days=9))
    await ai_decides(db, check, kept, "include")
    assert await screening_began_at(db, project) == began
    assert await policies.first_answer_at(project_id=project) is None
    held = select(Article.id).where(Article.project_id == project, protected(Article))
    assert (await db.execute(held)).scalars().all() == []
    assert await policies.leaving_at_start(project_id=project) == []
    assert await policies.has_full_text_work(project_id=project) is False


async def test_a_ruling_and_a_conflict_win_over_the_ai(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    one, two = [await add_member(db, project, "reviewer") for _ in range(2)]
    await add_decision(db, record, one, "include")
    await add_decision(db, record, two, "exclude")
    await ai_decides(db, check, record, "exclude")
    assert await _outcome(db, project, record) == "conflict"
    await add_ruling(db, record, MANAGER, "include")
    assert await _outcome(db, project, record) == ("arbitrated", "include")


async def test_the_line_and_second_look_leave_ai_outcomes_out(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await check_project(db, 14)
    check = await accepted_check(db, project, records)
    await add_choice(db, project, "ai_only", ai_match=True, set_by=MANAGER)
    for record in records[:11]:
        await ai_decides(db, check, record, "include")
    for record in records[11:]:  # nothing in today's reading speaks against them
        await ai_decides(db, check, record, "exclude")
    await add_choice(db, project, "one_person", ai_match=True)
    await db.commit()
    progress = await request(db, MANAGER, "GET", url(project, "ai?phase=title_abstract"))
    line = progress.json()["data"]["line"]
    assert (line["kept"], line["suggested"]) == (0, None)
    listed = await request(
        db, MANAGER, "POST", url(project, "ai/differences"), {"phase": TITLE_ABSTRACT}
    )
    assert (listed.status_code, listed.json()["data"]) == (200, []), listed.text


async def test_the_full_text_step_stays_while_something_the_ai_kept_does(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (kept, *_), check = await ai_only_project(db)

    async def can_remove() -> bool:
        read = (await request(db, MANAGER, "GET", url(project, "policy"))).json()["data"]
        body = {
            "title_abstract": "one_person",
            "full_text": "none",
            "expected_title_abstract_id": read["title_abstract"]["id"],
            "expected_full_text_id": read["full_text"]["id"],
        }
        saved = await request(db, MANAGER, "PUT", url(project, "policy"), body)
        assert (saved.status_code == 200) is read["can_remove_full_text"], saved.text
        assert (
            read["ai_needs_full_text"] is not read["can_remove_full_text"]
        )  # nobody answered there
        return bool(read["can_remove_full_text"])

    assert await can_remove() is False  # nothing decided yet: the choice alone
    made = await ai_decides(db, check, kept, "include")
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert await can_remove() is False
    await answer(db, MANAGER, kept, "exclude")  # it could come back with Undo
    assert await can_remove() is False
    await ai_taken_back(db, made)
    assert await can_remove() is True


async def test_no_decision_of_a_person_is_touched(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    read = await answer(db, MANAGER, record, "include", rationale="Adults, see the title")
    made = await ai_decides(db, check, record, "exclude")
    await ai_taken_back(db, made)
    (row,) = (
        await db.execute(select(ScreeningDecision).where(ScreeningDecision.assignment_id == record))
    ).scalars()
    assert (str(row.id), row.rationale) == (read["my_decision"]["id"], "Adults, see the title")
    assert await _outcome(db, project, record) == ("solo", "include")


async def test_the_plain_policy_write_refuses_ai_only_and_keeps_a_stored_one(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await check_project(db)
    refused = await save_choice(db, project, decides="ai_only")
    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_CHECK_NOT_READY")
    await accepted_check(db, project, records)
    refused = await save_choice(db, project, decides="ai_only")
    assert code(refused) == "SCREENING_AI_CHECK_NOT_READY"  # an acceptance stores the choice

    await add_choice(db, project, "ai_only", ai_match=True, set_by=MANAGER)
    await db.commit()
    saved = await save_choice(db, project, decides="ai_only")
    assert saved.status_code == 200, saved.text
    read = saved.json()["data"]
    assert (read["title_abstract"]["decides"], read["title_abstract"]["ai_match"]) == (
        "ai_only",
        True,
    )


async def test_the_ai_goes_on_reading_while_it_decides(db_session: AsyncSession) -> None:
    db = db_session
    project, *_ = await ai_only_project(db)
    off = {"match": False}
    refused = await save_choice(db, project, off, decides="ai_only")
    assert (refused.status_code, code(refused)) == (409, "SCREENING_CONFIG_FROZEN")
    saved = await save_choice(db, project, off, decides="one_person")
    assert saved.status_code == 200, saved.text
