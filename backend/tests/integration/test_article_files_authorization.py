"""Role gate of the article-file write routes: upload registration and reparse.

A reviewer-capable role may attach and re-parse; a read-only viewer may not, and a
non-member may not either. Nothing is written or enqueued by a refused call.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article, ArticleFile
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.screening_fixtures import add_member

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

_ENQUEUE = "app.services.article_file_service.ArticleFileIngestService.enqueue_parse_at_ingest"


@pytest_asyncio.fixture
async def client_as_viewer(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    try:
        async with engine_setup.client_as(str(viewer), db_session) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def article_id(db_session: AsyncSession) -> UUID:
    article = Article(project_id=SEED.primary_project, title="role gate")
    db_session.add(article)
    await db_session.flush()
    return article.id


@pytest_asyncio.fixture
async def file_id(db_session: AsyncSession, article_id: UUID) -> UUID:
    row = ArticleFile(
        project_id=SEED.primary_project,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{SEED.primary_project}/{article_id}/old.pdf",
        extraction_status="parse_failed",
        extraction_error="boom",
    )
    db_session.add(row)
    await db_session.flush()
    return row.id


def _confirm_body(article_id: UUID) -> dict[str, object]:
    return {
        "articleId": str(article_id),
        "storageKey": f"{SEED.primary_project}/{article_id}/doc.pdf",
        "originalFilename": "doc.pdf",
        "contentType": "PDF",
        "bytes": 10,
        "fileRole": "MAIN",
    }


async def _files(db: AsyncSession, article_id: UUID) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(ArticleFile)
            .where(ArticleFile.article_id == article_id)
        )
    ).scalar_one()


async def test_a_viewer_cannot_register_a_file(
    db_session: AsyncSession, client_as_viewer: AsyncClient, article_id: UUID
) -> None:
    with patch(_ENQUEUE) as enqueue:
        response = await client_as_viewer.post(
            f"/api/v1/articles/{article_id}/files", json=_confirm_body(article_id)
        )

    assert response.status_code == 403, response.text
    assert await _files(db_session, article_id) == 0
    enqueue.assert_not_called()


async def test_a_non_member_cannot_register_a_file(
    db_session: AsyncSession, client_as_outsider: AsyncClient, article_id: UUID
) -> None:
    with patch(_ENQUEUE) as enqueue:
        response = await client_as_outsider.post(
            f"/api/v1/articles/{article_id}/files", json=_confirm_body(article_id)
        )

    assert response.status_code == 403, response.text
    assert await _files(db_session, article_id) == 0
    enqueue.assert_not_called()


async def test_reviewer_and_manager_can_register_a_file(
    client_as_reviewer: AsyncClient,
    client_as_manager: AsyncClient,
    article_id: UUID,
) -> None:
    with (
        patch(_ENQUEUE, return_value="task"),
        patch(
            "app.infrastructure.storage.supabase_storage.SupabaseStorageAdapter.object_size",
            AsyncMock(return_value=10),
        ),
        patch(
            "app.infrastructure.storage.supabase_storage.SupabaseStorageAdapter.read_head",
            AsyncMock(return_value=b"%PDF-1.7"),
        ),
    ):
        reviewer = await client_as_reviewer.post(
            f"/api/v1/articles/{article_id}/files", json=_confirm_body(article_id)
        )
        manager = await client_as_manager.post(
            f"/api/v1/articles/{article_id}/files", json=_confirm_body(article_id)
        )

    assert (reviewer.status_code, manager.status_code) == (201, 201), (reviewer.text, manager.text)


async def test_a_viewer_cannot_reparse(
    db_session: AsyncSession, client_as_viewer: AsyncClient, file_id: UUID
) -> None:
    with patch(_ENQUEUE) as enqueue:
        response = await client_as_viewer.post(f"/api/v1/article-files/{file_id}/reparse")

    assert response.status_code == 403, response.text
    enqueue.assert_not_called()
    row = await db_session.get(ArticleFile, file_id)
    assert row is not None
    await db_session.refresh(row)
    assert (row.extraction_status, row.extraction_error) == ("parse_failed", "boom")


async def test_a_non_member_cannot_reparse(client_as_outsider: AsyncClient, file_id: UUID) -> None:
    with patch(_ENQUEUE) as enqueue:
        response = await client_as_outsider.post(f"/api/v1/article-files/{file_id}/reparse")

    assert response.status_code == 403, response.text
    enqueue.assert_not_called()


async def test_reviewer_and_manager_can_reparse(
    client_as_reviewer: AsyncClient, client_as_manager: AsyncClient, file_id: UUID
) -> None:
    with patch(_ENQUEUE, return_value="task"):
        reviewer = await client_as_reviewer.post(f"/api/v1/article-files/{file_id}/reparse")
        manager = await client_as_manager.post(f"/api/v1/article-files/{file_id}/reparse")

    assert (reviewer.status_code, manager.status_code) == (200, 200), (reviewer.text, manager.text)
