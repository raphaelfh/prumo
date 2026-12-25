"""included_article_ids on real Postgres: the one included-set rule (spec 5.3)."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.prisma_service import prisma_counts
from app.services.screening_review_service import included_article_ids
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


async def test_full_text_on_resolves_the_two_final_inclusions(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    resolution = await included_article_ids(db_session, scope.project_id)
    assert resolution.screening == "configured"
    assert len(resolution.ids) == 2
    assert set(resolution.ids) == scope.included
    assert list(resolution.ids) == sorted(resolution.ids)
    assert resolution.awaiting_full_text == 1  # only the report never sent to full text


async def test_full_text_off_resolves_title_abstract_includes(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    resolution = await included_article_ids(db_session, scope.project_id)
    # Ruling 7: the title/abstract rule applies; removed duplicate and never-enrolled stay out.
    assert set(resolution.ids) == scope.title_abstract_includes
    assert len(resolution.ids) == 6
    assert resolution.awaiting_full_text == 0


async def test_ruling_reopens_a_final_inclusion(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await add_ruling(
        db_session, scope.ft_assignments[scope.inclusion_b], MANAGER, "exclude", reason="Not ML"
    )
    resolution = await included_article_ids(db_session, scope.project_id)
    assert set(resolution.ids) == {scope.inclusion_a}


async def test_solo_redecision_leaves_the_set_with_full_text_off(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    await add_decision(
        db_session,
        scope.ta_assignments[scope.inclusion_a],
        scope.reviewer_1,
        "exclude",
        reason="Not ML",
    )
    resolution = await included_article_ids(db_session, scope.project_id)
    assert scope.inclusion_a not in resolution.ids
    assert len(resolution.ids) == 5


async def test_maybe_and_pending_are_never_included(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    maybe = await make_screening_article(db_session, scope.project_id, title="Maybe")
    pending = await make_screening_article(db_session, scope.project_id, title="Pending")
    maybe_assignment, _ = await enroll_articles(
        db_session, scope.project_id, [maybe, pending], by=MANAGER
    )
    await add_decision(db_session, maybe_assignment, scope.reviewer_1, "maybe")
    resolution = await included_article_ids(db_session, scope.project_id)
    assert set(resolution.ids) == scope.title_abstract_includes


async def test_moved_article_leaves_the_set(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await move_article(db_session, scope.inclusion_b, SEED.secondary_project)
    resolution = await included_article_ids(db_session, scope.project_id)
    assert set(resolution.ids) == {scope.inclusion_a}


async def test_unconfigured_screening_resolves_empty(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, title="Alone")
    resolution = await included_article_ids(db_session, project_id)
    assert (resolution.screening, resolution.ids, resolution.awaiting_full_text) == (
        "unconfigured",
        (),
        0,
    )
    await set_policy(
        db_session, project_id, title_abstract="one_person"
    )  # configured, nothing enrolled
    configured = await included_article_ids(db_session, project_id)
    assert (configured.screening, configured.ids) == ("configured", ())


async def test_prisma_reports_included_matches_the_resolver(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    resolution = await included_article_ids(db_session, scope.project_id)
    assert counts.reports_included == len(resolution.ids) == 2
