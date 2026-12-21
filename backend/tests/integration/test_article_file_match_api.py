"""POST /api/v1/projects/{id}/articles/match-files: gate order, envelope, isolation, caps.

Non-member and missing project answer one 404; a viewer gets 403; the response never
names a report outside the project and never carries screening state.
"""

from __future__ import annotations

from uuid import UUID, uuid4

from httpx import Response
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article
from app.models.screening import FULL_TEXT
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import MANAGER, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project

_URL = "/api/v1/projects/{pid}/articles/match-files"


async def _post(
    db: AsyncSession, user: UUID, project_id: UUID, body: dict[str, object]
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(_URL.format(pid=project_id), json=body)
    finally:
        app.dependency_overrides.clear()


def _files(*items: dict[str, str]) -> dict[str, object]:
    return {"files": list(items)}


async def _tag(db: AsyncSession, article_id: UUID, **fields: str) -> None:
    await db.execute(update(Article).where(Article.id == article_id).values(**fields))
    await db.flush()


async def test_gate_order(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    body = _files({"filename": "a.pdf"})

    consensus = await add_member(db_session, scope.project_id, "consensus")
    viewer = await _post(db_session, scope.viewer, scope.project_id, body)
    allowed = await _post(db_session, consensus, scope.project_id, body)
    outsider = await _post(db_session, SEED.outsider_profile, scope.project_id, body)
    missing = await _post(db_session, MANAGER, uuid4(), body)

    assert allowed.status_code == 200, allowed.text
    assert viewer.status_code == 403, viewer.text
    assert outsider.status_code == 404, outsider.text
    assert missing.status_code == 404, missing.text
    assert missing.json()["error"] == outsider.json()["error"]


async def test_manager_and_reviewer_match_with_a_typed_envelope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _tag(db_session, scope.inclusion_a, doi="10.1/a")

    for user in (MANAGER, scope.reviewer_1):
        response = await _post(
            db_session, user, scope.project_id, _files({"filename": "a.pdf", "doi": "10.1/A"})
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["ok"] is True
        assert body["data"] == {
            "results": [
                {
                    "index": 0,
                    "filename": "a.pdf",
                    "status": "matched",
                    "candidates": [
                        {
                            "article_id": str(scope.inclusion_a),
                            "title": "Inclusion A",
                            "has_main": False,
                        }
                    ],
                }
            ]
        }


async def test_a_conflict_report_is_matched_without_its_state(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _tag(db_session, scope.unresolved, pmid="9090")

    response = await _post(
        db_session,
        scope.reviewer_2,
        scope.project_id,
        _files({"filename": "c.pdf", "pmid": "9090"}),
    )

    [result] = response.json()["data"]["results"]
    assert result["status"] == "matched"
    assert set(result["candidates"][0]) == {"article_id", "title", "has_main"}


async def test_another_projects_report_is_never_returned(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    foreign = await make_screening_article(db_session, other, title="Foreign", doi="10.8/foreign")
    await enroll_articles(db_session, other, [foreign], by=MANAGER, phase=FULL_TEXT)

    mine = await _post(
        db_session, MANAGER, scope.project_id, _files({"filename": "f.pdf", "doi": "10.8/foreign"})
    )
    theirs = await _post(
        db_session, scope.reviewer_1, other, _files({"filename": "f.pdf", "doi": "10.8/foreign"})
    )

    assert mine.json()["data"]["results"][0]["status"] == "unmatched"
    assert theirs.status_code == 404  # reviewer_1 is not a member of the other project


async def test_shape_errors_and_caps_are_422(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)

    async def post(body: dict[str, object]) -> int:
        return (await _post(db_session, MANAGER, scope.project_id, body)).status_code

    assert await post({"files": []}) == 422
    assert await post(_files(*[{"filename": f"f{n}.pdf"} for n in range(201)])) == 422
    assert await post(_files(*[{"filename": f"f{n}.pdf"} for n in range(200)])) == 200
    assert await post(_files({"filename": "a.pdf", "project_id": str(SEED.primary_project)})) == 422
    assert await post({"files": [{"filename": ""}]}) == 422
    assert await post({"files": [{"filename": "a.pdf", "pmid": "1" * 51}]}) == 422
