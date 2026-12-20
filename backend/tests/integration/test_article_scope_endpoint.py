"""GET /projects/{id}/articles/scope over HTTP on real Postgres (spec 5.3)."""

from __future__ import annotations

from uuid import UUID, uuid4

from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


async def _get(db: AsyncSession, user: UUID, project_id: UUID, scope: str = "included") -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(
                f"/api/v1/projects/{project_id}/articles/scope", params={"scope": scope}
            )
    finally:
        app.dependency_overrides.clear()


async def test_viewer_reads_the_scope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    response = await _get(db_session, scope.viewer, scope.project_id)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert response.json()["ok"] is True
    assert data["scope"] == "included"
    assert set(data["ids"]) == {str(i) for i in scope.included}
    assert data["count"] == 2
    assert data["screening"] == "configured"
    assert data["awaiting_full_text"] == 1


async def test_response_carries_outcomes_only(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    data = (await _get(db_session, scope.reviewer_1, scope.project_id)).json()["data"]
    assert set(data) == {
        "scope",
        "ids",
        "count",
        "screening",
        "awaiting_full_text",
        "external_selected",
    }
    assert str(scope.unresolved) not in data["ids"]  # the conflict is just "not included"


async def test_all_scope_returns_every_non_removed_article(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    data = (await _get(db_session, MANAGER, scope.project_id, "all")).json()["data"]
    assert set(data["ids"]) == {str(i) for i in scope.non_removed}
    assert data["count"] == 7
    assert str(scope.removed_duplicate) not in data["ids"]


async def test_external_scope_with_no_selection_is_empty(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    response = await _get(db_session, MANAGER, scope.project_id, "external")
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["scope"] == "external"
    assert (data["ids"], data["count"], data["external_selected"]) == ([], 0, 0)


async def test_unconfigured_screening_returns_empty_ids(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id, title="Alone")
    included = (await _get(db_session, MANAGER, project_id)).json()["data"]
    assert (included["ids"], included["count"], included["screening"]) == ([], 0, "unconfigured")
    everything = (await _get(db_session, MANAGER, project_id, "all")).json()["data"]
    assert everything["ids"] == [str(article)] and everything["screening"] == "unconfigured"


async def test_non_member_is_refused(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    for scope_name in ("included", "all", "external"):
        response = await _get(db_session, SEED.outsider_profile, scope.project_id, scope_name)
        assert response.status_code == 403, scope_name


async def test_unknown_project_is_refused(db_session: AsyncSession) -> None:
    response = await _get(db_session, MANAGER, uuid4())
    assert response.status_code == 403  # no existence oracle: same answer as a foreign project
