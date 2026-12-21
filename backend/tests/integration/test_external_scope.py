"""scope=external end to end: the resolver, the HTTP read, export and AI batches."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.article_scope_service import resolve_scope
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _select(db: AsyncSession, scope: ReviewScope, *ids: UUID) -> None:
    await selection.select_articles(
        db,
        scope.project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=list(ids), source="Registry"),
    )


async def test_external_resolves_to_the_selection_minus_overlaps(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled, scope.full_text_exclusion)
    read = await resolve_scope(db_session, scope.project_id, "external")
    assert read.scope == "external"
    assert read.ids == [scope.never_enrolled]
    assert read.count == 1
    assert read.external_selected == 2  # the overlap still counts toward the option


async def test_an_empty_selection_resolves_to_nothing_not_an_error(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    read = await resolve_scope(db_session, scope.project_id, "external")
    assert (read.ids, read.count, read.external_selected) == ([], 0, 0)


async def test_every_scope_reports_the_selection_count(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    for name in ("included", "all", "external"):
        read = await resolve_scope(db_session, scope.project_id, name)
        assert read.external_selected == 1, name


async def test_external_does_not_change_the_included_scope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    before = await resolve_scope(db_session, scope.project_id, "included")
    await _select(db_session, scope, scope.never_enrolled, scope.inclusion_a)
    after = await resolve_scope(db_session, scope.project_id, "included")
    assert after.ids == before.ids
    assert set(after.ids) == {scope.inclusion_a, scope.inclusion_b}


async def test_the_http_read_returns_external_with_the_new_field(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    async with client_as(str(MANAGER), db_session) as client:
        response = await client.get(
            f"/api/v1/projects/{scope.project_id}/articles/scope", params={"scope": "external"}
        )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["ids"] == [str(scope.never_enrolled)]
    assert data["external_selected"] == 1
