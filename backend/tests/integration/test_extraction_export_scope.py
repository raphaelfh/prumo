"""Export ``scope``: the server resolves the ids, intersects the client's, and resolves again at build."""

from __future__ import annotations

from typing import Any
from unittest.mock import patch
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError, NotFoundError
from app.main import app
from app.schemas.external_selection import ExternalSelectionWrite
from app.schemas.extraction_export import ExtractionExportRequest
from app.services import external_selection_service as selection
from app.services.exports.extraction import run as run_module
from app.services.exports.extraction.run import (
    ExportRequest,
    authorize_export,
    resolve_request_ids,
)
from app.services.exports.extraction.workbook import ExportShape
from app.services.extraction_export_service import ExportMode
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import make_screening_article, remove_duplicate

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    clone = await clone_charms(db, scope.project_id, MANAGER)
    return scope, clone.project_template_id


def _req(
    scope: ReviewScope,
    template_id: UUID,
    *,
    ids: tuple[UUID, ...] = (),
    scope_name: str | None = "included",
    **kw: Any,
) -> ExportRequest:
    base: dict[str, Any] = {
        "project_id": scope.project_id,
        "template_id": template_id,
        "mode": ExportMode.CONSENSUS,
        "article_ids": ids,
        "reviewer_id": None,
        "include_ai_metadata": False,
        "anonymize_reviewer_names": False,
        "shape": ExportShape.COMPLETE,
        "scope": scope_name,
    }
    return ExportRequest(**{**base, **kw})


async def test_scope_alone_resolves_the_included_ids(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    scoped = await authorize_export(db_session, _req(scope, tpl), user_id=str(MANAGER))
    assert set(scoped.ids) == scope.included
    assert scoped.omitted == ()


async def test_client_ids_are_intersected_and_the_rest_reported(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, ids=(scope.inclusion_a, scope.never_enrolled))
    scoped = await authorize_export(db_session, req, user_id=str(MANAGER))
    assert scoped.ids == (scope.inclusion_a,)
    assert scoped.omitted == ((scope.never_enrolled, "outside_scope"),)


async def test_without_scope_the_client_ids_are_used_as_given(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, ids=(scope.never_enrolled,), scope_name=None)
    scoped = await authorize_export(db_session, req, user_id=str(MANAGER))
    assert scoped.ids == (scope.never_enrolled,)


async def test_all_scope_excludes_the_removed_duplicate(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    scoped = await resolve_request_ids(db_session, _req(scope, tpl, scope_name="all"))
    assert set(scoped.ids) == scope.non_removed


async def _select(db: AsyncSession, scope: ReviewScope, *ids: UUID) -> None:
    await selection.select_articles(
        db,
        scope.project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=list(ids), source="Registry"),
    )


async def test_external_scope_exports_only_the_selection(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    scoped = await authorize_export(
        db_session, _req(scope, tpl, scope_name="external"), user_id=str(MANAGER)
    )
    assert scoped.ids == (scope.never_enrolled,)
    assert scoped.omitted == ()


async def test_a_foreign_article_is_404_even_with_a_scope(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    foreign = await make_screening_article(
        db_session, SEED.secondary_project, title="FOREIGN-SENTINEL"
    )
    with pytest.raises(NotFoundError) as exc:
        await authorize_export(db_session, _req(scope, tpl, ids=(foreign,)), user_id=str(MANAGER))
    assert "FOREIGN-SENTINEL" not in exc.value.message


async def test_a_non_member_is_refused_before_any_resolution(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    with pytest.raises(AuthorizationError):
        await authorize_export(db_session, _req(scope, tpl), user_id=str(SEED.outsider_profile))


async def test_a_reopened_inclusion_leaves_the_export_scope(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl)
    before = await resolve_request_ids(db_session, req)
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    after = await resolve_request_ids(db_session, req)
    assert set(before.ids) == scope.included and after.ids == (scope.inclusion_a,)


async def test_build_export_resolves_the_scope_again(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, shape=ExportShape.DICTIONARY)
    with patch.object(
        run_module, "resolve_request_ids", wraps=run_module.resolve_request_ids
    ) as spy:
        await run_module.build_export(db_session, req, user_id=str(MANAGER))
    spy.assert_awaited_once()


async def _post(db: AsyncSession, user: UUID, project_id: UUID, body: dict[str, Any]) -> Any:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(f"/api/v1/projects/{project_id}/extraction-export", json=body)
    finally:
        app.dependency_overrides.clear()


async def test_http_dictionary_export_with_a_scope_and_no_ids_is_200(
    db_session: AsyncSession,
) -> None:
    scope, tpl = await _world(db_session)
    body = {"template_id": str(tpl), "scope": "included", "shape": "dictionary"}
    response = await _post(db_session, MANAGER, scope.project_id, body)
    assert response.status_code == 200, response.text


async def test_http_external_scope_exports_the_selection(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    body = {"template_id": str(tpl), "scope": "external", "shape": "dictionary"}
    response = await _post(db_session, MANAGER, scope.project_id, body)
    assert response.status_code == 200, response.text
    preview = await _post_preview(db_session, scope.project_id, tpl)
    assert preview["resolved_count"] == 1


async def _post_preview(db: AsyncSession, project_id: UUID, tpl: UUID) -> dict[str, Any]:
    try:
        async with client_as(str(MANAGER), db) as client:
            response = await client.post(
                f"/api/v1/projects/{project_id}/extraction-export/preview",
                json={"template_id": str(tpl), "scope": "external"},
            )
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def test_article_scope_is_gone_from_the_contract() -> None:
    assert "article_scope" not in ExtractionExportRequest.model_fields
    assert "scope" in ExtractionExportRequest.model_fields
    assert "article_scope" not in str(
        app.openapi()["components"]["schemas"]["ExtractionExportRequest"]
    )
    assert "ExtractionArticleScope" not in str(app.openapi())
