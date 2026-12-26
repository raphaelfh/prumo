"""Who is asked about what, once every article has an assignment: "has begun" and the external
selection decide it, never a missing assignment."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.article_file_match import FileMatchItem
from app.schemas.external_selection import ExternalSelectionWrite
from app.schemas.llm_target import LlmTarget
from app.schemas.project_overview import OverviewPhase
from app.schemas.screening import ScreeningDecisionCreate
from app.schemas.screening_ai import RunKey
from app.services import external_selection_service as selection
from app.services.article_file_match_service import ArticleFileMatchService
from app.services.article_scope_service import resolve_scope
from app.services.prisma_service import prisma_counts
from app.services.project_overview_service import build_overview
from app.services.protocol_page_service import read_protocol
from app.services.screening_ai_run_service import ScreeningAiRunService
from app.services.screening_errors import ScreeningStateError
from app.services.screening_review_service import AssignmentNotFoundError, ScreeningReviewService
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    queue_order,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import _wait

MANAGER = SEED.primary_profile
KEY = RunKey(provider="openai", model="gpt-4o-mini", prompt_version="v1", protocol_revision=1)


async def _select(db: AsyncSession, project_id: UUID, *articles: UUID) -> None:
    body = ExternalSelectionWrite(article_ids=list(articles), source="Hand search")
    await selection.select_articles(db, project_id, MANAGER, body)


async def _screened(
    db: AsyncSession, count: int, *, title_abstract: str = "one_person"
) -> tuple[UUID, dict[UUID, UUID]]:
    """A project that screens: (project, article id -> its title/abstract assignment)."""
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract=title_abstract)
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(count)]
    ids = await enroll_articles(db, project_id, articles, by=MANAGER)
    return project_id, dict(zip(articles, ids, strict=True))


async def _rows(db: AsyncSession, project_id: UUID, viewer: UUID) -> dict[UUID, Any]:
    read = await ScreeningReviewService(db).records(project_id, viewer, "title_abstract")
    return {row.article_id: row for row in read.rows}


async def _card(db: AsyncSession, project_id: UUID, user: UUID) -> OverviewPhase:
    card = (await build_overview(db, project_id=project_id, user_id=user)).screening.title_abstract
    assert card is not None
    return card


async def _to_screen(db: AsyncSession, project_id: UUID, user: UUID) -> int:
    personal = (await _card(db, project_id, user)).personal
    assert personal is not None
    return personal.to_screen


async def test_a_project_that_never_screened_reads_the_same_with_and_without_assignments(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    template = await clone_charms(db, project_id, MANAGER)
    extracted = [await make_screening_article(db, project_id, title=f"E{n}") for n in range(3)]
    for article in extracted:
        await make_run(
            db,
            project_id=project_id,
            article_id=article,
            template_id=template.project_template_id,
            profile_id=MANAGER,
        )
    selected = await make_screening_article(db, project_id, title="Selected")
    removed = await make_screening_article(db, project_id, title="Removed")
    await _select(db, project_id, selected)
    await remove_duplicate(db, project_id, removed, extracted[0])

    async def reads() -> dict[str, Any]:
        overview = await build_overview(db, project_id=project_id, user_id=MANAGER)
        return {
            **{
                scope: (await resolve_scope(db, project_id, scope)).model_dump()
                for scope in ("included", "all", "external")
            },
            "prisma": (await prisma_counts(db, project_id)).model_dump(),
            "overview": overview.model_dump(exclude={"screening": {"not_enrolled"}}),
            "protocol": (await read_protocol(db, project_id, can_edit=True)).model_dump(),
        }

    before = await reads()
    await enroll_articles(db, project_id, [*extracted, selected, removed], by=MANAGER)

    assert await reads() == before
    prisma = before["prisma"]
    assert (prisma["not_yet_screened"], prisma["other_removed"]) == (0, 3)


async def test_selected_elsewhere_is_out_of_the_queue_by_its_selection(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 3)
    chosen, *others = assignments
    await _select(db, project_id, chosen)
    ai = ScreeningAiRepository(db)

    rows = await _rows(db, project_id, MANAGER)
    assert {a for a, row in rows.items() if row.selected_elsewhere} == {chosen}
    assert rows[chosen].status == "to_screen"
    assert await _to_screen(db, project_id, MANAGER) == 2
    left = queue_order([assignments[a] for a in others])
    assert await ai.eligible_assignment_ids(project_id, KEY) == left
    assert [entry.assignment_id for entry in await ai.queue(project_id)] == left
    before = await prisma_counts(db, project_id)
    assert (before.externally_selected, before.screened, before.not_yet_screened) == (1, 0, 2)

    await ScreeningReviewService(db).decide(
        assignments[chosen], MANAGER, ScreeningDecisionCreate(decision="include")
    )

    after = await prisma_counts(db, project_id)
    assert (after.externally_selected, after.screened, after.not_yet_screened) == (0, 1, 2)
    assert not (await _rows(db, project_id, MANAGER))[chosen].selected_elsewhere


async def test_a_removed_selection_puts_the_record_back_in_the_queue(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 1)
    await _select(db, project_id, *assignments)
    assert await _to_screen(db, project_id, MANAGER) == 0

    await selection.remove(db, project_id, list(assignments), MANAGER)

    assert await _to_screen(db, project_id, MANAGER) == 1


async def test_a_colleagues_answer_does_not_change_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 2, title_abstract="two_people")
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    chosen, other = assignments
    await _select(db, project_id, chosen)

    async def seen() -> tuple[Any, ...]:
        rows = await _rows(db, project_id, me)
        card = await _card(db, project_id, me)
        return {a: (r.selected_elsewhere, r.status) for a, r in rows.items()}, card

    before = await seen()
    assert before[0] == {chosen: (True, "to_screen"), other: (False, "to_screen")}
    await add_decision(db, assignments[chosen], colleague, "include")
    assert await seen() == before

    # Mine completes the pair: the outcome shows to everyone, so the flag may go.
    await add_decision(db, assignments[chosen], me, "include")
    rows, card = await seen()
    assert rows[chosen] == (False, "included")
    assert (card.team.enrolled, card.team.decided) == (2, 1)


async def test_progress_reaches_its_total_with_records_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 5)
    queue, chosen = list(assignments)[:3], list(assignments)[3:]
    await _select(db, project_id, *chosen)
    for article in queue:
        await add_decision(db, assignments[article], MANAGER, "exclude")

    team = (await _card(db, project_id, MANAGER)).team
    rows = (await _rows(db, project_id, MANAGER)).values()

    assert (team.decided, team.enrolled) == (3, 3)
    assert sum(not row.selected_elsewhere for row in rows) == 3
    assert sum(row.outcome is not None for row in rows) == 3
    assert (await prisma_counts(db, project_id)).not_yet_screened == 0


async def test_a_copy_whose_kept_record_is_selected_elsewhere_stays_in_the_queue(
    db_session: AsyncSession,
) -> None:
    """Else nobody would be asked about either."""
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    title = "Machine learning for sepsis prediction in adults"
    kept, copy = [
        await make_screening_article(
            db, project_id, title=title, created_at=datetime(2026, 1, day, tzinfo=UTC)
        )
        for day in (1, 2)
    ]
    await enroll_articles(db, project_id, [kept, copy], by=MANAGER)
    await _wait(db, project_id, (copy, kept))
    held = {a for a, r in (await _rows(db, project_id, MANAGER)).items() if r.held_as_duplicate}
    assert held == {copy}
    assert await _to_screen(db, project_id, MANAGER) == 1

    await _select(db, project_id, kept)

    rows = await _rows(db, project_id, MANAGER)
    assert not rows[copy].held_as_duplicate and rows[kept].selected_elsewhere
    assert await _to_screen(db, project_id, MANAGER) == 1


async def test_a_report_at_full_text_never_reads_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    scope = await build_review_scope(db)
    await _select(db, scope.project_id, scope.unresolved)

    read = await ScreeningReviewService(db).records(scope.project_id, MANAGER, "full_text")

    assert scope.unresolved in {row.article_id for row in read.rows}
    assert not any(row.selected_elsewhere for row in read.rows)


async def test_full_text_off_matches_no_pdf_and_opens_no_full_text_record(
    db_session: AsyncSession,
) -> None:
    db = db_session
    scope = await build_review_scope(db)
    await db.execute(update(Article).where(Article.id == scope.inclusion_a).values(doi="10.1/a"))
    file = FileMatchItem(filename="a.pdf", doi="10.1/a")
    report = scope.ft_assignments[scope.inclusion_a]
    [matched] = (await ArticleFileMatchService(db).match(scope.project_id, [file])).results
    assert matched.status == "matched"
    assert (await ScreeningReviewService(db).get_assignment(report, MANAGER)).id == report

    await turn_full_text_off(db, scope.project_id)

    [unmatched] = (await ArticleFileMatchService(db).match(scope.project_id, [file])).results
    assert unmatched.status == "unmatched"
    with pytest.raises(AssignmentNotFoundError):
        await ScreeningReviewService(db).get_assignment(report, MANAGER)


async def test_queue_order_ignores_enrolled_at(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    ids: list[UUID] = []
    for day in range(8):
        article = await make_screening_article(db, project_id)
        at = datetime(2026, 1, 1, tzinfo=UTC) + timedelta(days=day)
        ids += await enroll_articles(db, project_id, [article], by=MANAGER, enrolled_at=at)

    rows = (await _rows(db, project_id, MANAGER)).values()

    assert [row.assignment_id for row in rows] == queue_order(ids)


async def test_ai_run_needs_a_choice(db_session: AsyncSession) -> None:
    """Every article has an assignment, so without a choice the run would read a project that
    does not screen."""
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id)
    await enroll_articles(db_session, project_id, [article], by=MANAGER)

    with pytest.raises(ScreeningStateError) as refused:
        await ScreeningAiRunService(db_session).start(
            project_id, MANAGER, LlmTarget(provider="openai", model="gpt-4o-mini")
        )

    assert refused.value.code == "SCREENING_NOT_CONFIGURED"
