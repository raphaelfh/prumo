"""Screening decisions racing each other and the config, with real commits.

Every session here commits for real; ``throwaway_project`` deletes the project
(and, by cascade, its screening rows) and ``_members`` deletes the users it made.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Delete, func, select, text, update
from sqlalchemy import delete as sql_delete
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicatePair
from app.models.extraction import ExtractionEntityType, ExtractionRunStage, TemplateKind
from app.models.extraction_instance import ExtractionInstance
from app.models.project import Project
from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.duplicates import DuplicateAnswerCreate
from app.schemas.external_selection import ExternalSelectionResult, ExternalSelectionWrite
from app.schemas.llm_target import LlmTarget
from app.schemas.screening import (
    ScreeningArbitrationCreate,
    ScreeningDecisionCreate,
    ScreeningPolicyWrite,
    ScreeningUndo,
)
from app.schemas.screening_ai_only import ScreeningAiExpected
from app.schemas.study import OverlapFlagCreate, StudyCreate, StudyReportWrite
from app.services import external_selection_service, study_service
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.ai_extraction.landing import Generation, ProposalCandidate, ProposalLanding
from app.services.article_delete_service import delete_project_articles
from app.services.article_read_service import ArticleNotFoundError, ArticleRemovedDuplicateError
from app.services.current_run import CurrentRunResolver
from app.services.duplicate_answer_service import DuplicateAnswerService
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_read_service import waiting_groups
from app.services.duplicate_rules import FoundPair
from app.services.entry_hierarchy_service import EntryHierarchyService
from app.services.extraction_consensus_service import ExtractionConsensusService
from app.services.extraction_review_service import ExtractionReviewService
from app.services.hitl_session_service import HITLSessionService
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.screening_ai_decisions import decide_batch, decisions_state, take_back
from app.services.screening_ai_only import (
    accept,
    check_state,
    finish,
    give_up,
    missed_records,
    start_check,
)
from app.services.screening_ai_order import read_order
from app.services.screening_ai_show import read_differences, read_findings, read_results
from app.services.screening_assignment_states import assignment_states
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import load_policy
from app.services.screening_policy_service import ScreeningPolicyService
from app.services.screening_review_service import (
    AssignmentNotFoundError,
    ScreeningReviewService,
    get_assignment_ref,
)
from app.services.template_versioning import TemplateVersionService
from app.worker.tasks import screening_ai_tasks
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.ai_check import check_project
from tests.integration.helpers.ai_extraction import attempt_on
from tests.integration.helpers.ai_match import ABSTRACT, ready_to_read, save_choice, store_reading
from tests.integration.helpers.ai_only import ai_decides, ai_only_project, finished_check
from tests.integration.helpers.engine_setup import run_in_extract_at
from tests.integration.helpers.form_answers import extract_article, form_cell
from tests.integration.helpers.screening_ai_fixtures import add_reading, make_consent
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

Factory = async_sessionmaker[AsyncSession]
MANAGER = SEED.primary_profile
INCLUDE = ScreeningDecisionCreate(decision="include")
MAYBE = ScreeningDecisionCreate(decision="maybe")


@contextlib.asynccontextmanager
async def _screening(
    factory: Factory, *, reviewers: int, reviewer_count: int | None = 2
) -> AsyncIterator[tuple[UUID, list[UUID], UUID]]:
    """A committed project with ``reviewer_count`` (``None``: no choice stored), ``reviewers``
    reviewers and one enrolled article.

    Yields (project, reviewer ids, assignment id); the users are deleted after the project.
    """
    users: list[UUID] = []
    try:
        async with throwaway_project(factory) as project_id:
            async with factory() as s:
                users.extend(
                    [await add_member(s, project_id, "reviewer") for _ in range(reviewers)]
                )
                article = await make_screening_article(s, project_id)
                (assignment,) = await enroll_articles(s, project_id, [article], by=MANAGER)
                if reviewer_count is not None:
                    decides = {1: "one_person", 2: "two_people"}[reviewer_count]
                    await set_policy(s, project_id, title_abstract=decides)
                await s.commit()
            yield project_id, users, assignment
    finally:
        async with factory() as s:
            for table in ("public.profiles", "auth.users"):
                await s.execute(
                    text(f"DELETE FROM {table} WHERE id = ANY(:ids)"),  # noqa: S608 - fixed names
                    {"ids": users},
                )
            await s.commit()


async def _decide(
    factory: Factory,
    assignment: UUID,
    reviewer: UUID,
    answer: ScreeningDecisionCreate = INCLUDE,
) -> None:
    async with factory() as s:
        await ScreeningReviewService(s).decide(assignment, reviewer, answer)
        await s.commit()


async def _decision_rows(factory: Factory, assignment: UUID) -> int:
    async with factory() as s:
        stmt = (
            select(func.count())
            .select_from(ScreeningDecision)
            .where(ScreeningDecision.assignment_id == assignment)
        )
        return int((await s.execute(stmt)).scalar_one())


async def test_two_reviewers_deciding_at_once_are_both_kept_and_held(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=2) as (project_id, (a, b), assignment):
        await asyncio.gather(
            _decide(session_factory, assignment, a), _decide(session_factory, assignment, b)
        )

        assert await _decision_rows(session_factory, assignment) == 2
        assert await _state(session_factory, project_id, assignment) == "held"


async def test_cap_holds_when_three_reviewers_decide_at_once(session_factory: Factory) -> None:
    async with _screening(session_factory, reviewers=3) as (_, reviewers, assignment):
        results = await asyncio.gather(
            *(_decide(session_factory, assignment, r) for r in reviewers), return_exceptions=True
        )

        errors = [r for r in results if isinstance(r, BaseException)]
        assert len(errors) == 1
        assert isinstance(errors[0], ScreeningStateError)
        assert errors[0].code == "SCREENING_REVIEWER_CAP"
        assert await _decision_rows(session_factory, assignment) == 2


async def test_one_reviewer_posting_twice_at_once_writes_one_decision(
    session_factory: Factory,
) -> None:
    """The same-answer check runs under the assignment lock: the second post sees the first."""
    async with _screening(session_factory, reviewers=2) as (_, (a, _), assignment):
        await asyncio.gather(
            _decide(session_factory, assignment, a), _decide(session_factory, assignment, a)
        )

        assert await _decision_rows(session_factory, assignment) == 1


async def _wait_for_a_lock_waiter(factory: Factory) -> bool:
    """Poll (<= 1 s) until some backend waits on a lock it was not granted."""
    async with factory() as s:
        for _ in range(50):
            waiting = (
                await s.execute(text("SELECT count(*) FROM pg_locks WHERE NOT granted"))
            ).scalar_one()
            if waiting > 0:
                return True
            await s.rollback()  # a fresh snapshot of pg_locks on the next poll
            await asyncio.sleep(0.02)
    return False


async def test_solo_re_decide_racing_a_ruling_is_refused(session_factory: Factory) -> None:
    """The ruling check reads the post-lock snapshot: a re-decide parked on the lock is FINAL."""
    async with _screening(session_factory, reviewers=1, reviewer_count=1) as (
        _,
        (r,),
        assignment,
    ):
        await _decide(session_factory, assignment, r)
        locked = asyncio.Event()
        saw_waiter: list[bool] = []

        async def rule() -> None:
            async with session_factory() as s1:
                await ScreeningRepository(s1).lock_assignment(assignment)
                await ScreeningRepository(s1).add_arbitration(
                    assignment, "exclude", None, None, None, MANAGER
                )
                locked.set()
                saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                await s1.commit()

        async def redecide() -> None:
            await locked.wait()
            async with session_factory() as s2:
                await ScreeningReviewService(s2).decide(
                    assignment, r, ScreeningDecisionCreate(decision="maybe")
                )
                await s2.commit()

        results = await asyncio.gather(rule(), redecide(), return_exceptions=True)

        assert saw_waiter == [True]
        assert results[0] is None
        assert isinstance(results[1], ScreeningStateError)
        assert results[1].code == "SCREENING_DECISION_FINAL"
        assert await _decision_rows(session_factory, assignment) == 1


async def _current_decision_of(factory: Factory, project: UUID, assignment: UUID, who: UUID) -> str:
    async with factory() as s:
        rows = await ScreeningRepository(s).current_decisions(
            project_id=project, assignment_ids=[assignment], hold=timedelta(0)
        )
    return next(d.decision for d, _ in rows if d.reviewer_id == who)


async def _latest_ruling_of(factory: Factory, project: UUID, assignment: UUID) -> str:
    async with factory() as s:
        rulings = await ScreeningRepository(s).latest_rulings(
            project_id=project, assignment_ids=[assignment]
        )
    return rulings[assignment].decision


async def test_latest_decision_is_the_last_committed_not_the_first_started(
    session_factory: Factory,
) -> None:
    """Two writes of one seat overlap: the one whose transaction began first commits last.

    ``now()`` stamps the transaction start, so the late committer would carry
    the EARLIER ``created_at`` and the superseded row would read as current.
    """
    async with _screening(session_factory, reviewers=1) as (project_id, (a,), assignment):
        async with session_factory() as first, session_factory() as second:
            await first.execute(text("SELECT 1"))  # first's transaction starts now
            await ScreeningRepository(second).add_decision(assignment, a, "exclude", None, None)
            await second.commit()
            await ScreeningRepository(first).add_decision(assignment, a, "include", None, None)
            await first.commit()

        assert await _current_decision_of(session_factory, project_id, assignment, a) == "include"


async def test_latest_ruling_is_the_last_committed_not_the_first_started(
    session_factory: Factory,
) -> None:
    """Two arbitrators re-rule at once: same overlap, same trap, on the rulings."""
    async with _screening(session_factory, reviewers=1) as (project_id, _, assignment):
        async with session_factory() as first, session_factory() as second:
            await first.execute(text("SELECT 1"))  # first's transaction starts now
            await ScreeningRepository(second).add_arbitration(
                assignment, "exclude", None, None, None, MANAGER
            )
            await second.commit()
            await ScreeningRepository(first).add_arbitration(
                assignment, "include", None, None, None, MANAGER
            )
            await first.commit()

        assert await _latest_ruling_of(session_factory, project_id, assignment) == "include"


@contextlib.asynccontextmanager
async def _kept(factory: Factory) -> AsyncIterator[UUID]:
    """A committed project with two solo-included articles, full text on and protocol reasons set."""
    async with _screening(factory, reviewers=1, reviewer_count=1) as (project_id, (r,), first):
        async with factory() as s:
            second_article = await make_screening_article(s, project_id)
            (second,) = await enroll_articles(s, project_id, [second_article], by=MANAGER)
            await set_policy(s, project_id, title_abstract="one_person", full_text="one_person")
            await s.execute(
                text(
                    "UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"
                ),
                {"e": '{"exclusion": ["Wrong population"]}', "p": str(project_id)},
            )
            await s.commit()
        await _decide(factory, first, r)
        await _decide(factory, second, r)
        yield project_id


async def _save(s: AsyncSession, project_id: UUID, title_abstract: str, full_text: str) -> None:
    """A manager saves who decides over the choices stored now; the caller commits."""
    service = ScreeningPolicyService(s)
    read = await service.read(project_id)
    await service.set(
        project_id,
        MANAGER,
        ScreeningPolicyWrite(
            title_abstract=title_abstract,
            full_text=full_text,
            expected_title_abstract_id=read.title_abstract and read.title_abstract.id,
            expected_full_text_id=read.full_text and read.full_text.id,
        ),
    )


Step = Callable[[AsyncSession], Awaitable[object]]


async def _in_turn(factory: Factory, first: Step, second: Step) -> BaseException | None:
    """``first`` keeps its locks, uncommitted, until ``second`` is parked on one of them.

    Returns what refused ``second``, else ``None`` once both committed.
    """
    done = asyncio.Event()
    saw_waiter: list[bool] = []

    async def hold() -> None:
        async with factory() as s:
            await first(s)
            done.set()
            saw_waiter.append(await _wait_for_a_lock_waiter(factory))
            await s.commit()

    async def follow() -> None:
        await done.wait()
        async with factory() as s:
            await second(s)
            await s.commit()

    held, refused = await asyncio.gather(hold(), follow(), return_exceptions=True)
    assert held is None and saw_waiter == [True], (held, saw_waiter)
    return refused


def _answer(assignment: UUID, reviewer: UUID, **body: str) -> Step:
    decision = ScreeningDecisionCreate(**(body or {"decision": "include"}))

    async def step(s: AsyncSession) -> None:
        await ScreeningReviewService(s).decide(assignment, reviewer, decision)

    return step


def _choose(project_id: UUID, title_abstract: str, full_text: str = "none") -> Step:
    async def step(s: AsyncSession) -> None:
        await _save(s, project_id, title_abstract, full_text)

    return step


async def _state(factory: Factory, project_id: UUID, assignment: UUID) -> str:
    async with factory() as s:
        states = await assignment_states(
            s,
            project_id=project_id,
            phase="title_abstract",
            policy=await load_policy(s, project_id),
        )
    return states[assignment].state.phase


@pytest.mark.parametrize("answer_first", [True, False])
async def test_a_choice_and_an_answer_take_turns(
    session_factory: Factory, answer_first: bool
) -> None:
    """Each parks on the other's hold of the project row, whichever takes it first."""
    async with _screening(session_factory, reviewers=2, reviewer_count=1) as (
        project_id,
        (a, _),
        assignment,
    ):
        steps = [_answer(assignment, a), _choose(project_id, "two_people")]
        if not answer_first:
            steps.reverse()

        assert await _in_turn(session_factory, *steps) is None

        expected = "decided" if answer_first else "pending"
        assert await _state(session_factory, project_id, assignment) == expected


async def _choices(factory: Factory, project_id: UUID) -> tuple[list[str], list[str]]:
    """Every choice stored for title/abstract and for full text, oldest first."""
    async with factory() as s:
        policy = await load_policy(s, project_id)
    title_abstract, full_text = policy.title_abstract.history, policy.full_text.history
    return [c.decides for c in title_abstract], [c.decides for c in full_text]


async def test_two_first_answers_at_once_store_one_choice(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both read that there is no choice before either locks the project. One that already held
    it for share would deadlock here."""
    both_read = asyncio.Barrier(2)
    lock = ProjectRepository.lock_for_update

    async def lock_once_both_read(self: ProjectRepository, project_id: UUID) -> Project | None:
        await both_read.wait()
        return await lock(self, project_id)

    async with _screening(session_factory, reviewers=2, reviewer_count=None) as (
        project_id,
        (a, b),
        first,
    ):
        async with session_factory() as s:
            article = await make_screening_article(s, project_id)
            [second] = await enroll_articles(s, project_id, [article], by=MANAGER)
            await s.commit()
        monkeypatch.setattr(ProjectRepository, "lock_for_update", lock_once_both_read)

        async with asyncio.timeout(20):
            await asyncio.gather(
                _decide(session_factory, first, a), _decide(session_factory, second, b)
            )

        assert await _choices(session_factory, project_id) == (["one_person"], ["one_person"])
        for assignment in (first, second):
            assert await _state(session_factory, project_id, assignment) == "decided"


async def test_the_first_answer_posted_twice_at_once_is_one_row(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both read that there is no choice before either locks the project."""
    both_read = asyncio.Barrier(2)
    lock = ProjectRepository.lock_for_update

    async def lock_once_both_read(self: ProjectRepository, project_id: UUID) -> Project | None:
        await both_read.wait()
        return await lock(self, project_id)

    async with _screening(session_factory, reviewers=1, reviewer_count=None) as (
        project_id,
        (reviewer,),
        assignment,
    ):
        monkeypatch.setattr(ProjectRepository, "lock_for_update", lock_once_both_read)

        async with asyncio.timeout(20):
            await asyncio.gather(
                _decide(session_factory, assignment, reviewer),
                _decide(session_factory, assignment, reviewer),
            )

        assert await _choices(session_factory, project_id) == (["one_person"], ["one_person"])
        assert await _decision_rows(session_factory, assignment) == 1


@pytest.mark.parametrize("answer_first", [True, False])
async def test_a_first_answer_and_a_first_save_take_turns(
    session_factory: Factory, answer_first: bool
) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=None) as (
        project_id,
        (reviewer,),
        assignment,
    ):
        answer, save = _answer(assignment, reviewer), _choose(project_id, "two_people")
        steps = (answer, save) if answer_first else (save, answer)
        refused = await _in_turn(session_factory, *steps)

        if answer_first:
            assert isinstance(refused, ScreeningStateError)
            assert refused.code == "SCREENING_POLICY_CHANGED"
            assert await _choices(session_factory, project_id) == (["one_person"], ["one_person"])
            assert await _state(session_factory, project_id, assignment) == "decided"
        else:
            assert refused is None
            assert await _choices(session_factory, project_id) == (["two_people"], ["none"])
            assert await _state(session_factory, project_id, assignment) == "pending"


async def test_an_answer_that_waits_for_a_choice_is_judged_by_it(
    session_factory: Factory,
) -> None:
    """``load_policy`` runs after the project row is held: read before, the one-person choice
    the save replaced would still let this person answer again."""
    async with _screening(session_factory, reviewers=2, reviewer_count=1) as (
        project_id,
        (a, _),
        assignment,
    ):
        await _decide(session_factory, assignment, a)

        error = await _in_turn(
            session_factory,
            _choose(project_id, "two_people"),
            _answer(assignment, a, decision="maybe"),
        )

        assert isinstance(error, ScreeningStateError)
        assert error.code == "SCREENING_DECISION_FINAL"
        assert await _decision_rows(session_factory, assignment) == 1


@pytest.mark.parametrize("answer_first", [True, False])
async def test_a_second_answer_on_a_decided_record_is_refused_whatever_the_order(
    session_factory: Factory, answer_first: bool
) -> None:
    async with _screening(session_factory, reviewers=2, reviewer_count=1) as (
        project_id,
        (a, b),
        assignment,
    ):
        await _decide(session_factory, assignment, a)
        steps = [_answer(assignment, b), _choose(project_id, "two_people")]

        if answer_first:  # refused at once, so it holds nothing for the save to wait on
            with pytest.raises(ScreeningStateError) as refused:
                await _decide(session_factory, assignment, b)
            async with session_factory() as s:
                await steps[1](s)
                await s.commit()
            error: BaseException | None = refused.value
        else:
            error = await _in_turn(session_factory, steps[1], steps[0])

        assert isinstance(error, ScreeningStateError)
        assert error.code == "SCREENING_REVIEWER_CAP"
        assert await _decision_rows(session_factory, assignment) == 1
        assert await _state(session_factory, project_id, assignment) == "decided"


@pytest.mark.parametrize("full_text_first", [True, False])
async def test_a_title_abstract_change_and_a_full_text_answer_refuse_one_of_them(
    session_factory: Factory, full_text_first: bool
) -> None:
    """Both hold the project FOR SHARE; the title/abstract assignment lock puts them in turn."""
    async with _kept(session_factory) as project_id:
        async with session_factory() as s:
            repo = ScreeningRepository(s)
            ta_of = await repo.live_assignment_ids_by_article(
                project_id=project_id, phase="title_abstract"
            )
            ft_of = await repo.live_assignment_ids_by_article(
                project_id=project_id, phase="full_text"
            )
            article, assignment = next(iter(ta_of.items()))
            [(decision, _)] = await repo.current_decisions(
                project_id=project_id, assignment_ids=[assignment], hold=timedelta(0)
            )
        reviewer = decision.reviewer_id
        full_text = _answer(ft_of[article], reviewer)
        change = _answer(
            assignment, reviewer, decision="exclude", exclusion_reason="Wrong population"
        )

        if full_text_first:
            error = await _in_turn(session_factory, full_text, change)
            assert isinstance(error, ScreeningStateError)
            assert error.code == "SCREENING_PHASE_ADVANCED"
        else:
            error = await _in_turn(session_factory, change, full_text)
            assert isinstance(error, AssignmentNotFoundError)

        assert await _decision_rows(session_factory, assignment) == (1 if full_text_first else 2)
        assert await _decision_rows(session_factory, ft_of[article]) == int(full_text_first)


@contextlib.asynccontextmanager
async def _checkable(factory: Factory) -> AsyncIterator[tuple[UUID, UUID, UUID, UUID]]:
    """A requested check over two enrolled records with one PMID.

    Yields (project, reviewer, the copy, the copy's assignment); the older record is kept.
    """
    async with _screening(factory, reviewers=1) as (project_id, (reviewer,), first):
        async with factory() as s:
            older = select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == first)
            await s.execute(
                update(Article).where(Article.id == older.scalar_subquery()).values(pmid="77")
            )
            copy = await make_screening_article(s, project_id, title="Copy", pmid="77")
            (assignment,) = await enroll_articles(s, project_id, [copy], by=MANAGER)
            await DuplicateCheckService(s).request(project_id)
            await s.commit()
        yield project_id, reviewer, copy, assignment


async def _check_duplicates(factory: Factory, project_id: UUID) -> None:
    async with factory() as s:
        await DuplicateCheckService(s).run(project_id)


async def _removed_ids(factory: Factory, project_id: UUID) -> list[UUID]:
    async with factory() as s:
        return await ScreeningRepository(s).removed_duplicate_ids(project_id=project_id)


async def test_an_answer_that_beats_the_check_to_the_lock_keeps_its_record(
    session_factory: Factory,
) -> None:
    """The check compared the records, parks on the project lock behind an uncommitted answer,
    and reads again once it has the lock: the answered copy is now the one it keeps."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        decided = asyncio.Event()
        saw_waiter: list[bool] = []

        async def decide() -> None:
            async with session_factory() as s1:
                await ScreeningReviewService(s1).decide(assignment, reviewer, INCLUDE)
                decided.set()
                saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                await s1.commit()

        async def check() -> None:
            await decided.wait()
            await _check_duplicates(session_factory, project_id)

        await asyncio.gather(decide(), check())

        assert saw_waiter == [True]
        removed = await _removed_ids(session_factory, project_id)
        assert len(removed) == 1 and copy not in removed
        assert await _decision_rows(session_factory, assignment) == 1


def _hold_the_check(
    monkeypatch: pytest.MonkeyPatch, factory: Factory
) -> tuple[asyncio.Event, list[bool]]:
    """Once its removals are written the check sets the event and, still holding the project
    lock, waits until someone is parked on a lock; the list says whether anyone was."""
    applied = asyncio.Event()
    saw_waiter: list[bool] = []
    finish = DuplicateCheckService._finish

    async def finish_late(self: DuplicateCheckService, *args: Any) -> bool:
        applied.set()
        saw_waiter.append(await _wait_for_a_lock_waiter(factory))
        return await finish(self, *args)

    monkeypatch.setattr(DuplicateCheckService, "_finish", finish_late)
    return applied, saw_waiter


async def test_an_answer_that_waits_for_the_check_is_refused_on_a_removed_copy(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check has written its removals and still holds the lock: the parked answer then
    finds the copy gone, so no answer lands on a record nobody will see."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def decide() -> None:
            await applied.wait()
            await _decide(session_factory, assignment, reviewer)

        results = await asyncio.gather(
            _check_duplicates(session_factory, project_id), decide(), return_exceptions=True
        )

        assert saw_waiter == [True]
        assert results[0] is None
        assert isinstance(results[1], AssignmentNotFoundError)
        assert await _removed_ids(session_factory, project_id) == [copy]
        assert await _decision_rows(session_factory, assignment) == 0


async def test_the_comparison_holds_no_lock(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An answer commits while the records are being compared, without waiting."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        find = DuplicateCheckService._find

        async def find_then_decide(self: DuplicateCheckService, pid: UUID) -> list[FoundPair]:
            pairs = await find(self, pid)
            async with asyncio.timeout(5):
                await _decide(session_factory, assignment, reviewer)
            return pairs

        monkeypatch.setattr(DuplicateCheckService, "_find", find_then_decide)
        await _check_duplicates(session_factory, project_id)

        removed = await _removed_ids(session_factory, project_id)
        assert len(removed) == 1 and copy not in removed


# --- a selection or a study link racing the check ----------------------------------

Write = Callable[[AsyncSession], Awaitable[object]]


async def _select(db: AsyncSession, project_id: UUID, copy: UUID) -> object:
    body = ExternalSelectionWrite(article_ids=[copy], source="Rayyan")
    return await external_selection_service.select_articles(db, project_id, MANAGER, body)


async def _writer(factory: Factory, name: str, project_id: UUID, copy: UUID) -> Write:
    """The named writer on the copy, with what it needs already committed."""
    link = StudyReportWrite(article_id=copy, justification="Same registry number")
    if name == "create_study":
        body = StudyCreate(label="Trial", reports=[link])
        return lambda db: study_service.create_study(db, project_id, MANAGER, body)
    async with factory() as s:
        if name == "link_report":
            other = await make_screening_article(s, project_id, title="Another report")
            first = StudyReportWrite(article_id=other, justification="The trial")
            study = await study_service.create_study(
                s, project_id, MANAGER, StudyCreate(label="Trial", reports=[first])
            )
            await s.commit()
            return lambda db: study_service.link_report(db, project_id, study.id, MANAGER, link)
        if name == "select_again":
            await _select(s, project_id, copy)
            await external_selection_service.remove(s, project_id, [copy], MANAGER)
            await s.commit()
    return lambda db: _select(db, project_id, copy)


WRITERS = ["select", "select_again", "create_study", "link_report"]


@pytest.mark.parametrize("name", WRITERS)
async def test_a_record_selected_or_linked_before_the_check_has_the_lock_is_kept(
    session_factory: Factory, name: str
) -> None:
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        write = await _writer(session_factory, name, project_id, copy)
        written = asyncio.Event()
        saw_waiter: list[bool] = []

        async def person() -> None:
            async with session_factory() as s1:
                await write(s1)
                written.set()
                saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                await s1.commit()

        async def check() -> None:
            await written.wait()
            await _check_duplicates(session_factory, project_id)

        async with asyncio.timeout(20):
            await asyncio.gather(person(), check())

        assert saw_waiter == [True]
        removed = await _removed_ids(session_factory, project_id)
        assert len(removed) == 1 and copy not in removed


@pytest.mark.parametrize("name", WRITERS)
async def test_a_record_the_check_just_removed_is_refused(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        write = await _writer(session_factory, name, project_id, copy)
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def person() -> object:
            await applied.wait()
            async with session_factory() as s:
                result = await write(s)
                await s.commit()
                return result

        async with asyncio.timeout(20):
            checked, answer = await asyncio.gather(
                _check_duplicates(session_factory, project_id), person(), return_exceptions=True
            )

        assert saw_waiter == [True]
        assert checked is None
        assert await _removed_ids(session_factory, project_id) == [copy]
        if name.startswith("select"):
            assert isinstance(answer, ExternalSelectionResult)
            assert answer.selected == 0
            assert [(s.article_id, s.reason) for s in answer.skipped] == [
                (copy, "removed_duplicate")
            ]
        else:
            assert isinstance(answer, ArticleNotFoundError)


async def test_an_overlap_flag_on_a_record_the_check_just_removed_is_refused(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        async with session_factory() as s:
            other = await make_screening_article(s, project_id, title="Another report")
            await s.commit()
        body = OverlapFlagCreate(article_a=copy, article_b=other, reason="Same cohort")
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def person() -> None:
            await applied.wait()
            async with session_factory() as s:
                await study_service.create_flag(s, project_id, MANAGER, body)
                await s.commit()

        async with asyncio.timeout(20):
            checked, answer = await asyncio.gather(
                _check_duplicates(session_factory, project_id), person(), return_exceptions=True
            )

        assert saw_waiter == [True]
        assert checked is None
        assert isinstance(answer, ArticleNotFoundError)


# --- extraction racing the check ---------------------------------------------------


async def _extraction_template(factory: Factory, project_id: UUID) -> tuple[UUID, UUID]:
    """A committed template with one study section and one repeating one: (template, group)."""
    async with factory() as s:
        templates = TemplateFactory(s, project_id, MANAGER)
        template = await templates.create()
        await templates.add_study_section(template, name="study")
        group = await templates.add_container(template)
        await s.commit()
    return template, group


def _open_form(work: str, project_id: UUID, article: UUID, template: UUID, group: UUID) -> Write:
    """One way a form is opened on a record."""
    on = {"project_id": project_id, "article_id": article, "user_id": MANAGER}

    async def write(db: AsyncSession) -> None:
        if work == "session":
            await HITLSessionService(db).open_or_resume(
                kind=TemplateKind.EXTRACTION, project_template_id=template, **on
            )
        elif work == "run":
            await RunLifecycleService(db).create_run(project_template_id=template, **on)
        elif work == "ai_run":
            await CurrentRunResolver(db).resolve_or_create_extract(template_id=template, **on)
        else:
            await EntryHierarchyService(db).create_entry(
                template_id=template,
                entity_type_id=group,
                parent_instance_id=None,
                label="Model",
                entity_key=None,
                **on,
            )

    return write


async def _first_work(
    factory: Factory, work: str, project_id: UUID, article: UUID, template: UUID
) -> Write:
    """The first thing written in the article's form, which is open and committed here."""
    async with factory() as s:
        run = await run_in_extract_at(
            s, project_id=project_id, article_id=article, template_id=template
        )
        entry, field = await form_cell(s, run)
        if work == "final_answer":
            run.stage = ExtractionRunStage.CONSENSUS.value
        await s.commit()
        at = {"run_id": run.id, "instance_id": entry, "field_id": field}

    async def write(db: AsyncSession) -> None:
        if work == "answer":
            await ExtractionReviewService(db).record_decision(
                **at, reviewer_id=MANAGER, decision="edit", value={"value": "x"}
            )
        elif work == "final_answer":
            await ExtractionConsensusService(db).record_consensus(
                **at, consensus_user_id=MANAGER, mode="manual_override", value={"value": "x"}
            )
        else:
            instance = await db.get(ExtractionInstance, entry)
            assert instance is not None
            section = await db.get(ExtractionEntityType, instance.entity_type_id)
            attempt = await attempt_on(db, run)
            await ProposalLanding(db, user_id=str(MANAGER)).land(
                run,
                section,
                instance,
                [
                    ProposalCandidate(
                        field_id=field, field_name="answered", proposed_value={"value": "x"}
                    )
                ],
                Generation(LlmTarget(provider="openai", model="m"), None, attempt.id),
            )

    return write


FIRST_WORK = ["answer", "final_answer", "ai_proposal"]


@pytest.mark.parametrize("work", FIRST_WORK)
async def test_work_written_before_the_check_has_the_lock_keeps_its_record(
    session_factory: Factory, work: str
) -> None:
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        template, _ = await _extraction_template(session_factory, project_id)
        write = await _first_work(session_factory, work, project_id, copy, template)
        written = asyncio.Event()
        saw_waiter: list[bool] = []

        async def person() -> None:
            async with session_factory() as s1:
                await write(s1)
                written.set()
                saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                await s1.commit()

        async def check() -> None:
            await written.wait()
            await _check_duplicates(session_factory, project_id)

        async with asyncio.timeout(20):
            await asyncio.gather(person(), check())

        assert saw_waiter == [True]
        removed = await _removed_ids(session_factory, project_id)
        assert len(removed) == 1 and copy not in removed


@pytest.mark.parametrize("work", ["session", "run", "entry", "ai_run", *FIRST_WORK])
async def test_a_form_that_waits_for_the_check_is_refused_on_a_removed_copy(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, work: str
) -> None:
    """Opening it, and the first thing written in one that was only open."""
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        template, group = await _extraction_template(session_factory, project_id)
        if work in FIRST_WORK:
            write = await _first_work(session_factory, work, project_id, copy, template)
        else:
            write = _open_form(work, project_id, copy, template, group)
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def person() -> None:
            await applied.wait()
            async with session_factory() as s:
                await write(s)
                await s.commit()

        async with asyncio.timeout(20):
            checked, answer = await asyncio.gather(
                _check_duplicates(session_factory, project_id), person(), return_exceptions=True
            )

        assert saw_waiter == [True]
        assert checked is None
        assert isinstance(answer, ArticleRemovedDuplicateError)
        assert await _removed_ids(session_factory, project_id) == [copy]


@pytest.mark.parametrize("creator", ["open_for_session", "resolve_or_create_extract"])
async def test_a_run_creator_takes_the_project_before_the_coordinate(
    session_factory: Factory, creator: str
) -> None:
    """Parked on the project, it holds no advisory lock that the project's holder could want."""
    options = {"parameters": {}} if creator == "open_for_session" else {}
    async with _checkable(session_factory) as (project_id, _, copy, _assignment):
        template, _group = await _extraction_template(session_factory, project_id)

        async def create() -> None:
            async with session_factory() as s:
                await getattr(CurrentRunResolver(s), creator)(
                    project_id=project_id,
                    article_id=copy,
                    template_id=template,
                    user_id=MANAGER,
                    **options,
                )
                await s.commit()

        async with session_factory() as holding:
            await ProjectRepository(holding).lock_for_update(project_id)
            creating = asyncio.create_task(create())
            assert await _wait_for_a_lock_waiter(session_factory)
            async with asyncio.timeout(5):
                await take_advisory_xact_lock(holding, copy, template)
            await holding.commit()
        async with asyncio.timeout(20):
            await creating


# --- an article deleted while the check applies --------------------------------------


@contextlib.asynccontextmanager
async def _waiting_pair(factory: Factory) -> AsyncIterator[tuple[UUID, UUID, UUID]]:
    """(project, one record, the other) of a pair a first check left waiting, a second asked."""
    async with throwaway_project(factory) as project_id:
        async with factory() as s:
            title = "Machine learning for sepsis prediction in adults"
            pair = [await make_screening_article(s, project_id, title=title) for _ in range(2)]
            await DuplicateCheckService(s).request(project_id)
            await s.commit()
        await _check_duplicates(factory, project_id)
        async with factory() as s:
            await DuplicateCheckService(s).request(project_id)
            await s.commit()
        yield project_id, pair[0], pair[1]


async def _delete_article(factory: Factory, project_id: UUID, article_id: UUID) -> None:
    async with factory() as s:
        await delete_project_articles(s, project_id=project_id, article_ids=[article_id])
        await s.commit()


async def _pairs_and_status(factory: Factory, project_id: UUID) -> tuple[int, str]:
    async with factory() as s:
        count = select(func.count()).where(ArticleDuplicatePair.project_id == project_id)
        pairs = int((await s.execute(count)).scalar_one())
        return pairs, (await DuplicateCheckService(s).read(project_id)).status


async def test_deleting_an_article_while_the_check_replaces_its_pairs_is_no_deadlock(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The deletion starts right after the check took the pair rows away: it must already be
    waiting for the article, not hold it while it waits for the pair."""
    async with _waiting_pair(session_factory) as (project_id, article, _):
        deletions: list[asyncio.Task[None]] = []
        saw_waiter: list[bool] = []

        async with session_factory() as checking:
            execute = checking.execute

            async def execute_then_delete(statement: Any, *args: Any, **kwargs: Any) -> Any:
                result = await execute(statement, *args, **kwargs)
                if isinstance(statement, Delete) and not deletions:
                    deletions.append(
                        asyncio.create_task(_delete_article(session_factory, project_id, article))
                    )
                    saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                return result

            monkeypatch.setattr(checking, "execute", execute_then_delete)
            async with asyncio.timeout(20):
                results = await asyncio.gather(
                    DuplicateCheckService(checking).run(project_id), return_exceptions=True
                )
                results += await asyncio.gather(*deletions, return_exceptions=True)

        assert saw_waiter == [True]
        assert results == [False, None]
        assert await _pairs_and_status(session_factory, project_id) == (0, "done")


async def test_a_check_that_waits_for_a_deletion_plans_without_the_article(
    session_factory: Factory,
) -> None:
    async with _waiting_pair(session_factory) as (project_id, article, _):
        saw_waiter: list[bool] = []
        async with session_factory() as deleting:
            await delete_project_articles(deleting, project_id=project_id, article_ids=[article])
            check = asyncio.create_task(_check_duplicates(session_factory, project_id))
            saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
            await deleting.commit()
        async with asyncio.timeout(20):
            await check

        assert saw_waiter == [True]
        assert await _pairs_and_status(session_factory, project_id) == (0, "done")


async def test_a_deletion_of_several_articles_locks_them_in_id_order(
    session_factory: Factory,
) -> None:
    """The order the check takes them in: parked on the lowest, it holds no other."""
    async with throwaway_project(session_factory) as project_id:
        async with session_factory() as s:
            low, *rest = sorted(uuid4() for _ in range(5))
            for article_id in (*reversed(rest), low):
                await make_screening_article(s, project_id, id=article_id)
            await s.commit()

        async def delete_all() -> None:
            async with session_factory() as s:
                await delete_project_articles(
                    s, project_id=project_id, article_ids=[*reversed(rest), low]
                )
                await s.commit()

        async with session_factory() as holding:
            one = select(Article.id).where(Article.id == low)
            await holding.execute(one.with_for_update(read=True, key_share=True))
            deletion = asyncio.create_task(delete_all())
            saw_waiter = await _wait_for_a_lock_waiter(session_factory)
            others = select(Article.id).where(Article.id.in_(rest))
            free = await holding.execute(
                others.with_for_update(read=True, key_share=True, skip_locked=True)
            )
            assert set(free.scalars()) == set(rest)
            await holding.commit()
        async with asyncio.timeout(20):
            await deletion
        assert saw_waiter


async def test_every_writer_at_once_ends_without_a_deadlock(session_factory: Factory) -> None:
    """The check, a group settled, that taken back, a record restored, an answer, a selection, a
    study link, an import's request, extraction work, a template republish and a choice being
    set, together and several times over: none of them deadlocks."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        link = await _writer(session_factory, "create_study", project_id, copy)
        template, group = await _extraction_template(session_factory, project_id)

        async def republish(db: AsyncSession) -> None:
            await TemplateVersionService(db).republish(
                project_id=project_id, project_template_id=template, user_id=MANAGER
            )

        async def committed(write: Write) -> None:
            async with session_factory() as s:
                await write(s)
                await s.commit()

        async def import_batch(db: AsyncSession) -> None:
            await make_screening_article(db, project_id, title="Imported", pmid="77")
            await db.commit()
            await DuplicateCheckService(db).request(project_id)

        async def settle(db: AsyncSession) -> None:
            for waiting in await waiting_groups(db, project_id):
                body = DuplicateAnswerCreate(
                    version=waiting.version,
                    kept_article_id=waiting.copies[0].article_id,
                    same=[c.article_id for c in waiting.copies[1:]],
                    different=[],
                )
                await DuplicateAnswerService(db).answer(project_id, MANAGER, body)

        async def take_back(db: AsyncSession) -> None:
            latest = await DuplicateRepository(db).latest_verdicts(project_id=project_id)
            for ruling in latest:
                if ruling.decided_by == MANAGER and ruling.verdict != "cleared":
                    await DuplicateAnswerService(db).undo(project_id, MANAGER, [ruling.id])

        for turn in range(5):
            # A new section each turn, so the republish has instances to write.
            async with session_factory() as s:
                await TemplateFactory(s, project_id, MANAGER).add_study_section(
                    template, name=f"section_{turn}", sort_order=turn + 1
                )
                await s.commit()
            async with asyncio.timeout(30):
                results = await asyncio.gather(
                    _check_duplicates(session_factory, project_id),
                    committed(import_batch),
                    committed(lambda db: _select(db, project_id, copy)),
                    committed(link),
                    committed(settle),
                    committed(take_back),
                    committed(
                        lambda db: DuplicateAnswerService(db).restore(project_id, MANAGER, copy)
                    ),
                    _decide(session_factory, assignment, reviewer),
                    committed(_open_form("session", project_id, copy, template, group)),
                    committed(_open_form("ai_run", project_id, copy, template, group)),
                    committed(_open_form("entry", project_id, copy, template, group)),
                    committed(republish),
                    committed(_choose(project_id, "one_person", ("none", "one_person")[turn % 2])),
                    return_exceptions=True,
                )
            # A refusal is an answer; a deadlock or any other database error is not.
            refusals = (
                ScreeningStateError,
                AssignmentNotFoundError,
                ArticleNotFoundError,
                ArticleRemovedDuplicateError,
                study_service.StudyConflictError,
            )
            unexpected = [
                r for r in results if isinstance(r, BaseException) and not isinstance(r, refusals)
            ]
            assert unexpected == []


def _undo(project_id: UUID, reviewer: UUID, decision_id: UUID) -> Step:
    body = ScreeningUndo(phase="title_abstract", decision_id=decision_id)

    async def step(s: AsyncSession) -> None:
        await ScreeningReviewService(s).undo(project_id, reviewer, body)

    return step


async def _counted(factory: Factory, project_id: UUID) -> list[tuple[UUID, UUID]]:
    """(reviewer, decision id) of every answer that counts."""
    async with factory() as s:
        rows = await ScreeningRepository(s).current_decisions(
            project_id=project_id, hold=timedelta(0)
        )
    return [(row.reviewer_id, row.id) for row, _ in rows]


@pytest.mark.parametrize("undo_first", [True, False])
async def test_an_undo_and_the_colleagues_answer_take_turns(
    session_factory: Factory, undo_first: bool
) -> None:
    """Both succeed whatever the order: an answer that lands first leaves the record held."""
    async with _screening(session_factory, reviewers=2) as (project_id, (a, b), assignment):
        await _decide(session_factory, assignment, a)
        [(_, mine)] = await _counted(session_factory, project_id)
        steps = [_undo(project_id, a, mine), _answer(assignment, b)]
        if not undo_first:
            steps.reverse()

        assert await _in_turn(session_factory, *steps) is None

        assert [who for who, _ in await _counted(session_factory, project_id)] == [b]
        assert await _state(session_factory, project_id, assignment) == "pending"


async def test_the_same_undo_twice_at_once_withdraws_one_answer(session_factory: Factory) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=1) as (
        project_id,
        (a,),
        assignment,
    ):
        await _decide(session_factory, assignment, a)
        await _decide(session_factory, assignment, a, MAYBE)
        newest = (await _counted(session_factory, project_id))[0][1]

        error = await _in_turn(
            session_factory, _undo(project_id, a, newest), _undo(project_id, a, newest)
        )

        assert isinstance(error, ScreeningStateError)
        assert error.code == "SCREENING_NOT_LAST_ANSWER"
        assert await _decision_rows(session_factory, assignment) == 3


async def test_an_undo_that_beats_the_check_to_the_lock_frees_its_record(
    session_factory: Factory,
) -> None:
    """The check waits on the project row, then finds neither copy answered: the newer goes."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        await _decide(session_factory, assignment, reviewer)
        [(_, mine)] = await _counted(session_factory, project_id)
        undone = asyncio.Event()
        saw_waiter: list[bool] = []

        async def undo() -> None:
            async with session_factory() as s1:
                await _undo(project_id, reviewer, mine)(s1)
                undone.set()
                saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
                await s1.commit()

        async def check() -> None:
            await undone.wait()
            await _check_duplicates(session_factory, project_id)

        await asyncio.gather(undo(), check())

        assert saw_waiter == [True]
        assert await _removed_ids(session_factory, project_id) == [copy]


async def test_an_undo_that_waits_for_the_check_still_finds_its_record(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check keeps the answered copy; the undo waits, then withdraws on it."""
    async with _checkable(session_factory) as (project_id, reviewer, copy, assignment):
        await _decide(session_factory, assignment, reviewer)
        [(_, mine)] = await _counted(session_factory, project_id)
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def undo() -> None:
            await applied.wait()
            async with session_factory() as s:
                await _undo(project_id, reviewer, mine)(s)
                await s.commit()

        await asyncio.gather(_check_duplicates(session_factory, project_id), undo())

        assert saw_waiter == [True]
        removed = await _removed_ids(session_factory, project_id)
        assert len(removed) == 1 and copy not in removed
        assert await _counted(session_factory, project_id) == []


async def test_both_of_a_pair_resolving_at_once_keep_both_final_answers(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=2) as (project_id, pair, assignment):
        async with session_factory() as s:
            ids = [
                await add_decision(s, assignment, who, decision)
                for who, decision in zip(pair, ("include", "exclude"), strict=True)
            ]
            await s.commit()

        async def resolve(who: UUID, selected: UUID) -> None:
            async with session_factory() as s:
                await ScreeningReviewService(s).arbitrate(
                    assignment,
                    who,
                    ScreeningArbitrationCreate(
                        ruled_on_decision_ids=ids, selected_decision_id=selected
                    ),
                )
                await s.commit()

        await asyncio.gather(*(resolve(who, mine) for who, mine in zip(pair, ids, strict=True)))

        async with session_factory() as s:
            stmt = select(ScreeningArbitration.decided_by).where(
                ScreeningArbitration.assignment_id == assignment
            )
            assert set((await s.execute(stmt)).scalars()) == set(pair)
        assert await _state(session_factory, project_id, assignment) == "decided"


async def test_two_rulings_at_once_that_saw_none_keep_the_first(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=2) as (_, pair, assignment):
        async with session_factory() as s:
            ids = [
                await add_decision(s, assignment, who, decision)
                for who, decision in zip(pair, ("include", "exclude"), strict=True)
            ]
            await s.commit()

        def rule(who: UUID, selected: UUID) -> Step:
            body = ScreeningArbitrationCreate(
                ruled_on_decision_ids=ids, selected_decision_id=selected, seen_ruling_id=None
            )

            async def step(s: AsyncSession) -> None:
                await ScreeningReviewService(s).arbitrate(assignment, who, body)

            return step

        steps = [rule(who, mine) for who, mine in zip(pair, ids, strict=True)]
        refused = await _in_turn(session_factory, *steps)

        assert isinstance(refused, ScreeningStateError)
        assert refused.code == "SCREENING_STALE_DECISIONS"
        async with session_factory() as s:
            stmt = select(ScreeningArbitration.decided_by).where(
                ScreeningArbitration.assignment_id == assignment
            )
            assert list((await s.execute(stmt)).scalars()) == [pair[0]]


# --- a group settled while someone else writes ----------------------------------------


@contextlib.asynccontextmanager
async def _askable(
    factory: Factory,
) -> AsyncIterator[tuple[UUID, UUID, UUID, UUID, Callable[..., Step]]]:
    """Two enrolled records a check left waiting: (project, reviewer, copy, its assignment, how
    to answer the group as it was shown)."""
    async with _screening(factory, reviewers=1, reviewer_count=1) as (project_id, (r,), first):
        async with factory() as s:
            title = "Machine learning for sepsis prediction in adults"
            await s.execute(
                update(Article).where(Article.project_id == project_id).values(title=title)
            )
            copy = await make_screening_article(s, project_id, title=title)
            (assignment,) = await enroll_articles(s, project_id, [copy], by=MANAGER)
            await DuplicateCheckService(s).request(project_id)
            await s.commit()
        await _check_duplicates(factory, project_id)
        async with factory() as s:
            (group,) = await waiting_groups(s, project_id)
        kept, asked = (c.article_id for c in group.copies)
        assert asked == copy

        def answer(**lists: list[UUID]) -> Step:
            body = DuplicateAnswerCreate(
                version=group.version,
                kept_article_id=kept,
                **{"same": [], "different": [], **lists},
            )

            async def step(s: AsyncSession) -> None:
                await DuplicateAnswerService(s).answer(project_id, MANAGER, body)

            return step

        yield project_id, r, copy, assignment, answer


def _group_changed(refused: BaseException | None) -> bool:
    return isinstance(refused, ScreeningStateError) and refused.code == "DUPLICATE_GROUP_CHANGED"


@pytest.mark.parametrize("first", ["same", "different"])
async def test_two_managers_settle_one_group_once(session_factory: Factory, first: str) -> None:
    second = {"same": "different", "different": "same"}[first]
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):
        refused = await _in_turn(
            session_factory, answer(**{first: [copy]}), answer(**{second: [copy]})
        )

        assert _group_changed(refused)
        removed = await _removed_ids(session_factory, project_id)
        assert removed == ([copy] if first == "same" else [])


async def _import_and_ask(factory: Factory, project_id: UUID) -> UUID:
    """A third record like the two, and a check of it requested."""
    async with factory() as s:
        title = "Machine learning for sepsis prediction in adults"
        new = await make_screening_article(s, project_id, title=title)
        await DuplicateCheckService(s).request(project_id)
        await s.commit()
    return new


async def test_a_check_that_waits_for_an_answer_keeps_it(session_factory: Factory) -> None:
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):
        new = await _import_and_ask(session_factory, project_id)

        async def check(s: AsyncSession) -> None:
            await DuplicateCheckService(s).run(project_id)

        assert await _in_turn(session_factory, answer(same=[copy]), check) is None

        assert await _removed_ids(session_factory, project_id) == [copy]
        async with session_factory() as s:
            (group,) = await waiting_groups(s, project_id)
        assert [c.article_id for c in group.copies][1:] == [new]


async def test_an_answer_that_waits_for_the_check_is_judged_by_the_new_group(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):
        await _import_and_ask(session_factory, project_id)
        applied, saw_waiter = _hold_the_check(monkeypatch, session_factory)

        async def settle() -> None:
            await applied.wait()
            async with session_factory() as s:
                await answer(same=[copy])(s)
                await s.commit()

        async with asyncio.timeout(20):
            checked, refused = await asyncio.gather(
                _check_duplicates(session_factory, project_id), settle(), return_exceptions=True
            )

        assert (checked, saw_waiter) == (None, [True])
        assert _group_changed(refused)
        assert await _removed_ids(session_factory, project_id) == []


@pytest.mark.parametrize("settled_first", [True, False])
@pytest.mark.parametrize("work", ["screening", "extraction"])
async def test_a_group_settled_and_work_on_its_copy_take_turns(
    session_factory: Factory, work: str, settled_first: bool
) -> None:
    async with _askable(session_factory) as (project_id, r, copy, assignment, answer):
        template, _ = await _extraction_template(session_factory, project_id)
        write = (
            _answer(assignment, r)
            if work == "screening"
            else await _first_work(session_factory, "answer", project_id, copy, template)
        )
        steps = [answer(same=[copy]), write]

        refused = await _in_turn(session_factory, *(steps if settled_first else reversed(steps)))

        if settled_first:
            gone = {
                "screening": AssignmentNotFoundError,
                "extraction": ArticleRemovedDuplicateError,
            }[work]
            assert isinstance(refused, gone)
            assert await _removed_ids(session_factory, project_id) == [copy]
        else:
            # The copy is now the one with work, so it is the one to keep.
            assert _group_changed(refused)
            assert await _removed_ids(session_factory, project_id) == []


async def test_an_answer_holds_its_records_against_a_deletion(session_factory: Factory) -> None:
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):

        async def delete(s: AsyncSession) -> None:
            await delete_project_articles(s, project_id=project_id, article_ids=[copy])

        refused = await _in_turn(session_factory, delete, answer(same=[copy]))
        assert isinstance(refused, ArticleNotFoundError)
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):

        async def delete_next(s: AsyncSession) -> None:
            await delete_project_articles(s, project_id=project_id, article_ids=[copy])

        assert await _in_turn(session_factory, answer(same=[copy]), delete_next) is None
        assert await _removed_ids(session_factory, project_id) == []


async def test_a_selection_that_waited_for_the_restore_closes_its_undo(
    session_factory: Factory,
) -> None:
    """The selection is dated by the start of its transaction, before the Restore it waited for."""
    async with _askable(session_factory) as (project_id, _, copy, _assignment, answer):
        async with session_factory() as s:
            await answer(same=[copy])(s)
            await s.commit()
        async with session_factory() as selecting, session_factory() as restoring:
            await selecting.execute(text("SELECT now()"))
            restored = await DuplicateAnswerService(restoring).restore(project_id, MANAGER, copy)
            selection = asyncio.create_task(_select(selecting, project_id, copy))
            assert await _wait_for_a_lock_waiter(session_factory)
            await restoring.commit()
            async with asyncio.timeout(5):
                await selection
            await selecting.commit()

        async with session_factory() as s:
            with pytest.raises(ScreeningStateError) as refused:
                await DuplicateAnswerService(s).undo(project_id, MANAGER, [restored.verdict_id])
        assert refused.value.code == "DUPLICATE_UNDO_CLOSED"


# --- a record deleted while somebody answers it ---------------------------------------


@pytest.mark.parametrize("write", ["answer", "ruling", "undo"])
async def test_an_answer_that_waits_for_a_deletion_finds_no_record(
    session_factory: Factory, write: str
) -> None:
    """The deletion holds the article and not yet its assignment. A write that took the
    assignment first would deadlock with the cascade."""
    async with _screening(session_factory, reviewers=2) as (project_id, (a, b), assignment):
        async with session_factory() as s:
            row = await s.get(ScreeningAssignment, assignment)
            assert row is not None
            article_id = row.article_id
            answers = []
            if write != "answer":
                answers.append(await add_decision(s, assignment, a, "include"))
            if write == "ruling":
                answers.append(await add_decision(s, assignment, b, "exclude"))
            await s.commit()

        async def rule(s: AsyncSession) -> None:
            body = ScreeningArbitrationCreate(decision="include", ruled_on_decision_ids=answers)
            await ScreeningReviewService(s).arbitrate(assignment, MANAGER, body)

        step = {
            "answer": lambda: _answer(assignment, a),
            "ruling": lambda: rule,
            "undo": lambda: _undo(project_id, a, answers[0]),
        }[write]()

        async def write_it() -> None:
            async with session_factory() as s:
                await step(s)
                await s.commit()

        async with session_factory() as deleting:
            one = select(Article.id).where(Article.id == article_id)
            await deleting.execute(one.with_for_update())
            writing = asyncio.create_task(write_it())
            saw_waiter = await _wait_for_a_lock_waiter(session_factory)
            await delete_project_articles(deleting, project_id=project_id, article_ids=[article_id])
            await deleting.commit()
        async with asyncio.timeout(20):
            [refused] = await asyncio.gather(writing, return_exceptions=True)

        assert saw_waiter
        if write == "undo":
            assert isinstance(refused, ScreeningStateError)
            assert refused.code == "SCREENING_NOT_LAST_ANSWER"
        else:
            assert isinstance(refused, AssignmentNotFoundError)


async def _full_text_in(s: AsyncSession, article_id: UUID) -> int:
    rows = select(ScreeningAssignment.id).where(
        ScreeningAssignment.article_id == article_id, ScreeningAssignment.phase == "full_text"
    )
    return len((await s.execute(rows)).all())


@pytest.mark.parametrize("write", ["answer", "ruling"])
async def test_keeping_a_record_while_its_article_is_deleted_is_no_deadlock(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, write: str
) -> None:
    """The write came first: it holds the record, and the full-text row it adds needs the
    article. The deletion must be waiting for the article, not hold it while it waits for the
    record. The other order is the test above."""
    async with _screening(session_factory, reviewers=2) as (project_id, (a, b), assignment):
        async with session_factory() as s:
            row = await s.get(ScreeningAssignment, assignment)
            assert row is not None
            article_id = row.article_id
            answers = []
            if write == "ruling":
                # Only its removed copy was kept, so the ruling is what enters it in full text.
                copy = await make_screening_article(s, project_id)
                [copied] = await enroll_articles(s, project_id, [copy], by=MANAGER)
                for person in (a, b):
                    answers.append(await add_decision(s, assignment, person, "exclude"))
                    await add_decision(s, copied, person, "include")
                await remove_duplicate(s, project_id, copy, article_id)
            await s.commit()

        deletions: list[asyncio.Task[None]] = []
        saw_waiter: list[bool] = []
        name = {"answer": "add_decision", "ruling": "add_arbitration"}[write]
        add = getattr(ScreeningRepository, name)

        async def delete_then_add(*args: Any, **kwargs: Any) -> Any:
            deletions.append(
                asyncio.create_task(_delete_article(session_factory, project_id, article_id))
            )
            saw_waiter.append(await _wait_for_a_lock_waiter(session_factory))
            return await add(*args, **kwargs)

        monkeypatch.setattr(ScreeningRepository, name, delete_then_add)
        async with asyncio.timeout(20), session_factory() as s:
            service = ScreeningReviewService(s)
            if write == "answer":
                await service.decide(assignment, a, INCLUDE)
            else:
                body = ScreeningArbitrationCreate(decision="include", ruled_on_decision_ids=answers)
                await service.arbitrate(assignment, MANAGER, body)
            assert await _full_text_in(s, article_id) == 1
            await s.commit()
            results = await asyncio.gather(*deletions, return_exceptions=True)

        assert (saw_waiter, results) == ([True], [None])
        async with session_factory() as s:
            assert await _full_text_in(s, article_id) == 0


# --- starting beside other writers -------------------------------------------------------------


async def _work_on(factory: Factory, project_id: UUID, *articles: UUID) -> None:
    """Committed extraction work on each article."""
    async with factory() as s:
        for article in articles:
            await extract_article(s, project_id, article)
        await s.commit()


async def _article_of(factory: Factory, assignment: UUID) -> UUID:
    async with factory() as s:
        row = await s.get(ScreeningAssignment, assignment)
        assert row is not None
        return row.article_id


def _start_marking(project_id: UUID, confirmed: int) -> Step:
    """The first save, confirmed, that also marks the articles with data."""

    async def step(s: AsyncSession) -> None:
        body = ScreeningPolicyWrite(
            title_abstract="one_person",
            full_text="none",
            expected_title_abstract_id=None,
            expected_full_text_id=None,
            confirmed_affected=confirmed,
            mark_selected=True,
        )
        await ScreeningPolicyService(s).set(project_id, MANAGER, body)

    return step


async def _take_back(db: AsyncSession, project_id: UUID, article: UUID) -> None:
    await external_selection_service.remove(db, project_id, [article], MANAGER)


async def _selected(factory: Factory, project_id: UUID) -> list[UUID]:
    async with factory() as s:
        return await external_selection_service.active_ids(s, project_id)


FIRST_WRITERS = ["extraction", "selection", "import", "deletion", "request"]


@pytest.mark.parametrize("answer_first", [True, False])
@pytest.mark.parametrize("name", FIRST_WRITERS)
async def test_a_first_answer_and_another_writer_take_turns(
    session_factory: Factory, name: str, answer_first: bool
) -> None:
    """Whoever is second waits, and a choice is stored if and only if the answer is."""
    async with _screening(session_factory, reviewers=1, reviewer_count=None) as (
        project_id,
        (reviewer,),
        assignment,
    ):
        article = await _article_of(session_factory, assignment)
        if name == "extraction":
            template, _ = await _extraction_template(session_factory, project_id)
            work = await _first_work(session_factory, "answer", project_id, article, template)

        async def add_article(s: AsyncSession) -> None:
            await make_screening_article(s, project_id, title="Imported")
            await DuplicateCheckService(s).request(project_id)

        async def delete(s: AsyncSession) -> None:
            await delete_project_articles(s, project_id=project_id, article_ids=[article])

        async def extract(s: AsyncSession) -> None:
            await work(s)

        writer: Step = {
            "extraction": extract,
            "selection": lambda s: _select(s, project_id, article),
            "import": add_article,
            "deletion": delete,
            "request": lambda s: DuplicateCheckService(s).request(project_id),
        }[name]
        steps = [_answer(assignment, reviewer), writer]
        if not answer_first:
            steps.reverse()

        async with asyncio.timeout(20):
            refused = await _in_turn(session_factory, *steps)

        answered = answer_first or name not in ("extraction", "deletion")
        if answered:
            assert refused is None
        elif name == "extraction":
            assert isinstance(refused, ScreeningStateError)
            assert refused.code == "SCREENING_CONFIRM_NEEDED"
        else:
            assert isinstance(refused, AssignmentNotFoundError)
        stored = ["one_person"] if answered else []
        assert await _choices(session_factory, project_id) == (stored, stored)
        kept = answered and name != "deletion"
        assert await _decision_rows(session_factory, assignment) == int(kept)


async def test_first_answers_beside_every_writer_end_without_a_deadlock(
    session_factory: Factory,
) -> None:
    """Two first answers, a first save that marks, extraction work, a selection and its removal,
    the check, an import and a deletion, together in a project that has not begun."""
    refusals = (
        ScreeningStateError,
        AssignmentNotFoundError,
        ArticleNotFoundError,
        ArticleRemovedDuplicateError,
        external_selection_service.ExternalSelectionNotFoundError,
    )
    for _ in range(5):
        async with _screening(session_factory, reviewers=2, reviewer_count=None) as (
            project_id,
            (a, b),
            first,
        ):
            async with session_factory() as s:
                worked, doomed, copy = [
                    await make_screening_article(s, project_id, title=t, pmid=p)
                    for t, p in (("Worked", "1"), ("Doomed", "2"), ("Copy", "1"))
                ]
                [second] = await enroll_articles(s, project_id, [copy], by=MANAGER)
                await DuplicateCheckService(s).request(project_id)
                await s.commit()
            await _work_on(session_factory, project_id, worked, doomed)
            async with session_factory() as s:
                await _select(s, project_id, copy)
                await s.commit()
            template, group = await _extraction_template(session_factory, project_id)

            async def committed(step: Step) -> None:
                async with session_factory() as s:
                    await step(s)
                    await s.commit()

            async def add_article(s: AsyncSession) -> None:
                await make_screening_article(s, project_id, title="Imported", pmid="1")
                await DuplicateCheckService(s).request(project_id)

            async with asyncio.timeout(30):
                results = await asyncio.gather(
                    committed(_answer(first, a)),
                    committed(_answer(second, b)),
                    committed(_start_marking(project_id, 2)),
                    committed(_start_marking(project_id, 1)),
                    committed(_open_form("run", project_id, copy, template, group)),
                    committed(partial(_select, project_id=project_id, copy=worked)),
                    committed(partial(_take_back, project_id=project_id, article=copy)),
                    _check_duplicates(session_factory, project_id),
                    committed(add_article),
                    _delete_article(session_factory, project_id, doomed),
                    return_exceptions=True,
                )
            unexpected = [
                r for r in results if isinstance(r, BaseException) and not isinstance(r, refusals)
            ]
            assert unexpected == []
            title_abstract, full_text = await _choices(session_factory, project_id)
            assert len(title_abstract) == len(full_text) <= 1


async def test_a_start_that_marks_waits_for_a_deletion_and_asks_again(
    session_factory: Factory,
) -> None:
    """The article being deleted is one the manager confirmed: the count is another now."""
    async with _screening(session_factory, reviewers=0, reviewer_count=None) as (
        project_id,
        _,
        assignment,
    ):
        doomed = await _article_of(session_factory, assignment)
        async with session_factory() as s:
            stays = await make_screening_article(s, project_id)
            await s.commit()
        await _work_on(session_factory, project_id, doomed, stays)

        async def delete(s: AsyncSession) -> None:
            await delete_project_articles(s, project_id=project_id, article_ids=[doomed])

        refused = await _in_turn(session_factory, delete, _start_marking(project_id, 2))

        assert isinstance(refused, ScreeningStateError), repr(refused)
        assert refused.code == "SCREENING_CONFIRM_NEEDED"
        assert refused.details == {"affected": 1}
        assert await _choices(session_factory, project_id) == ([], [])
        assert await _selected(session_factory, project_id) == []


async def test_a_start_marks_only_what_was_confirmed(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A selection taken back between the confirmed count and the mark must not be made again."""
    async with _screening(session_factory, reviewers=0, reviewer_count=None) as (
        project_id,
        _,
        assignment,
    ):
        confirmed = await _article_of(session_factory, assignment)
        async with session_factory() as s:
            taken_back = await make_screening_article(s, project_id)
            await _select(s, project_id, taken_back)
            await s.commit()
        await _work_on(session_factory, project_id, confirmed, taken_back)
        removals: list[asyncio.Task[None]] = []

        async def take_back() -> None:
            async with session_factory() as s:
                await _take_back(s, project_id, taken_back)
                await s.commit()

        mark = ScreeningPolicyService._mark_selected

        async def mark_late(self: ScreeningPolicyService, *args: Any) -> None:
            removals.append(asyncio.create_task(take_back()))
            # Either it waits for this save, or it is through before the mark.
            await asyncio.wait(removals, timeout=1)
            await mark(self, *args)

        monkeypatch.setattr(ScreeningPolicyService, "_mark_selected", mark_late)
        async with asyncio.timeout(20), session_factory() as s:
            await _start_marking(project_id, 1)(s)
            await s.commit()
            await asyncio.gather(*removals)

        assert await _selected(session_factory, project_id) == [confirmed]


async def test_a_first_answer_that_waits_for_the_projects_deletion_finds_no_record(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=None) as (
        project_id,
        (reviewer,),
        assignment,
    ):

        async def delete(s: AsyncSession) -> None:
            await s.execute(sql_delete(Project).where(Project.id == project_id))

        refused = await _in_turn(session_factory, delete, _answer(assignment, reviewer))

        assert isinstance(refused, AssignmentNotFoundError), repr(refused)


# --- a second look at what the AI found ---------------------------------------------------


async def _excluded_with_nothing_against(
    factory: Factory, project_id: UUID, people: list[UUID], assignment: UUID
) -> list[UUID]:
    """Everybody excluded what the AI finds nothing against, and was shown so: the answers."""
    async with factory() as s:
        decides = "one_person" if len(people) == 1 else "two_people"
        s.add(
            ScreeningPolicy(
                project_id=project_id,
                phase="title_abstract",
                decides=decides,
                ai_match=True,
                created_at=func.clock_timestamp() - timedelta(minutes=90),
            )
        )
        consent = await make_consent(s, project_id, MANAGER)
        run = ScreeningAiRun(
            project_id=project_id,
            created_by=MANAGER,
            consent_id=consent,
            identity="identity",
            engine={"provider": "openai", "model": "gpt-4o-mini"},
            prompt={
                "version": "v1",
                "criteria": [{"id": "1", "kind": "inclusion", "text": "Adults"}],
            },
            assignment_ids=[assignment],
        )
        s.add(run)
        await s.flush()
        await add_reading(s, run.id, assignment)
        answers = [await add_decision(s, assignment, who, "exclude") for who in people]
        await s.commit()
    return answers


async def _look(factory: Factory, project_id: UUID, who: UUID) -> int:
    async with factory() as s:
        listed = await read_differences(
            s, project_id=project_id, phase="title_abstract", person_id=who
        )
        await s.commit()
        return len(listed)


async def test_keeping_twice_at_once_stores_one_answer(session_factory: Factory) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=1) as (project, us, record):
        (mine,) = await _excluded_with_nothing_against(session_factory, project, us, record)
        assert await _look(session_factory, project, us[0]) == 1
        keep = ScreeningDecisionCreate(decision="exclude", confirms_decision_id=mine)
        await asyncio.gather(*(_decide(session_factory, record, us[0], keep) for _ in range(3)))
        assert await _decision_rows(session_factory, record) == 2
        assert await _look(session_factory, project, us[0]) == 0


async def test_two_who_settle_a_second_look_at_once_leave_one_ruling(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=2) as (project, us, record):
        answers = await _excluded_with_nothing_against(session_factory, project, us, record)
        assert [await _look(session_factory, project, who) for who in us] == [1, 1]

        async def rule(who: UUID, decision: str) -> None:
            async with session_factory() as s:
                body = ScreeningArbitrationCreate(
                    ruled_on_decision_ids=answers, decision=decision, seen_ruling_id=None
                )
                await ScreeningReviewService(s).arbitrate(record, who, body)
                await s.commit()

        done = await asyncio.gather(
            rule(us[0], "exclude"), rule(us[1], "include"), return_exceptions=True
        )
        (refused,) = [r for r in done if r is not None]
        assert isinstance(refused, ScreeningStateError)
        assert refused.code == "SCREENING_STALE_DECISIONS"
        async with session_factory() as s:
            rulings = await s.scalar(
                select(func.count()).where(ScreeningArbitration.assignment_id == record)
            )
        assert rulings == 1


async def test_a_result_read_twice_at_once_is_marked_once(session_factory: Factory) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=1) as (project, us, record):
        await _excluded_with_nothing_against(session_factory, project, us, record)

        async def read() -> str:
            async with session_factory() as s:
                (result,) = await read_results(
                    s,
                    project_id=project,
                    phase="title_abstract",
                    person_id=us[0],
                    assignment_ids=[record],
                )
                await s.commit()
                return result.state

        assert set(await asyncio.gather(*(read() for _ in range(4)))) <= {"shown", "outdated"}
        await asyncio.gather(*(_look(session_factory, project, us[0]) for _ in range(4)))
        async with session_factory() as s:
            marks = list(
                await s.scalars(
                    select(ScreeningAiView.what).where(ScreeningAiView.assignment_id == record)
                )
            )
        assert marks.count("second_look") == 1 and len(marks) == len(set(marks))


async def test_a_mark_waits_for_a_deletion_under_way_and_is_not_stored(
    session_factory: Factory,
) -> None:
    async with _screening(session_factory, reviewers=1, reviewer_count=1) as (project, us, record):
        await _excluded_with_nothing_against(session_factory, project, us, record)
        async with session_factory() as deleting, session_factory() as s:
            reading = await s.scalar(
                select(ScreeningAiSuggestion.id).where(
                    ScreeningAiSuggestion.assignment_id == record
                )
            )
            assert reading is not None
            await deleting.execute(sql_delete(Article).where(Article.project_id == project))
            marking = asyncio.create_task(
                ScreeningAiRepository(s).store_views(
                    person_id=us[0], what="order", shown=[(record, reading)]
                )
            )
            await asyncio.sleep(0.3)
            assert not marking.done()
            await deleting.commit()
            await marking
            await s.commit()
            assert (
                await s.scalar(select(func.count()).where(ScreeningAiView.assignment_id == record))
                == 0
            )


# --- the random check -----------------------------------------------------------------------


@contextlib.asynccontextmanager
async def _to_check(
    factory: Factory, monkeypatch: pytest.MonkeyPatch, *, ai_first: bool = False
) -> AsyncIterator[tuple[UUID, list[UUID]]]:
    """A committed project a check can start in: (project, its 12 records). The first one is
    excluded and may be listed in Second look, so 11 can be drawn."""
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())
    project = None
    try:
        async with factory() as s:
            project, records, _ = await check_project(s)
            if ai_first:
                saved = await save_choice(s, project, {"match": True, "shows": "before"})
                assert saved.status_code == 200, saved.text
            await add_decision(s, records[0], MANAGER, "exclude", created_at=datetime.now(UTC))
            await s.commit()
        yield project, records
    finally:
        async with factory() as s:
            await s.execute(text("DELETE FROM public.projects WHERE id = :p"), {"p": project})
            await s.commit()


Ask = Callable[[AsyncSession, UUID, list[UUID]], Awaitable[Any]]


async def _ask_results(s: AsyncSession, project: UUID, records: list[UUID]) -> Any:
    (read,) = await read_results(
        s,
        project_id=project,
        phase="title_abstract",
        person_id=MANAGER,
        assignment_ids=records[1:2],
    )
    return read.state


def _ask_findings(*, show_now: bool) -> Ask:
    async def ask(s: AsyncSession, _: UUID, records: list[UUID]) -> Any:
        ref = await get_assignment_ref(s, records[1])
        return (await read_findings(s, ref, person_id=MANAGER, show_now=show_now)).state

    return ask


async def _ask_differences(s: AsyncSession, project: UUID, _: list[UUID]) -> Any:
    listed = await read_differences(
        s, project_id=project, phase="title_abstract", person_id=MANAGER
    )
    return "shown" if listed else "hidden"


async def _ask_order(s: AsyncSession, project: UUID, _: list[UUID]) -> Any:
    order = await read_order(s, project_id=project, phase="title_abstract", person_id=MANAGER)
    return "shown" if order.above or order.below else "hidden"


#: What is asked, whether it needs AI first, and how many records a check draws once it was given.
AI_REPLIES = {
    "results": (_ask_results, True, 10),
    "findings": (_ask_findings(show_now=False), True, 10),
    "show now": (_ask_findings(show_now=True), False, 10),
    "differences": (_ask_differences, False, 11),
    "order": (_ask_order, True, 11),
}


async def _drawn_ids(factory: Factory, project: UUID) -> set[UUID]:
    async with factory() as s:
        return set(
            await s.scalars(
                select(ScreeningAiCheckRecord.assignment_id)
                .join(ScreeningAiCheck, ScreeningAiCheck.id == ScreeningAiCheckRecord.check_id)
                .where(ScreeningAiCheck.project_id == project)
            )
        )


@pytest.mark.parametrize("name", AI_REPLIES)
async def test_a_result_under_way_is_marked_before_a_check_draws(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """The reply came first: its mark is stored, and the start, which waited, leaves the record
    out. A place in the order alone does not take it out."""
    ask, ai_first, left = AI_REPLIES[name]
    async with _to_check(session_factory, monkeypatch, ai_first=ai_first) as (project, records):
        asked = asyncio.Event()
        waited: list[bool] = []

        async def reply() -> None:
            async with session_factory() as s:
                assert await ask(s, project, records) == "shown"
                asked.set()
                waited.append(await _wait_for_a_lock_waiter(session_factory))
                await s.commit()

        async def start() -> None:
            await asked.wait()
            async with session_factory() as s:
                await start_check(s, project_id=project, person_id=MANAGER)
                await s.commit()

        async with asyncio.timeout(20):
            await asyncio.gather(reply(), start())
        assert waited == [True]
        drawn = await _drawn_ids(session_factory, project)
        assert len(drawn) == left
        assert (records[1] in drawn) == (left == 11)


@pytest.mark.parametrize("name", AI_REPLIES)
async def test_a_result_asked_while_a_check_starts_is_hidden(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    ask, ai_first, _ = AI_REPLIES[name]
    async with _to_check(session_factory, monkeypatch, ai_first=ai_first) as (project, records):
        started = asyncio.Event()
        waited: list[bool] = []
        given: list[Any] = []

        async def start() -> None:
            async with session_factory() as s:
                await start_check(s, project_id=project, person_id=MANAGER)
                started.set()
                waited.append(await _wait_for_a_lock_waiter(session_factory))
                await s.commit()

        async def reply() -> None:
            await started.wait()
            async with session_factory() as s:
                try:
                    given.append(await ask(s, project, records))
                except ScreeningStateError as refused:
                    given.append(refused.code)
                await s.commit()

        async with asyncio.timeout(20):
            await asyncio.gather(start(), reply())
        assert waited == [True]
        assert given == ["SCREENING_AI_CHECK_OPEN" if name in ("show now", "order") else "hidden"]
        assert len(await _drawn_ids(session_factory, project)) == 11
        async with session_factory() as s:
            marks = await s.scalar(
                select(func.count())
                .select_from(ScreeningAiView)
                .where(ScreeningAiView.assignment_id.in_(records))
            )
        assert marks == 0


async def test_two_managers_start_one_check(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _to_check(session_factory, monkeypatch) as (project, _):

        async def start() -> str:
            async with session_factory() as s:
                try:
                    await start_check(s, project_id=project, person_id=MANAGER)
                except ScreeningStateError as refused:
                    return refused.code
                await s.commit()
                return "started"

        both = await asyncio.gather(start(), start())
        assert sorted(both) == ["SCREENING_AI_CHECK_OPEN", "started"]
        assert len(await _drawn_ids(session_factory, project)) == 11


async def test_an_answer_under_way_is_seen_by_the_draw(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _to_check(session_factory, monkeypatch) as (project, records):
        answered = asyncio.Event()

        async def person() -> None:
            async with session_factory() as s:
                await ScreeningReviewService(s).decide(records[1], MANAGER, INCLUDE)
                answered.set()
                assert await _wait_for_a_lock_waiter(session_factory)
                await s.commit()

        async def start() -> None:
            await answered.wait()
            async with session_factory() as s:
                await start_check(s, project_id=project, person_id=MANAGER)
                await s.commit()

        async with asyncio.timeout(20):
            await asyncio.gather(person(), start())
        assert records[1] not in await _drawn_ids(session_factory, project)


async def _a_check_with_ten_kept(factory: Factory, project: UUID) -> UUID:
    """The id of an open check whose first ten records are kept."""
    async with factory() as s:
        check = await start_check(s, project_id=project, person_id=MANAGER)
        await s.commit()
    order = sorted(await _places(factory, check))
    async with factory() as s:
        for _, record in order[:10]:
            await add_decision(s, record, MANAGER, "include", created_at=datetime.now(UTC))
        await s.commit()
    return check


async def _places(factory: Factory, check: UUID) -> list[tuple[int, UUID]]:
    row = ScreeningAiCheckRecord
    async with factory() as s:
        found = await s.execute(
            select(row.position, row.assignment_id).where(row.check_id == check)
        )
        return [(position, record) for position, record in found]


async def test_an_undo_under_way_is_seen_by_the_finish(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _to_check(session_factory, monkeypatch) as (project, records):
        check = await _a_check_with_ten_kept(session_factory, project)
        undone = asyncio.Event()

        async def person() -> None:
            async with session_factory() as s:
                last = (
                    await s.scalars(
                        select(ScreeningDecision)
                        .where(ScreeningDecision.assignment_id.in_(records))
                        .order_by(ScreeningDecision.created_at.desc())
                        .limit(1)
                    )
                ).one()
                body = ScreeningUndo(phase="title_abstract", decision_id=last.id)
                await ScreeningReviewService(s).undo(project, MANAGER, body)
                undone.set()
                assert await _wait_for_a_lock_waiter(session_factory)
                await s.commit()

        async def manager() -> None:
            await undone.wait()
            async with session_factory() as s:
                with pytest.raises(ScreeningStateError) as refused:
                    await finish(s, project_id=project, person_id=MANAGER, check_id=check)
                assert refused.value.details == {"why": "waiting"}

        async with asyncio.timeout(20):
            await asyncio.gather(person(), manager())


async def test_a_check_ends_once_when_two_managers_end_it(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One finishes it and the other gives it up: the second is told that it has ended."""
    async with _to_check(session_factory, monkeypatch) as (project, records):
        check = await _a_check_with_ten_kept(session_factory, project)
        first_done = asyncio.Event()

        async def first() -> None:
            async with session_factory() as s:
                await finish(s, project_id=project, person_id=MANAGER, check_id=check)
                first_done.set()
                assert await _wait_for_a_lock_waiter(session_factory)
                await s.commit()

        async def second() -> None:
            await first_done.wait()
            async with session_factory() as s:
                with pytest.raises(ScreeningStateError) as refused:
                    await give_up(s, project_id=project, person_id=MANAGER, check_id=check)
                assert refused.value.details == {"why": "ended"}

        async with asyncio.timeout(20):
            await asyncio.gather(first(), second())
        async with session_factory() as s:
            how = select(ScreeningAiCheck.ended_how).where(ScreeningAiCheck.id == check)
            assert await s.scalar(how) == "finished"


async def test_the_missed_records_asked_while_another_check_starts_are_hidden(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _to_check(session_factory, monkeypatch) as (project, records):
        ended = await _a_check_with_ten_kept(session_factory, project)
        async with session_factory() as s:
            await finish(s, project_id=project, person_id=MANAGER, check_id=ended)
            await s.commit()
        async with session_factory() as s:
            run = await s.scalar(
                select(ScreeningAiRun.id).where(ScreeningAiRun.project_id == project)
            )
            assert run is not None
            articles = [
                await make_screening_article(s, project, title=f"New {i}", abstract=ABSTRACT)
                for i in range(10)
            ]
            for record in await enroll_articles(s, project, articles, by=MANAGER):
                await store_reading(s, run, record)
            await s.commit()
        started = asyncio.Event()

        async def start() -> None:
            async with session_factory() as s:
                await start_check(s, project_id=project, person_id=MANAGER)
                started.set()
                assert await _wait_for_a_lock_waiter(session_factory)
                await s.commit()

        async def ask() -> None:
            await started.wait()
            async with session_factory() as s:
                with pytest.raises(ScreeningStateError) as refused:
                    await missed_records(s, project_id=project, person_id=MANAGER, check_id=ended)
                assert refused.value.code == "SCREENING_AI_CHECK_OPEN"

        async with asyncio.timeout(20):
            await asyncio.gather(start(), ask())


# --- what the AI decided alone -------------------------------------------------------------


@contextlib.asynccontextmanager
async def _ai_only(
    factory: Factory, monkeypatch: pytest.MonkeyPatch, records: int = 3
) -> AsyncIterator[tuple[UUID, list[UUID], UUID]]:
    """A committed project where the AI decides alone: (project, assignments, accepted check)."""
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())
    project = None
    try:
        async with factory() as s:
            project, assignments, check = await ai_only_project(s, records)
        yield project, assignments, check
    finally:
        async with factory() as s:
            await s.execute(text("DELETE FROM public.projects WHERE id = :p"), {"p": project})
            await s.commit()


async def test_two_people_answer_over_it_at_once_and_one_is_refused(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with (
        _screening(session_factory, reviewers=2) as (_, people, _),
        _ai_only(session_factory, monkeypatch) as (_, (record, *_), check),
    ):
        async with session_factory() as s:
            await ai_decides(s, check, record, "include")
        done = await asyncio.gather(
            *(_decide(session_factory, record, person) for person in people),
            return_exceptions=True,
        )
        (refused,) = [e for e in done if isinstance(e, BaseException)]
        assert isinstance(refused, ScreeningStateError)
        assert refused.code == "SCREENING_REVIEWER_CAP"
        assert await _decision_rows(session_factory, record) == 1


def _batch(project: UUID) -> Step:
    async def step(s: AsyncSession) -> None:
        await decide_batch(s, project)

    return step


def _take_all_back(project: UUID) -> Step:
    async def step(s: AsyncSession) -> None:
        says = (await decisions_state(s, project)).take_back
        await take_back(s, project_id=project, person_id=MANAGER, expected=says)

    return step


async def test_two_managers_accept_at_once_and_one_choice_is_stored(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())
    project = None
    try:
        async with session_factory() as s:
            project, _, check = await finished_check(s, 20)
            shown = (await check_state(s, project_id=project, person_id=MANAGER)).acceptance
            assert shown is not None
            figures = shown.model_dump(include={"exclude", "include", "person", "affected"})
            expected = ScreeningAiExpected(dropped=0, **figures)

        async def step(s: AsyncSession) -> None:
            await accept(
                s, project_id=project, person_id=MANAGER, check_id=UUID(check), expected=expected
            )

        assert await _in_turn(session_factory, step, step) is None
        async with session_factory() as s:
            stored = await s.scalars(
                select(ScreeningPolicy.decides)
                .where(
                    ScreeningPolicy.project_id == project, ScreeningPolicy.phase == TITLE_ABSTRACT
                )
                .order_by(ScreeningPolicy.created_at)
            )
            assert list(stored).count("ai_only") == 1
    finally:
        async with session_factory() as s:
            await s.execute(text("DELETE FROM public.projects WHERE id = :p"), {"p": project})
            await s.commit()


@pytest.mark.parametrize("batch_first", [True, False])
async def test_an_answer_and_the_batch_at_the_same_moment(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, batch_first: bool
) -> None:
    """The second waits for the first, and the answer of the person is the outcome."""
    async with _ai_only(session_factory, monkeypatch) as (project, records, _):
        record = records[1]
        steps = [_batch(project), _answer(record, MANAGER, decision="maybe")]
        first, second = steps if batch_first else reversed(steps)
        assert await _in_turn(session_factory, first, second) is None
        async with session_factory() as s:
            made = {
                row.assignment_id for row in await ScreeningAiOnlyRepository(s).decisions(project)
            }
            assert made == set(records) - (set() if batch_first else {record})
            assert await ScreeningAiOnlyRepository(s).deciding(project) == []
            (state,) = (
                await assignment_states(
                    s,
                    project_id=project,
                    phase=TITLE_ABSTRACT,
                    policy=await load_policy(s, project),
                    assignment_ids=[record],
                )
            ).values()
        assert state.state.outcome is not None
        assert (state.state.outcome.kind, state.state.outcome.decision) == ("solo", "maybe")


async def test_two_batches_at_the_same_moment_decide_once(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _ai_only(session_factory, monkeypatch) as (project, records, _):
        assert await _in_turn(session_factory, _batch(project), _batch(project)) is None
        async with session_factory() as s:
            made = await ScreeningAiOnlyRepository(s).decisions(project)
        assert sorted(row.assignment_id for row in made) == sorted(records)


@pytest.mark.parametrize("batch_first", [True, False])
async def test_a_take_back_and_the_batch_at_the_same_moment_leave_no_decision(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, batch_first: bool
) -> None:
    async with _ai_only(session_factory, monkeypatch) as (project, records, _):
        steps = [_batch(project), _take_all_back(project)]
        first, second = steps if batch_first else reversed(steps)
        refused = await _in_turn(session_factory, first, second)
        if batch_first:  # what the person read is no more so, and they read it again
            assert isinstance(refused, ScreeningStateError)
            assert refused.code == "SCREENING_AI_CHECK_CHANGED"
            async with session_factory() as s:
                await _take_all_back(project)(s)
                await s.commit()
        async with session_factory() as s:
            assert (await decisions_state(s, project)).take_back.returned == 0
            assert not await decide_batch(s, project)
