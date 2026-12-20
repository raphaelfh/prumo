"""external_selection_service on real Postgres: guard, write, preview, overlap, scope ids."""

from __future__ import annotations

from datetime import date
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.external_selection import ExternalSelection
from app.schemas.external_selection import ExternalSelectionWrite, ExternalSkipped
from app.services import external_selection_service as svc
from app.services.article_read_service import ArticleNotFoundError
from app.services.screening_review_service import excluded_article_ids
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import (
    ReviewScope,
    build_review_scope,
    turn_full_text_off,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


def _write(ids: list[UUID], **fields: object) -> ExternalSelectionWrite:
    return ExternalSelectionWrite(article_ids=ids, **{"source": "Hand search", **fields})


async def _rows(db: AsyncSession, project_id: UUID) -> int:
    stmt = (
        select(func.count())
        .select_from(ExternalSelection)
        .where(ExternalSelection.project_id == project_id)
    )
    return int((await db.execute(stmt)).scalar_one())


async def _ta_excluded(db: AsyncSession, scope: ReviewScope) -> UUID:
    """A report excluded at title/abstract (the single title/abstract reviewer says exclude)."""
    article = await make_screening_article(db, scope.project_id, title="TA excluded")
    [assignment] = await enroll_articles(db, scope.project_id, [article], by=MANAGER)
    await add_decision(db, assignment, scope.reviewer_1, "exclude", reason="Wrong population")
    return article


# ----------------------------- the rule: internally excluded -----------------------------


async def test_excluded_names_only_exclude_outcomes(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    ta_excluded = await _ta_excluded(db_session, scope)
    excluded = await excluded_article_ids(db_session, scope.project_id)
    # pending/conflict (unresolved), not_retrieved and includes are never excluded
    assert excluded == frozenset({scope.full_text_exclusion, ta_excluded})


async def test_full_text_outcomes_are_ignored_while_full_text_is_off(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    ta_excluded = await _ta_excluded(db_session, scope)
    await turn_full_text_off(db_session, scope.project_id)
    assert await excluded_article_ids(db_session, scope.project_id) == frozenset({ta_excluded})


async def test_an_unconfigured_project_excludes_nothing(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id)
    assert await excluded_article_ids(db_session, project_id) == frozenset()


# ----------------------------- write -----------------------------


async def test_select_writes_the_provenance(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    result = await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled], selected_on=date(2026, 3, 12), note="From list X"),
    )
    assert (result.selected, result.already_selected, result.overlapping, result.skipped) == (
        1,
        0,
        0,
        [],
    )
    [row] = await svc.owned_selections(
        db_session, project_id=scope.project_id, article_ids=[scope.never_enrolled]
    )
    assert (row.source, row.selected_on, row.note, row.created_by) == (
        "Hand search",
        date(2026, 3, 12),
        "From list X",
        MANAGER,
    )
    assert row.removed_at is None and row.removed_by is None


async def test_a_second_put_leaves_an_active_selection_untouched(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    again = await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.never_enrolled], source="Other")
    )
    assert (again.selected, again.already_selected) == (0, 1)
    [row] = await svc.owned_selections(
        db_session, project_id=scope.project_id, article_ids=[scope.never_enrolled]
    )
    assert row.source == "Hand search"


async def test_a_removed_duplicate_is_skipped_and_the_rest_proceeds(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    result = await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.removed_duplicate, scope.never_enrolled]),
    )
    assert result.selected == 1
    assert result.skipped == [
        ExternalSkipped(article_id=scope.removed_duplicate, reason="removed_duplicate")
    ]
    assert await svc.active_ids(db_session, scope.project_id) == [scope.never_enrolled]


async def test_a_foreign_article_refuses_the_whole_request_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    with pytest.raises(ArticleNotFoundError):
        await svc.select_articles(
            db_session, scope.project_id, MANAGER, _write([scope.never_enrolled, foreign])
        )
    assert await _rows(db_session, scope.project_id) == 0


async def test_remove_records_who_and_when_and_ends_ownership(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await svc.remove(db_session, scope.project_id, [scope.never_enrolled], MANAGER)
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.owned_selections(
            db_session, project_id=scope.project_id, article_ids=[scope.never_enrolled]
        )
    row = (
        await db_session.execute(
            select(ExternalSelection).where(ExternalSelection.project_id == scope.project_id)
        )
    ).scalar_one()
    assert row.removed_by == MANAGER and row.removed_at is not None


async def test_selecting_again_after_a_removal_reuses_the_row(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await svc.remove(db_session, scope.project_id, [scope.never_enrolled], MANAGER)
    again = await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.never_enrolled], source="Registry")
    )
    assert again.selected == 1
    [row] = await svc.owned_selections(
        db_session, project_id=scope.project_id, article_ids=[scope.never_enrolled]
    )
    assert (row.source, row.removed_at, row.removed_by) == ("Registry", None, None)
    assert await _rows(db_session, scope.project_id) == 1


async def test_the_guard_does_not_cross_projects(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    theirs = await make_screening_article(db_session, other, title="Theirs")
    await svc.select_articles(db_session, other, MANAGER, _write([theirs]))
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.owned_selections(db_session, project_id=scope.project_id, article_ids=[theirs])
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.remove(db_session, scope.project_id, [theirs], MANAGER)
    assert await svc.active_ids(db_session, other) == [theirs]


async def test_remove_many_is_one_update_and_all_or_nothing(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    ids = [scope.never_enrolled, scope.inclusion_a]
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write(ids))
    assert await svc.remove(db_session, scope.project_id, [*ids, ids[0]], MANAGER) == 2
    assert await svc.active_ids(db_session, scope.project_id) == []
    # a repeat finds nothing active: the same error as a missing or foreign id
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.remove(db_session, scope.project_id, ids, MANAGER)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write(ids))
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.remove(db_session, scope.project_id, [ids[0], uuid4()], MANAGER)
    assert sorted(await svc.active_ids(db_session, scope.project_id)) == sorted(ids)


# ----------------------------- preview, scope ids, read -----------------------------


async def test_preview_classifies_each_report_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    ids = [
        scope.never_enrolled,
        scope.full_text_exclusion,
        scope.removed_duplicate,
        scope.inclusion_a,
    ]
    preview = await svc.preview(db_session, scope.project_id, ids)
    by_id = {item.article_id: item for item in preview.items}
    assert by_id[scope.never_enrolled].status == "already_selected"
    assert by_id[scope.full_text_exclusion].status == "overlap"
    assert by_id[scope.removed_duplicate].status == "removed_duplicate"
    assert by_id[scope.inclusion_a].status == "will_enter"
    assert by_id[scope.inclusion_a].title == "Inclusion A"
    assert (
        preview.entering,
        preview.overlapping,
        preview.already_selected,
        preview.refused,
    ) == (2, 1, 1, 1)
    assert await _rows(db_session, scope.project_id) == 1


async def test_the_external_scope_is_selected_minus_overlaps(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled, scope.inclusion_a, scope.full_text_exclusion]),
    )
    assert set(await svc.external_scope_ids(db_session, scope.project_id)) == {
        scope.never_enrolled,
        scope.inclusion_a,
    }
    assert await svc.active_count(db_session, scope.project_id) == 3  # the overlap still counts


async def test_removing_the_selection_resolves_the_overlap(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.full_text_exclusion])
    )
    assert await svc.external_scope_ids(db_session, scope.project_id) == []
    await svc.remove(db_session, scope.project_id, [scope.full_text_exclusion], MANAGER)
    assert await svc.active_count(db_session, scope.project_id) == 0


async def test_an_article_removed_as_a_duplicate_leaves_the_scope_and_the_count(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await remove_duplicate(db_session, scope.project_id, scope.never_enrolled, scope.inclusion_a)
    assert await svc.active_ids(db_session, scope.project_id) == []
    assert await svc.active_count(db_session, scope.project_id) == 0


async def test_the_read_flags_overlaps_only_when_asked(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled, scope.full_text_exclusion], selected_on=date(2026, 1, 5)),
    )
    manager_view = await svc.read(db_session, scope.project_id, include_overlap=True)
    flags = {item.article_id: item.overlap for item in manager_view.items}
    assert flags == {scope.never_enrolled: False, scope.full_text_exclusion: True}
    assert (manager_view.count, manager_view.overlap_count) == (2, 1)
    assert {item.title for item in manager_view.items} == {"Never enrolled", "Full-text exclusion"}
    member_view = await svc.read(db_session, scope.project_id, include_overlap=False)
    assert all(item.overlap is None for item in member_view.items)
    assert (member_view.count, member_view.overlap_count) == (2, None)
    assert {item.selected_on for item in member_view.items} == {date(2026, 1, 5)}
