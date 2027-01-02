"""PRISMA with externally selected reports: counted on their own line, never in other_removed."""

from __future__ import annotations

from datetime import date
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.prisma_service import prisma_counts
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
)

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _select(
    db: AsyncSession,
    project_id: UUID,
    ids: list[UUID],
    *,
    source: str = "Hand search",
    on: date | None = None,
) -> None:
    await selection.select_articles(
        db,
        project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=ids, source=source, selected_on=on),
    )


async def _three_external(db: AsyncSession, scope: ReviewScope) -> list[UUID]:
    extra = [
        await make_screening_article(db, scope.project_id, title=f"External {n}") for n in (1, 2)
    ]
    return [scope.unanswered, *extra]


async def test_three_external_reports_and_two_internal_inclusions(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    external = await _three_external(db_session, scope)
    await _select(db_session, scope.project_id, external[:2], on=date(2026, 3, 12))
    await _select(db_session, scope.project_id, external[2:], source="Registry")
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.reports_included == 2  # the two internal inclusions, untouched
    assert counts.externally_selected == counts.selected_outside == 3
    groups = {(g.source, g.selected_on): g.count for g in counts.selected_outside_groups}
    assert groups == {("Hand search", date(2026, 3, 12)): 2, ("Registry", None): 1}
    # the two extras are new live records (+2), the three selections leave the queue (-3)
    assert counts.not_yet_screened == before.not_yet_screened - 1
    assert counts.other_removed == before.other_removed == 0
    assert (
        counts.identified_total
        == counts.duplicates_removed
        + counts.other_removed
        + counts.externally_selected
        + counts.screened
        + counts.not_yet_screened
    )


async def test_not_yet_screened_loses_exactly_the_externally_selected(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    await _select(db_session, scope.project_id, [scope.unanswered])
    after = await prisma_counts(db_session, scope.project_id)
    assert after.externally_selected == 1
    assert after.not_yet_screened == before.not_yet_screened - 1
    assert after.other_removed == before.other_removed
    assert (after.screened, after.duplicates_removed, after.identified_total) == (
        before.screened,
        before.duplicates_removed,
        before.identified_total,
    )


async def test_an_enrolled_article_is_counted_where_it_was_screened(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    await _select(db_session, scope.project_id, [scope.inclusion_a])
    after = await prisma_counts(db_session, scope.project_id)
    assert after.externally_selected == 0
    assert after.other_removed == before.other_removed
    assert (after.selected_outside, after.selected_outside_groups) == (0, [])


async def test_a_selected_record_moves_to_screened_with_its_first_answer(
    db_session: AsyncSession,
) -> None:
    """Without an answer, a selected report stays in the external box."""
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    await _select(db_session, scope.project_id, [scope.unanswered])
    (assignment,) = await enroll_articles(
        db_session, scope.project_id, [scope.unanswered], by=MANAGER
    )

    waiting = await prisma_counts(db_session, scope.project_id)

    assert (waiting.externally_selected, waiting.screened, waiting.not_yet_screened) == (
        1,
        before.screened,
        before.not_yet_screened - 1,
    )
    assert [(g.source, g.count) for g in waiting.selected_outside_groups] == [("Hand search", 1)]
    assert waiting.invariant_violations == []

    await add_decision(db_session, assignment, MANAGER, "include")
    answered = await prisma_counts(db_session, scope.project_id)

    assert (answered.externally_selected, answered.screened, answered.not_yet_screened) == (
        0,
        before.screened + 1,
        before.not_yet_screened - 1,
    )
    assert answered.other_removed == waiting.other_removed == before.other_removed
    assert answered.invariant_violations == []


async def test_a_removed_duplicate_and_a_removed_selection_are_not_counted(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope.project_id, [scope.unanswered])
    await selection.remove(db_session, scope.project_id, [scope.unanswered], MANAGER)
    await _select(db_session, scope.project_id, [scope.removed_duplicate])  # skipped, not written
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.externally_selected == 0


async def test_a_project_without_selections_reports_zero(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    assert (counts.selected_outside, counts.selected_outside_groups) == (0, [])
