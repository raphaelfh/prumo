"""included_article_ids on real Postgres: the one included-set rule (spec 5.3)."""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT
from app.services.article_scope_service import ai_run_scope
from app.services.prisma_service import prisma_counts
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from app.services.screening_review_service import included_article_ids
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    remove_duplicate,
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
    assert resolution.awaiting_full_text == 2  # the pending report and the conflict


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


async def test_awaiting_full_text_counts_every_record_without_an_outcome_alike(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person", full_text="two_people")
    r1, r2 = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    articles = [await make_screening_article(db, project_id) for _ in range(3)]
    for assignment in await enroll_articles(db, project_id, articles, by=MANAGER):
        await add_decision(db, assignment, r1, "include")
    pending, held, conflict = await enroll_articles(
        db, project_id, articles, by=MANAGER, phase=FULL_TEXT
    )

    async def awaiting() -> int:
        return (await included_article_ids(db, project_id)).awaiting_full_text

    async def phases() -> dict:
        policy = await load_policy(db, project_id)
        states = await assignment_states(db, project_id=project_id, phase=FULL_TEXT, policy=policy)
        return {key: snap.state.phase for key, snap in states.items()}

    for reviewer in (r1, r2):
        await add_decision(db, held, reviewer, "include", created_at=func.clock_timestamp())
    await add_decision(db, conflict, r1, "include")
    await add_decision(db, conflict, r2, "exclude", reason="Not ML")
    now = await phases()
    assert (now[held], now[conflict]) == ("held", "conflict")
    assert await awaiting() == 3

    await add_ruling(db, conflict, MANAGER, "exclude", reason="Not ML")
    assert await awaiting() == 2
    monkeypatch.setattr("app.services.screening_assignment_states.HOLD", timedelta(0))
    assert await awaiting() == 1
    for reviewer in (r1, r2):
        await add_decision(db, pending, reviewer, "include")
    assert await awaiting() == 0


async def test_ai_run_scope_is_the_included_set_once_there_is_one(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    assert await ai_run_scope(db_session, scope.project_id) == ("included", scope.included)


async def test_ai_run_scope_leaves_the_excluded_out_while_none_is_included(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text="one_person")
    passed, excluded, pending, duplicate = [
        await make_screening_article(db_session, project_id) for _ in range(4)
    ]
    yes, no, _ = await enroll_articles(
        db_session, project_id, [passed, excluded, pending], by=MANAGER
    )
    await add_decision(db_session, yes, MANAGER, "include")
    await add_decision(db_session, no, MANAGER, "exclude", reason="Not ML")
    await remove_duplicate(db_session, project_id, duplicate, passed)

    assert await ai_run_scope(db_session, project_id) == ("not_excluded", {passed, pending})


async def test_ai_run_scope_without_screening_is_every_live_article(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    kept, duplicate = [await make_screening_article(db_session, project_id) for _ in range(2)]
    await remove_duplicate(db_session, project_id, duplicate, kept)

    assert await ai_run_scope(db_session, project_id) == ("all", {kept})
