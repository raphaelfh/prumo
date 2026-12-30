"""AI only through its routes: accept a result, let the AI decide, take it back."""

from __future__ import annotations

import inspect
import random
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.external_selection import ExternalSelection
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiDecision,
)
from app.models.user import Profile
from app.repositories.screening_repository import ScreeningRepository
from app.services import screening_ai_decisions, screening_ai_only
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.screening_ai_decisions import decide_batch
from app.services.screening_ai_reading import identity_now
from app.services.screening_ai_results import readings_of
from app.services.screening_ai_rule import ai_decision
from app.services.screening_review_service import included_article_ids
from app.worker.tasks import screening_ai_tasks
from tests.factories.template_factory import TemplateFactory
from tests.integration.helpers.ai_check import (
    AGAINST,
    answer_all,
    ask_check,
    check_project,
    check_read,
    finished,
    start_in,
)
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    answer,
    code,
    findings,
    new_run,
    ready_to_read,
    results,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
)
from tests.integration.helpers.ai_only import (
    CRITERION,
    QUOTE,
    accepted,
    add_choice,
    ask_accept,
    ask_take_back,
    decide_all,
    deciding,
    finished_check,
    taken_back,
)
from tests.integration.helpers.screening_ai_fixtures import add_view, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    withdraw_decision,
)
from tests.integration.test_duplicate_answers import _wait as possible_duplicate

NOT_READY, CHANGED = "SCREENING_AI_CHECK_NOT_READY", "SCREENING_AI_CHECK_CHANGED"
OTHER_CRITERIA = {"inclusion": ["Children"], "exclusion": ["Animal study"]}
UNSURE: dict[str, Any] = {"verdicts": ("unclear", "unclear"), "side": "unsure", "match": 50}


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())
    monkeypatch.setattr(screening_ai_only, "LEFT", 1)  # so that a test can name every record
    kick = AsyncMock()
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_decisions", kick)
    return kick


async def _made(db: AsyncSession, project: UUID) -> dict[UUID, ScreeningAiDecision]:
    """The decisions of the AI by record, taken back or not."""
    rows = await db.scalars(
        select(ScreeningAiDecision)
        .join(ScreeningAiCheck, ScreeningAiCheck.id == ScreeningAiDecision.check_id)
        .where(ScreeningAiCheck.project_id == project, ScreeningAiDecision.decision != "withdrawn")
    )
    return {row.assignment_id: row for row in rows}


async def _left(db: AsyncSession, record: UUID) -> str | None:
    """Why the AI left the record, after it handled it."""
    row = (
        await db.scalars(
            select(ScreeningAiCheckRecord)
            .where(ScreeningAiCheckRecord.assignment_id == record)
            .order_by(ScreeningAiCheckRecord.handled_at.desc().nulls_last())
            .execution_options(populate_existing=True)
        )
    ).first()
    assert row is not None and row.handled_at is not None
    return row.left_because


async def _article(db: AsyncSession, record: UUID) -> UUID:
    return (
        await db.scalars(
            select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
        )
    ).one()


async def _report(db: AsyncSession, record: UUID) -> UUID:
    return (
        await db.scalars(
            select(ScreeningAssignment.id).where(
                ScreeningAssignment.article_id == await _article(db, record),
                ScreeningAssignment.phase == FULL_TEXT,
            )
        )
    ).one()


async def _choices(db: AsyncSession, project: UUID) -> list[tuple[str, bool]]:
    """Since the match was turned on."""
    rows = await db.execute(
        select(ScreeningPolicy.decides, ScreeningPolicy.ai_match)
        .where(ScreeningPolicy.project_id == project, ScreeningPolicy.phase == TITLE_ABSTRACT)
        .order_by(ScreeningPolicy.created_at)
    )
    return [(decides, match) for decides, match in rows][1:]


async def _outcomes(db: AsyncSession, project: UUID) -> dict[UUID, tuple[str, str] | None]:
    response = await request(db, MANAGER, "GET", url(project, f"records?phase={TITLE_ABSTRACT}"))
    return {
        UUID(row["assignment_id"]): (row["outcome_kind"], row["outcome"])
        if row["outcome"]
        else None
        for row in response.json()["data"]["rows"]
        if row["assignment_id"]
    }


async def _without_full_text(db: AsyncSession, project: UUID) -> Any:
    stored = (await request(db, MANAGER, "GET", url(project, "policy"))).json()["data"]
    body = {
        "title_abstract": stored["title_abstract"]["decides"],
        "full_text": "none",
        "expected_title_abstract_id": stored["title_abstract"]["id"],
        "expected_full_text_id": stored["full_text"]["id"],
    }
    return await request(db, MANAGER, "PUT", url(project, "policy"), body)


# --- the acceptance ---------------------------------------------------------------------------


async def test_nothing_is_decided_without_ten_kept_and_an_acceptance(
    db_session: AsyncSession, kicks: AsyncMock
) -> None:
    db = db_session
    project, records, _ = await check_project(db, against=[10, 11])
    check = await start_in(db, project, records)
    assert code(await ask_accept(db, project)) == NOT_READY  # open
    await answer_all(db, MANAGER, records[:9])
    await answer_all(db, MANAGER, records[9:], "exclude")
    assert (await finished(db, project, check))["state"] == "closed"  # only nine are kept
    refused = await ask_accept(db, project)
    assert (refused.status_code, code(refused)) == (409, NOT_READY)

    project, records, _ = await finished_check(db)
    assert not await decide_batch(db, project)
    assert await _made(db, project) == {}
    kicks.assert_not_called()


async def test_accept_names_the_person_and_stores_the_choice(
    db_session: AsyncSession, kicks: AsyncMock
) -> None:
    db = db_session
    project, _, check = await finished_check(db)
    before = await check_read(db, project)
    assert before["acceptance"] == {
        "can_accept": True,
        "why_not": None,
        "exclude": 2,
        "include": 4,
        "person": 0,
        "not_covered": 0,
        "stop_waiting": 0,
        "affected": 0,
    }
    assert before["accepted"] is None
    read = await accepted(db, project)
    assert read["acceptance"] is None
    name = await db.scalar(select(Profile.full_name).where(Profile.id == MANAGER))
    assert read["accepted"]["by"] == name
    assert read["accepted"]["stopped_at"] is None
    assert await _choices(db, project) == [("one_person", True), ("ai_only", True)]
    kicks.assert_awaited_once_with(project)
    viewer = await add_member(db, project, "viewer")
    seen = await check_read(db, project, who=viewer)
    assert (seen["accepted"], seen["acceptance"]) == (read["accepted"], None)
    # Asked again it changes nothing.
    body = {
        "check_id": check,
        "expected": {"dropped": 0, "exclude": 2, "include": 4, "person": 0, "affected": 0},
    }
    for _ in range(2):
        again = await request(db, MANAGER, "POST", url(project, "ai/check/accept"), body)
        assert again.status_code == 200, again.text
        assert again.json()["data"]["accepted"] == read["accepted"]
        assert len(await _choices(db, project)) == 2
        await decide_all(db, project)  # nor once the figures are no longer so


@pytest.mark.parametrize("figure", ["dropped", "exclude", "include", "person", "affected"])
async def test_accept_with_other_figures_is_refused(db_session: AsyncSession, figure: str) -> None:
    db = db_session
    project, *_ = await finished_check(db)
    refused = await ask_accept(db, project, **{figure: 9})
    assert (refused.status_code, code(refused)) == (409, CHANGED)
    assert await _choices(db, project) == [("one_person", True)]


async def test_a_reviewer_cannot_accept(db_session: AsyncSession) -> None:
    db = db_session
    project, _, check = await finished_check(db)
    figures = {"dropped": 0, "exclude": 2, "include": 4, "person": 0, "affected": 0}
    for role in ("reviewer", "consensus", "viewer"):
        who = await add_member(db, project, role)
        assert (await check_read(db, project, who=who))["acceptance"] is None
        for path, body in (
            ("ai/check/accept", {"check_id": check, "expected": figures}),
            ("ai/decisions", {"action": "continue"}),
        ):
            assert (await request(db, who, "POST", url(project, path), body)).status_code == 403
        assert (await request(db, who, "GET", url(project, "ai/decisions"))).status_code == 403


async def test_a_check_of_another_project_reads_as_none(db_session: AsyncSession) -> None:
    db = db_session
    _, _, theirs = await finished_check(db)
    project, *_ = await finished_check(db)
    foreign = await ask_accept(db, project, check_id=theirs)
    missing = await ask_accept(db, project, check_id=str(uuid4()))
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json()["error"] == missing.json()["error"]


async def test_a_result_can_be_accepted_long_after_the_finish(db_session: AsyncSession) -> None:
    """What people answered meanwhile is theirs, and the figures say so."""
    db = db_session
    project, records, _ = await finished_check(db)
    await answer(db, MANAGER, records[12], "include")
    await answer(db, MANAGER, records[14], "exclude")
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["exclude"], shown["include"], shown["person"]) == (1, 3, 0)
    await accepted(db, project)
    await decide_all(db, project)
    assert set(await _made(db, project)) == {records[i] for i in (10, 11, 13, 15)}
    assert await _left(db, records[12]) == "answered"


async def test_accept_is_refused_after_new_criteria_and_open_again_when_they_are_put_back(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, *_ = await finished_check(db)
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["can_accept"], shown["why_not"], shown["exclude"]) == (
        False,
        "criteria_changed",
        None,
    )
    refused = await ask_accept(db, project)
    assert code(refused) == NOT_READY
    assert refused.json()["error"]["details"]["why"] == "criteria_changed"
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    await accepted(db, project)


async def test_an_older_result_is_not_accepted_while_a_check_is_open(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, _, first = await finished_check(db)
    await start_in(db, project, await _later_imports(db, project, 12))
    refused = await ask_accept(db, project, check_id=first)
    assert refused.json()["error"]["details"]["why"] == "check_open"
    assert await _choices(db, project) == [("one_person", True)]


async def test_accept_and_the_batch_ask_for_the_step_again(db_session: AsyncSession) -> None:
    db = db_session
    project, *_ = await finished_check(db)
    assert (await _without_full_text(db, project)).status_code == 200
    shown = (await check_read(db, project))["acceptance"]
    assert shown["why_not"] == "no_full_text"
    assert code(await ask_accept(db, project)) == NOT_READY

    project, *_ = await finished_check(db)
    await accepted(db, project)
    # Only a row written past the service can say so: ``set`` refuses it.
    db.add(ScreeningPolicy(project_id=project, phase=FULL_TEXT, decides="none"))
    await db.commit()
    assert not await decide_batch(db, project)
    assert await _made(db, project) == {}

    project, *_ = await finished_check(db)
    await accepted(db, project)
    await add_choice(db, project, "one_person", ai_match=True)  # past it too: the check goes on
    await db.commit()
    assert not await decide_batch(db, project)


async def test_with_few_records_left_the_acceptance_tells_no_side(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The figures over one record say what the AI found in it, before anybody answered it."""
    db = db_session
    monkeypatch.setattr(screening_ai_only, "LEFT", 10)
    project, records, _ = await finished_check(db, 20, against=(12, 13))
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["can_accept"], shown["exclude"], shown["include"]) == (True, 2, 8)
    figures = {k: shown[k] for k in ("exclude", "include", "person", "affected")}
    await answer(db, MANAGER, records[12], "include")  # nine are left
    shown = (await check_read(db, project))["acceptance"]
    assert (shown.pop("can_accept"), shown.pop("why_not")) == (False, "few_left")
    assert set(shown.values()) == {None}
    # The figures of an older page, or the right ones guessed: one refusal.
    for guess in (figures, figures | {"exclude": 1}):
        refused = await ask_accept(db, project, **guess)
        assert (code(refused), refused.json()["error"]["details"]) == (
            NOT_READY,
            {"why": "few_left"},
        )
    assert await _choices(db, project) == [("one_person", True)]


async def test_few_left_does_not_tell_that_a_colleague_answered(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    monkeypatch.setattr(screening_ai_only, "LEFT", 10)
    project, records, _ = await finished_check(db, 20, decides="two_people")
    colleague = await add_member(db, project, "reviewer")
    await answer(db, colleague, records[12], "include")
    assert (await check_read(db, project))["acceptance"]["can_accept"] is True


async def test_the_config_says_that_the_ai_was_let_decide(db_session: AsyncSession) -> None:
    """For the screens: a project where it never was asks for nothing about it."""
    db = db_session

    async def told(who: UUID = MANAGER) -> bool:
        read = await request(db, who, "GET", url(project, "config"))
        return read.json()["data"]["ai"]["title_abstract"]["accepted"]

    other, *_ = await finished_check(db)
    await accepted(db, other)
    project, *_ = await finished_check(db)
    assert await told() is False
    await accepted(db, project)
    assert await told() is True
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert await told() is True  # what the AI decided can still be taken back


async def _extract(db: AsyncSession, project: UUID, record: UUID) -> None:
    """Extraction was started on the article of the record."""
    await RunLifecycleService(db).create_run(
        project_id=project,
        article_id=await _article(db, record),
        project_template_id=await TemplateFactory(db, project, MANAGER).create(),
        user_id=MANAGER,
    )


async def test_the_preview_from_two_people_to_ai_only_equals_what_happens(
    db_session: AsyncSession,
) -> None:
    """With records that one of two people answered, and extraction data on two."""
    db = db_session
    project, records, _ = await finished_check(db, 18, decides="two_people")
    colleague = await add_member(db, project, "reviewer")
    before = (await check_read(db, project))["acceptance"]
    assert (before["exclude"], before["include"], before["stop_waiting"]) == (2, 6, 0)
    await _extract(db, project, records[13])
    await _extract(db, project, records[14])
    await db.commit()
    with_data = (await check_read(db, project))["acceptance"]
    assert with_data["exclude"] + with_data["include"] == 6
    assert with_data["person"] == before["person"] + 2
    before = with_data
    await add_decision(db, records[12], colleague, "include")
    await add_decision(db, records[14], colleague, "exclude")
    await db.commit()
    shown = (await check_read(db, project))["acceptance"]
    # What one of two people answered moves no figure of what the AI found.
    assert shown == before | {"stop_waiting": 2}
    in_review = (await included_article_ids(db, project)).ids
    await accepted(db, project)
    # The review holds what was included at full text: no article with data enters or leaves it.
    assert (shown["affected"], (await included_article_ids(db, project)).ids) == (0, in_review)
    await decide_all(db, project)
    outcomes = await _outcomes(db, project)
    assert outcomes[records[12]] == ("solo", "include")
    assert outcomes[records[14]] == ("solo", "exclude")
    assert set(await _made(db, project)) == {records[i] for i in (10, 11, 15, 16, 17)}


async def test_the_full_text_step_cannot_be_removed(db_session: AsyncSession) -> None:
    db = db_session
    project, *_ = await finished_check(db)
    await accepted(db, project)
    assert code(await _without_full_text(db, project)) == "SCREENING_CONFIG_FROZEN"
    await decide_all(db, project)
    assert code(await _without_full_text(db, project)) == "SCREENING_CONFIG_FROZEN"
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert code(await _without_full_text(db, project)) == "SCREENING_CONFIG_FROZEN"
    await taken_back(db, project)  # and after it, it can
    assert (await _without_full_text(db, project)).status_code == 200


# --- the batches -------------------------------------------------------------------------------


async def test_the_decisions_are_exactly_what_the_rule_gives_for_the_unanswered_pool(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await check_project(db, 17, against=[2, 12, 13], read=False)
    for i, record in enumerate(records):
        kind = AGAINST if i in (2, 12, 13) else UNSURE if i == 14 else {}
        kind = {"outcome": "failed"} if i == 15 else kind
        await store_reading(db, run, record, **kind)
    # Failed twice: handled.
    await store_reading(db, await new_run(db, project), records[15], outcome="failed")
    await db.commit()
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:10])
    assert (await finished(db, project, check))["result"]["dropped"] == 1
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["exclude"], shown["include"], shown["person"]) == (2, 3, 2)
    await accepted(db, project)
    await decide_all(db, project)
    made = await _made(db, project)
    readings = await readings_of(db, project, TITLE_ABSTRACT, records)
    expected = {i: side for i in records[10:] if (side := ai_decision(readings[i][-1])) != "person"}
    assert {i: row.decision for i, row in made.items()} == expected
    assert (made[records[12]].criterion, made[records[12]].quote) == (CRITERION, QUOTE)
    assert made[records[10]].criterion is None
    assert [await _left(db, records[i]) for i in (14, 15, 0)] == ["rule", "rule", "answered"]
    state = await deciding(db, project)
    assert (state["excluded"], state["kept"], state["left_to_people"]) == (2, 3, 2)
    assert (state["to_go"], state["stalled"], state["paused"]) == (0, False, False)


async def test_every_reason_leaves_the_record_to_people(db_session: AsyncSession) -> None:
    """What happened to a drawn record between the finish and the batch."""
    db = db_session
    project, records, _ = await finished_check(db, 20)
    withdrawn, text_, work, seen, selected, removed, keeper = records[12:19]
    await accepted(db, project)
    given = await add_decision(db, withdrawn, MANAGER, "include")
    await withdraw_decision(db, withdrawn, MANAGER, given)
    await db.execute(
        update(Article)
        .where(Article.id == await _article(db, text_))
        .values(abstract="Another abstract")
    )
    await _extract(db, project, work)
    reading = (await readings_of(db, project, TITLE_ABSTRACT, [seen]))[seen][-1]
    await add_view(db, reading.id, seen, MANAGER, what="findings")
    db.add(
        ExternalSelection(
            project_id=project,
            article_id=await _article(db, selected),
            source="Expert",
            created_by=MANAGER,
        )
    )
    await add_decision(db, removed, MANAGER, "exclude")
    await remove_duplicate(db, project, await _article(db, removed), await _article(db, keeper))
    await db.commit()
    await decide_all(db, project)
    assert {r: await _left(db, r) for r in records[12:19]} == {
        withdrawn: "answered",
        text_: "text",
        work: "work",
        seen: "seen",
        selected: "selected",
        removed: "gone",
        keeper: "answered",  # it stands for a copy that a person answered
    }
    assert set(await _made(db, project)) == {records[i] for i in (10, 11, 19)}
    assert (await deciding(db, project))["to_go"] == 0


async def test_a_possible_duplicate_waits_for_people(db_session: AsyncSession) -> None:
    """Nobody has said whether it is the record beside it; that one the AI decides."""
    db = db_session
    project, records, _ = await finished_check(db)
    copy, kept = records[14:]
    better = update(Article).where(Article.id == await _article(db, kept))
    await db.execute(better.values(doi="10.1000/kept", pmid="1"))  # so it is the one to keep
    await possible_duplicate(db, project, (await _article(db, copy), await _article(db, kept)))
    await db.commit()
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["exclude"], shown["include"], shown["person"]) == (2, 3, 1)
    await accepted(db, project)
    await decide_all(db, project)
    assert await _left(db, copy) == "duplicate"
    assert set(await _made(db, project)) == {*records[10:14], kept}
    assert (await deciding(db, project))["left_to_people"] == 1


async def test_a_record_outside_the_pool_is_never_decided(db_session: AsyncSession) -> None:
    db = db_session
    project, _, _ = await finished_check(db)
    (later, bare) = await enroll_articles(
        db,
        project,
        [
            await make_screening_article(db, project, abstract=ABSTRACT),
            await make_screening_article(db, project),
        ],
        by=MANAGER,
    )
    await store_reading(db, await new_run(db, project), later, **AGAINST)
    await db.commit()
    assert (await check_read(db, project))["acceptance"]["not_covered"] == 2
    await accepted(db, project)
    await decide_all(db, project)
    assert not {later, bare} & set(await _made(db, project))
    assert (await deciding(db, project))["not_covered"] == 2


async def test_new_criteria_stop_the_batch_and_keep_what_was_decided(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, kicks: AsyncMock
) -> None:
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 12)
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    assert await decide_batch(db, project)
    await db.commit()
    first = set(await _made(db, project))
    assert first == set(records[10:12])
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    assert not await decide_batch(db, project)
    state = await deciding(db, project)
    assert (state["to_go"], state["paused"], state["stalled"]) == (4, True, False)
    assert (await _outcomes(db, project))[records[10]] == ("ai", "include")
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    assert (await deciding(db, project))["paused"] is False
    response = await request(
        db, MANAGER, "POST", url(project, "ai/decisions"), {"action": "continue"}
    )
    assert response.status_code == 200
    assert kicks.await_count == 2
    await decide_all(db, project)
    assert set(await _made(db, project)) == set(records[10:])


async def test_two_kicks_decide_once(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    assert await decide_all(db, project) == 1
    assert await decide_all(db, project) == 0
    assert len(await _made(db, project)) == 6


async def test_a_lost_kick_continues(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project, *_ = await finished_check(db)
    await accepted(db, project)
    assert (await deciding(db, project))["stalled"] is False
    later = AsyncMock(return_value=await ScreeningRepository(db).clock() + timedelta(minutes=11))
    monkeypatch.setattr(ScreeningRepository, "clock", later)
    state = await deciding(db, project)
    assert (state["stalled"], state["to_go"]) == (True, 16)
    await decide_all(db, project)
    assert (await deciding(db, project))["stalled"] is False


def test_the_batch_calls_no_model() -> None:
    source = inspect.getsource(screening_ai_decisions)
    assert "llm" not in source and "model_for" not in source


async def test_the_task_runs_the_batches_to_their_end(monkeypatch: pytest.MonkeyPatch) -> None:
    more = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(screening_ai_decisions, "decide_batch", more)
    kick = AsyncMock()
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_decisions", kick)
    monkeypatch.setattr(screening_ai_tasks, "run_task", lambda run: runs.append(run))
    runs: list[Any] = []
    project = uuid4()
    for _ in range(2):
        screening_ai_tasks.decide_ai_only.run(str(project))
    for run in runs:
        await run()
    kick.assert_awaited_once_with(project)


# --- what people see ---------------------------------------------------------------------------


async def test_whoever_can_review_sees_the_findings_of_a_record_the_ai_decided(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await finished_check(db)
    reviewer = await add_member(db, project, "reviewer")
    viewer = await add_member(db, project, "viewer")
    await accepted(db, project)
    assert (await findings(db, reviewer, records[12]))["state"] == "hidden"
    await decide_all(db, project)
    read = await findings(db, reviewer, records[12])
    assert (read["state"], read["match"]) == ("shown", AGAINST["match"])
    assert (await findings(db, viewer, records[12]))["state"] == "hidden"
    # The records the AI left keep the rule: after the answer.
    (left,) = await enroll_articles(
        db, project, [await make_screening_article(db, project, abstract=ABSTRACT)], by=MANAGER
    )
    await store_reading(db, await new_run(db, project), left)
    await db.commit()
    assert (await findings(db, reviewer, left))["state"] == "hidden"
    assert (await results(db, reviewer, project, left))[0]["state"] == "hidden"
    await answer(db, reviewer, left, "include")
    assert (await results(db, reviewer, project, left))[0]["state"] == "shown"


# --- taking it back ----------------------------------------------------------------------------


async def test_take_back_returns_all_but_those_answered_at_full_text(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    await decide_all(db, project)
    read_there, answered, first, second, both, last = records[10:]
    await answer(db, MANAGER, await _report(db, read_there), "include")
    await answer(db, MANAGER, answered, "exclude")
    await answer(db, MANAGER, both, "include")  # theirs, so its full text is not the AI's doing
    await answer(db, MANAGER, await _report(db, both), "include")
    answers = await db.scalar(select(func.count(ScreeningDecision.id)))
    says = {"returned": 3, "answered": 2, "read_at_full_text": 1}
    assert (await deciding(db, project))["take_back"] == says
    refused = await ask_take_back(db, project, returned=5)
    assert (refused.status_code, code(refused)) == (409, CHANGED)

    state = await taken_back(db, project)
    assert (state["excluded"], state["kept"], state["to_go"]) == (0, 1, 0)
    assert state["take_back"] == {"returned": 0, "answered": 0, "read_at_full_text": 1}
    outcomes = await _outcomes(db, project)
    assert outcomes[read_there] == ("ai", "include")
    assert outcomes[answered] == ("solo", "exclude")
    assert outcomes[both] == ("solo", "include")
    assert [outcomes[r] for r in (first, second, last)] == [None] * 3
    # Every answer and every row stays; each withdrawal names its person.
    assert await db.scalar(select(func.count(ScreeningDecision.id))) == answers
    assert len(await _made(db, project)) == 6
    by = await db.scalars(
        select(ScreeningAiDecision.withdrawn_by).where(
            ScreeningAiDecision.assignment_id.in_(records),
            ScreeningAiDecision.decision == "withdrawn",
        )
    )
    assert list(by) == [MANAGER] * 5


async def test_take_back_gives_one_person_and_no_second_check_of_the_same(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, _, check = await finished_check(db)
    await accepted(db, project)
    await decide_all(db, project)
    await taken_back(db, project)
    assert (await _choices(db, project))[-1] == ("one_person", True)
    read = await check_read(db, project)
    assert read["accepted"]["stopped_at"] is not None
    assert (read["can_start"], read["why_not"], read["pool"]) == (False, "too_few", 0)
    assert code(await ask_accept(db, project, check_id=check)) == NOT_READY
    await taken_back(db, project)  # nothing is left: it changes nothing
    assert len(await _choices(db, project)) == 3


async def test_take_back_during_a_batch_ends_it_and_continue_does_nothing(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 12)
    project, *_ = await finished_check(db)
    await accepted(db, project)
    assert await decide_batch(db, project)
    await db.commit()
    state = await taken_back(db, project)
    assert (state["to_go"], state["kept"]) == (0, 0)
    assert await decide_all(db, project) == 0


async def test_another_choice_stops_the_check_for_good(db_session: AsyncSession) -> None:
    db = db_session
    project, records, check = await finished_check(db)
    await accepted(db, project)
    await decide_all(db, project)
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    stored = await db.get_one(ScreeningAiCheck, UUID(check), populate_existing=True)
    assert (stored.stopped_why, stored.stopped_at is not None) == ("choice", True)
    assert (await _outcomes(db, project))[records[12]] == ("ai", "exclude")  # decided stays decided
    assert not await decide_batch(db, project)
    refused = await ask_accept(db, project, check_id=check)
    assert refused.json()["error"]["details"]["why"] == "stopped"
    assert code(await save_choice(db, project, decides="ai_only")) == NOT_READY
    assert (await deciding(db, project))["take_back"]["returned"] == 6


# --- a later check -----------------------------------------------------------------------------


async def _later_imports(db: AsyncSession, project: UUID, records: int) -> list[UUID]:
    """Records imported and read since; the AI alone would exclude the last."""
    ids = await enroll_articles(
        db,
        project,
        [await make_screening_article(db, project, abstract=ABSTRACT) for _ in range(records)],
        by=MANAGER,
        enrolled_at=datetime.now(UTC),  # the whole test is one transaction
    )
    run = await new_run(db, project)
    for i in ids:
        await store_reading(db, run, i, **(AGAINST if i == ids[-1] else {}))
    await db.commit()
    return list(ids)


async def test_later_imports_wait_for_people_and_get_their_own_check(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    later = await _later_imports(db, project, 12)
    refused = await ask_check(db, project, "start")
    assert refused.json()["error"]["details"]["why"] == "deciding"
    await decide_all(db, project)
    read = await check_read(db, project)
    assert (read["why_not"], read["pool"]) == (None, 12)
    assert (await deciding(db, project))["not_covered"] == 12
    second = await start_in(db, project, later)
    await answer_all(db, MANAGER, later[:10])
    assert (await finished(db, project, second))["number"] == 2
    shown = (await check_read(db, project))["acceptance"]
    assert (shown["exclude"], shown["include"], shown["stop_waiting"]) == (1, 1, 0)
    await accepted(db, project)
    assert await _choices(db, project) == [("one_person", True), ("ai_only", True)]
    await decide_all(db, project)
    assert set(await _made(db, project)) == {*records[10:], *later[10:]}
    assert (await deciding(db, project))["take_back"]["returned"] == 8


async def test_who_let_the_ai_decide_is_told_as_long_as_it_does(db_session: AsyncSession) -> None:
    """Also while a later check is open, and after it ended without an acceptance."""
    db = db_session
    project, *_ = await finished_check(db)
    viewer = await add_member(db, project, "viewer")
    assert (await check_read(db, project))["in_force"] is None
    await accepted(db, project)
    let = (await check_read(db, project))["accepted"]
    await decide_all(db, project)
    later = await start_in(db, project, await _later_imports(db, project, 12))
    for ends in (False, True):
        if ends:
            assert (await ask_check(db, project, "give_up", later)).status_code == 200
        for who in (MANAGER, viewer):
            read = await check_read(db, project, who=who)
            assert (read["in_force"], read["accepted"]) == (let, None)
    await taken_back(db, project)
    assert (await check_read(db, project))["in_force"] is None


async def test_a_later_acceptance_does_not_wake_a_stopped_check(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Somebody chose one person halfway; the records left then are people's for good."""
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 12)
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    assert await decide_batch(db, project)
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    later = await _later_imports(db, project, 12)
    second = await start_in(db, project, later)
    await answer_all(db, MANAGER, later[:10])
    await finished(db, project, second)
    await accepted(db, project)
    assert (await deciding(db, project))["to_go"] == 12
    await decide_all(db, project)
    assert set(await _made(db, project)) == {*records[10:12], *later[10:]}


async def test_nothing_is_decided_while_a_later_check_is_open(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check drew records the first one left undecided under other criteria."""
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 12)
    project, records, _ = await finished_check(db, 24, against=[])
    await accepted(db, project)
    assert await decide_batch(db, project)
    await db.commit()
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await turn_on(db, project)
    run = await new_run(db, project)
    for record in records[12:]:
        await store_reading(db, run, record)
    for record in records[:12]:
        await store_reading(db, run, record)
    await db.commit()
    second = await start_in(db, project, records[12:])
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    assert not await decide_batch(db, project)
    assert (await deciding(db, project))["paused"] is True
    assert (await ask_take_back(db, project)).status_code == 200  # allowed meanwhile
    assert (await ask_check(db, project, "give_up", second)).status_code == 200
    assert not await decide_batch(db, project)


async def test_records_a_later_check_handled_are_not_to_go_for_the_first(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """New criteria stopped the first check halfway; the check under them drew the rest."""
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 12)
    project, records, _ = await finished_check(db, 24, against=[])
    await accepted(db, project)
    assert await decide_batch(db, project)
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await turn_on(db, project)
    run = await new_run(db, project)
    for record in records:
        await store_reading(db, run, record)
    await db.commit()
    second = await start_in(db, project, records[12:])
    await answer_all(db, MANAGER, records[12:22])
    await finished(db, project, second)
    paused = await deciding(db, project)
    assert (paused["to_go"], paused["paused"]) == (2, True)  # people answered ten of them
    await accepted(db, project)
    running = await deciding(db, project)
    assert (running["to_go"], running["paused"]) == (12, False)  # each record once
    await decide_all(db, project)
    state = await deciding(db, project)
    assert (state["to_go"], state["paused"], state["stalled"]) == (0, False, False)
    made = await _made(db, project)
    assert set(made) == {*records[10:12], *records[22:]}
    # With the first criteria again the first check goes on, and decides nothing a second time.
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    assert (await deciding(db, project))["to_go"] == 12
    await decide_all(db, project)
    assert await _left(db, records[22]) == "decided"
    again = await _made(db, project)
    assert {i: row.id for i, row in again.items()} == {i: row.id for i, row in made.items()}
    assert (await deciding(db, project))["to_go"] == 0


async def test_a_record_left_by_the_first_check_is_to_go_for_the_second(
    db_session: AsyncSession,
) -> None:
    """The newest check that drew a record says whether it is to go, also while it pauses."""
    db = db_session
    project, records, run = await check_project(db, 14, read=False)
    for i, record in enumerate(records):
        await store_reading(db, run, record, **(UNSURE if i >= 10 else {}))
    await db.commit()
    first = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:10])
    await finished(db, project, first)
    await accepted(db, project)
    await decide_all(db, project)
    assert await _made(db, project) == {}  # all four are left to people
    later = await _later_imports(db, project, 10)
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await turn_on(db, project)
    run = await new_run(db, project)
    for record in (*records, *later):
        await store_reading(db, run, record)
    await db.commit()
    second = await start_in(db, project, [*later, *records[10:]])
    await answer_all(db, MANAGER, later)
    await finished(db, project, second)
    await accepted(db, project)
    assert (await deciding(db, project))["to_go"] == 14
    await set_criteria(db, project, CRITERIA)
    await db.commit()
    state = await deciding(db, project)
    assert (state["to_go"], state["paused"]) == (4, True)  # people answered the others
    await answer_all(db, MANAGER, records[10:])
    state = await deciding(db, project)
    assert (state["to_go"], state["paused"], state["left_to_people"]) == (0, False, 4)
    await set_criteria(db, project, OTHER_CRITERIA)
    await db.commit()
    await decide_all(db, project)
    assert (await deciding(db, project))["left_to_people"] == 0  # the newer check found an answer


# --- Methods -----------------------------------------------------------------------------------


async def _methods(db: AsyncSession, project: UUID) -> dict[str, Any]:
    response = await request(db, MANAGER, "GET", f"/api/v1/projects/{project}/reporting/methods")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _recount(db: AsyncSession, project: UUID) -> dict[str, Any]:
    """The same figures from the rows alone, by another way than the service."""
    stmt = text(
        """
        WITH ta AS (
          SELECT a.id FROM screening_assignments a
          WHERE a.project_id = :p AND a.phase = 'title_abstract'
        ), answer AS (  -- one person decides: the newest answer that nobody withdrew
          SELECT DISTINCT ON (d.assignment_id) d.assignment_id, d.decision
          FROM screening_decisions d JOIN ta ON ta.id = d.assignment_id
          WHERE d.decision <> 'withdrawn' AND NOT EXISTS (
            SELECT 1 FROM screening_decisions w WHERE w.withdraws_id = d.id)
          ORDER BY d.assignment_id, d.created_at DESC
        ), ai AS (
          SELECT x.assignment_id, x.decision, c.identity FROM screening_ai_decisions x
          JOIN screening_ai_checks c ON c.id = x.check_id
          WHERE c.project_id = :p AND x.decision <> 'withdrawn' AND NOT EXISTS (
            SELECT 1 FROM screening_ai_decisions w WHERE w.withdraws_id = x.id)
        ), alone AS (
          SELECT ai.* FROM ai WHERE ai.assignment_id NOT IN (SELECT assignment_id FROM answer)
        ), both_ AS (
          SELECT (ai.decision = 'exclude') = (n.decision = 'exclude') AS same
          FROM ai JOIN answer n USING (assignment_id)
        ), pool AS (
          SELECT r.* FROM screening_ai_check_records r JOIN screening_ai_checks c
          ON c.id = r.check_id WHERE c.project_id = :p AND c.accepted_at IS NOT NULL
        )
        SELECT
          (SELECT count(*) FROM alone WHERE decision = 'exclude') AS excluded,
          (SELECT count(*) FROM alone WHERE decision = 'include') AS kept,
          (SELECT count(*) FROM both_ WHERE NOT same) AS changed,
          (SELECT count(*) FROM both_ WHERE same) AS confirmed,
          (SELECT count(*) FROM screening_ai_decisions x JOIN screening_ai_checks c
           ON c.id = x.check_id WHERE c.project_id = :p AND x.decision = 'withdrawn') AS taken_back,
          (SELECT count(*) FROM alone WHERE identity IS DISTINCT FROM CAST(:now AS text))
            AS earlier_criteria,
          (SELECT count(*) FROM ta WHERE id NOT IN (SELECT assignment_id FROM pool)
           AND id NOT IN (SELECT assignment_id FROM answer)
           AND id NOT IN (SELECT assignment_id FROM ai)) AS not_covered,
          (SELECT count(*) FROM pool WHERE left_because = 'rule') AS rule
        """
    )
    now = await identity_now(db, project, TITLE_ABSTRACT)
    row = (await db.execute(stmt, {"p": project, "now": now})).mappings().one()
    return dict(row)


class _Story:
    """What people do around the decisions, in an order drawn by the seed."""

    def __init__(self, db: AsyncSession, project: UUID, records: list[UUID], seed: int) -> None:
        self.db, self.project, self.records = db, project, records
        self.chance = random.Random(seed)  # noqa: S311 - a test's own dice

    async def step(self) -> str:
        do = self.chance.choice(
            [self.batch, self.batch, self.answers, self.answers, self.undo, self.imports]
            + [self.criteria, self.takes_back]
        )
        await do()
        await self.db.commit()
        return do.__name__

    async def batch(self) -> None:
        await decide_batch(self.db, self.project)

    async def answers(self) -> None:
        record = self.chance.choice(self.records)
        await answer(self.db, MANAGER, record, self.chance.choice(["include", "exclude"]))

    async def undo(self) -> None:
        """Of the newest answer, which is what the route takes."""
        newest = await self.db.scalar(
            select(ScreeningDecision.id)
            .join(ScreeningAssignment, ScreeningAssignment.id == ScreeningDecision.assignment_id)
            .where(ScreeningAssignment.project_id == self.project)
            .order_by(ScreeningDecision.created_at.desc())
            .limit(1)
        )
        body = {"phase": TITLE_ABSTRACT, "decision_id": str(newest)}
        response = await request(self.db, MANAGER, "POST", url(self.project, "undo"), body)
        assert response.status_code < 500, response.text

    async def imports(self) -> None:
        self.records += await _later_imports(self.db, self.project, 1)

    async def criteria(self) -> None:
        chosen = self.chance.choice([CRITERIA, OTHER_CRITERIA])
        await set_criteria(self.db, self.project, chosen)

    async def takes_back(self) -> None:
        if self.chance.random() < 0.3:
            await taken_back(self.db, self.project)


@pytest.mark.parametrize("seed", range(6))
async def test_methods_equal_a_recount(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, seed: int
) -> None:
    db = db_session
    monkeypatch.setattr(screening_ai_decisions, "BATCH", 5)
    project, records, run = await check_project(db, 24, against=[12, 13, 17, 20], read=False)
    for i, record in enumerate(records):
        kind = AGAINST if i in (12, 13, 17, 20) else UNSURE if i in (14, 21) else {}
        await store_reading(db, run, record, **kind)
    await db.commit()
    check = await start_in(db, project, records)
    await answer_all(db, MANAGER, records[:10])
    await finished(db, project, check)
    assert (await _methods(db, project))["ai_decisions"] is None
    await accepted(db, project)
    story = _Story(db, project, list(records), seed)
    told: list[str] = []
    for _ in range(25):
        told.append(await story.step())
        counts = (await _methods(db, project))["ai_decisions"]
        found = {k: v for k, v in counts.items() if k != "left_to_people"}
        assert found | {"rule": counts["left_to_people"]["rule"]} == await _recount(db, project), (
            told
        )


async def test_every_check_is_named_with_its_end_and_who_accepted_it(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, _ = await finished_check(db)
    (told,) = (await _methods(db, project))["screening_ai"]["checks"]
    assert (told["number"], told["ended_how"], told["people"]) == (1, "finished", 1)
    assert (told["drawn"], told["answered"], told["kept"], told["dropped"]) == (16, 10, 10, 0)
    assert (told["shown_percent"], told["placed_before"], told["seen_before"]) == (26, 0, 0)
    assert told["model"] and told["prompt_version"]
    assert (told["accepted_by"], told["accepted_at"], told["changed_later"]) == (None, None, 0)
    await accepted(db, project)
    await decide_all(db, project)
    await answer(db, MANAGER, records[0], "exclude")
    later = await _later_imports(db, project, 10)
    second = await start_in(db, project, later)
    viewer = await add_member(db, project, "viewer")
    response = await request(db, viewer, "GET", f"/api/v1/projects/{project}/reporting/methods")
    told, open_ = response.json()["data"]["screening_ai"]["checks"]
    assert (open_["number"], open_["ended_at"], open_["accepted_at"]) == (2, None, None)
    assert (open_["answered"], open_["kept"], open_["changed_later"]) == (None, None, None)
    assert (told["accepted_by"] is not None, told["changed_later"]) == (True, 1)
    assert (await ask_check(db, project, "give_up", second)).status_code == 200
    (_, told) = (await _methods(db, project))["screening_ai"]["checks"]
    assert (told["number"], told["ended_how"], told["dropped"]) == (2, "given_up", None)
    assert (told["placed_before"], told["changed_later"]) == (None, None)


async def test_an_answer_after_the_ai_decided_the_record_is_one_after_seeing_the_ai(
    db_session: AsyncSession,
) -> None:
    """The list and the record say "AI: Excluded" to everybody, whether or not somebody opened the
    findings, so Methods must not say that these answers came before it; nor after a take-back."""
    db = db_session
    project, records, _ = await finished_check(db)

    async def told() -> tuple[int, int, int, int]:
        phase = (await _methods(db, project))["screening_ai"]["title_abstract"]
        agreement = phase["agreement"] or {"fitted": 0, "not_fitted": 0}
        return (
            phase["answers"]["before"],
            phase["answers"]["after"],
            phase["full_text_answers_after"],
            agreement["fitted"] + agreement["not_fitted"],
        )

    assert await told() == (10, 0, 0, 0)
    await accepted(db, project)
    await answer(db, MANAGER, records[15], "include")  # the AI had not come to it yet
    await decide_all(db, project)
    assert await told() == (11, 0, 0, 11)
    await answer(db, MANAGER, records[12], "exclude")
    assert await told() == (11, 1, 0, 11)
    await answer(db, MANAGER, await _report(db, records[10]), "include")
    assert await told() == (11, 1, 1, 11)
    await taken_back(db, project)
    for record in (records[11], records[13], records[14]):
        await answer(db, MANAGER, record, "include")
    assert await told() == (11, 4, 1, 11)


async def test_the_count_nobody_read_stands_while_one_exclusion_of_the_ai_does(
    db_session: AsyncSession,
) -> None:
    """After another choice too."""
    db = db_session
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    await decide_all(db, project)
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert (await _methods(db, project))["ai_decisions"]["excluded"] == 2
    await answer(db, MANAGER, records[12], "exclude")
    told = (await _methods(db, project))["ai_decisions"]
    assert (told["excluded"], told["confirmed"]) == (1, 1)
    await answer(db, MANAGER, records[13], "include")
    told = (await _methods(db, project))["ai_decisions"]
    assert (told["excluded"], told["changed"]) == (0, 1)
