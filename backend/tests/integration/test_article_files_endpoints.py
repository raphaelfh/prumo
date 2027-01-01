"""Integration tests for the article-file ingest/recovery endpoints."""

from collections.abc import AsyncGenerator, Iterator
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenPayload, get_current_user
from app.infrastructure.storage.base import StorageError
from app.main import app
from app.models.article import Article, ArticleFile
from app.models.screening import FULL_TEXT
from app.services.screening_review_service import ScreeningReviewService
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.engine_setup import client_as


@pytest_asyncio.fixture
async def member_article(
    db_session: AsyncSession,
) -> AsyncGenerator[tuple[UUID, UUID, UUID], None]:
    """Yield (project_id, member_user_id, article_id); JWT override = member."""
    row = (
        await db_session.execute(
            text(
                "SELECT project_id, user_id FROM public.project_members "
                "WHERE project_id = :pid AND user_id = :uid"
            ),
            {"pid": str(SEED.primary_project), "uid": str(SEED.primary_profile)},
        )
    ).first()
    if row is None:
        pytest.skip("Need a seeded project member")
    project_id, member_id = UUID(str(row[0])), UUID(str(row[1]))
    article = Article(project_id=project_id, title="confirm-upload-test")
    db_session.add(article)
    await db_session.commit()

    async def _override() -> TokenPayload:
        return TokenPayload(sub=str(member_id), email="m@x.com", role="authenticated", aal="aal1")

    app.dependency_overrides[get_current_user] = _override
    try:
        yield project_id, member_id, article.id
    finally:
        app.dependency_overrides.pop(get_current_user, None)


_EXISTS = "app.infrastructure.storage.supabase_storage.SupabaseStorageAdapter.object_size"
_HEAD = "app.infrastructure.storage.supabase_storage.SupabaseStorageAdapter.read_head"
_ENQUEUE = "app.services.article_file_service.ArticleFileIngestService.enqueue_parse_at_ingest"


@pytest.fixture(autouse=True)
def stored_head() -> Iterator[AsyncMock]:
    """Every stored object starts as a PDF, unless a test says else."""
    with patch(_HEAD, AsyncMock(return_value=b"%PDF-1.7")) as head:
        yield head


def _body(project_id: UUID, article_id: UUID, key: str | None = None) -> dict:
    return {
        "articleId": str(article_id),
        "storageKey": key or f"{project_id}/{article_id}/doc.pdf",
        "originalFilename": "doc.pdf",
        "contentType": "PDF",
        "bytes": 1234,
        "fileRole": "MAIN",
    }


@pytest.mark.asyncio
async def test_confirm_creates_row_and_enqueues(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    with (
        patch(_EXISTS, AsyncMock(return_value=1234)),
        patch(_ENQUEUE, return_value="task-123") as enq,
    ):
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 201, res.text
    assert res.json()["data"]["extractionStatus"] == "pending"
    enq.assert_called_once()
    row = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).scalar_one()
    assert row.storage_key == f"{project_id}/{article_id}/doc.pdf"


@pytest.mark.asyncio
async def test_confirm_rejects_non_member(db_client: AsyncClient, member_article) -> None:
    project_id, _, article_id = member_article

    async def _outsider() -> TokenPayload:
        return TokenPayload(sub=str(uuid4()), email="o@x.com", role="authenticated", aal="aal1")

    app.dependency_overrides[get_current_user] = _outsider
    res = await db_client.post(
        f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
    )
    assert res.status_code == 403, res.text


@pytest.mark.asyncio
async def test_confirm_rejects_foreign_storage_key(db_client: AsyncClient, member_article) -> None:
    project_id, _, article_id = member_article
    bad = _body(project_id, article_id, key=f"{uuid4()}/{uuid4()}/evil.pdf")
    res = await db_client.post(f"/api/v1/articles/{article_id}/files", json=bad)
    assert res.status_code == 400, res.text


@pytest.mark.asyncio
async def test_confirm_reports_a_saved_file_whose_parse_was_not_queued(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    """The row and the object are saved, so the answer is 201 and says the parse failed."""
    project_id, _, article_id = member_article
    with (
        patch(_EXISTS, AsyncMock(return_value=1234)),
        patch(_ENQUEUE, side_effect=RuntimeError("broker down at redis://secret-host")),
    ):
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 201, res.text
    data = res.json()["data"]
    assert data["extractionStatus"] == "parse_failed"
    assert "secret-host" not in (data["extractionError"] or "")
    row = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).scalar_one()
    await db_session.refresh(row)
    assert row.extraction_status == "parse_failed"
    assert "secret-host" not in (row.extraction_error or "")


@pytest.mark.asyncio
async def test_confirm_queues_a_sweep_of_the_articles_folder(
    db_client: AsyncClient, member_article, _no_storage_sweep_enqueue
) -> None:
    project_id, _, article_id = member_article
    with patch(_EXISTS, AsyncMock(return_value=1234)), patch(_ENQUEUE, return_value="t"):
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 201, res.text
    _no_storage_sweep_enqueue.assert_called_once_with(project_id=project_id, article_id=article_id)


@pytest.mark.asyncio
async def test_a_failed_sweep_enqueue_leaves_the_201_and_the_row_intact(
    db_client: AsyncClient, db_session: AsyncSession, member_article, _no_storage_sweep_enqueue
) -> None:
    project_id, _, article_id = member_article
    _no_storage_sweep_enqueue.side_effect = RuntimeError("broker down")
    with patch(_EXISTS, AsyncMock(return_value=1234)), patch(_ENQUEUE, return_value="t"):
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 201, res.text
    assert res.json()["data"]["extractionStatus"] == "pending"
    row = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).scalar_one()
    assert row.storage_key == f"{project_id}/{article_id}/doc.pdf"


@pytest.mark.asyncio
async def test_confirm_refuses_a_key_with_no_object_in_storage_and_saves_no_row(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    exists = AsyncMock(return_value=None)
    with patch(_EXISTS, exists), patch(_ENQUEUE) as enq:
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 422, res.text
    assert "not found in storage" in res.json()["error"]["message"]
    exists.assert_awaited_once_with("articles", f"{project_id}/{article_id}/doc.pdf")
    enq.assert_not_called()
    rows = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).all()
    assert rows == []


@pytest.mark.asyncio
async def test_confirm_refuses_a_file_that_is_no_pdf_and_saves_nothing(
    db_client: AsyncClient, db_session: AsyncSession, member_article, stored_head: AsyncMock
) -> None:
    project_id, _, article_id = member_article
    stored_head.return_value = b"not a real pdf"
    with patch(_EXISTS, AsyncMock(return_value=1234)), patch(_ENQUEUE) as enq:
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "UPLOADED_FILE_NOT_PDF"
    enq.assert_not_called()
    rows = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).all()
    assert rows == []


@pytest.mark.asyncio
async def test_confirm_refuses_a_size_that_differs_from_the_stored_object(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    with patch(_EXISTS, AsyncMock(return_value=999)), patch(_ENQUEUE) as enq:
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 422, res.text
    assert "size" in res.json()["error"]["message"]
    enq.assert_not_called()
    rows = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).all()
    assert rows == []


@pytest.mark.asyncio
async def test_confirm_answers_503_when_storage_cannot_answer_and_saves_no_row(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    down = AsyncMock(side_effect=StorageError("down", "articles", "k"))
    with patch(_EXISTS, down), patch(_ENQUEUE) as enq:
        res = await db_client.post(
            f"/api/v1/articles/{article_id}/files", json=_body(project_id, article_id)
        )
    assert res.status_code == 503, res.text
    assert "upload it again" not in res.json()["error"]["message"]
    enq.assert_not_called()
    rows = (
        await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    ).all()
    assert rows == []


@pytest.mark.asyncio
async def test_reparse_answers_503_when_the_parse_cannot_be_queued(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    """A retry that did not queue anything must not look like success."""
    project_id, _, article_id = member_article
    file = ArticleFile(
        project_id=project_id,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{project_id}/{article_id}/old.pdf",
        extraction_status="parse_failed",
        extraction_error="boom",
    )
    db_session.add(file)
    await db_session.commit()
    with patch(
        "app.services.article_file_service.ArticleFileIngestService.enqueue_parse_at_ingest",
        side_effect=RuntimeError("broker down"),
    ):
        res = await db_client.post(f"/api/v1/article-files/{file.id}/reparse")
    assert res.status_code == 503, res.text
    await db_session.refresh(file)
    assert file.extraction_status == "parse_failed"


@pytest.mark.asyncio
async def test_reparse_resets_status_and_enqueues(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    file = ArticleFile(
        project_id=project_id,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{project_id}/{article_id}/old.pdf",
        extraction_status="parse_failed",
        extraction_error="boom",
    )
    db_session.add(file)
    await db_session.commit()

    with patch(
        "app.services.article_file_service.ArticleFileIngestService.enqueue_parse_at_ingest",
        return_value="task-9",
    ) as enq:
        res = await db_client.post(f"/api/v1/article-files/{file.id}/reparse")
    assert res.status_code == 200, res.text
    assert res.json()["data"]["extractionStatus"] == "pending"
    enq.assert_called_once()
    await db_session.refresh(file)
    assert file.extraction_status == "pending"
    assert file.extraction_error is None


@pytest.mark.asyncio
async def test_reparse_missing_file_404(db_client: AsyncClient) -> None:
    res = await db_client.post(f"/api/v1/article-files/{uuid4()}/reparse")
    assert res.status_code == 404, res.text


# ---------------------------------------------------------------------------
# GET /articles/{id}/files — the document switcher's data source
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_files_returns_main_first(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    project_id, _, article_id = member_article
    supp = ArticleFile(
        project_id=project_id,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{project_id}/{article_id}/supp.pdf",
        original_filename="supp.pdf",
        file_role="SUPPLEMENT",
        extraction_status="pending",
    )
    main = ArticleFile(
        project_id=project_id,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{project_id}/{article_id}/main.pdf",
        original_filename="main.pdf",
        file_role="MAIN",
        extraction_status="parsed",
    )
    db_session.add_all([supp, main])
    await db_session.commit()

    res = await db_client.get(f"/api/v1/articles/{article_id}/files")
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert [f["fileRole"] for f in data] == ["MAIN", "SUPPLEMENT"]
    assert data[0]["extractionStatus"] == "parsed"
    assert data[0]["storageKey"].endswith("main.pdf")
    assert data[0]["originalFilename"] == "main.pdf"


@pytest.mark.asyncio
async def test_list_files_rejects_non_member(db_client: AsyncClient, member_article) -> None:
    _, _, article_id = member_article

    async def _outsider() -> TokenPayload:
        return TokenPayload(sub=str(uuid4()), email="o@x.com", role="authenticated", aal="aal1")

    app.dependency_overrides[get_current_user] = _outsider
    res = await db_client.get(f"/api/v1/articles/{article_id}/files")
    assert res.status_code == 403, res.text


@pytest.mark.asyncio
async def test_list_files_unknown_article_404(db_client: AsyncClient) -> None:
    res = await db_client.get(f"/api/v1/articles/{uuid4()}/files")
    assert res.status_code == 404, res.text


@pytest.mark.asyncio
async def test_attaching_after_not_retrieved_leaves_the_outcome(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    article_id = scope.not_retrieved
    body = {
        "articleId": str(article_id),
        "storageKey": f"{scope.project_id}/{article_id}/late.pdf",
        "originalFilename": "late.pdf",
        "contentType": "PDF",
        "bytes": 10,
        "fileRole": "MAIN",
    }
    try:
        async with client_as(str(scope.reviewer_1), db_session) as client:
            with (
                patch(_EXISTS, AsyncMock(return_value=10)),
                patch(_ENQUEUE, return_value="task-1"),
            ):
                response = await client.post(f"/api/v1/articles/{article_id}/files", json=body)
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 201, response.text

    read = await ScreeningReviewService(db_session).records(
        scope.project_id, scope.reviewer_1, FULL_TEXT
    )
    row = next(r for r in read.rows if r.article_id == article_id)
    assert (row.has_pdf, row.status, row.outcome) == (True, "not_retrieved", "not_retrieved")


@pytest.mark.asyncio
async def test_a_confirm_sent_again_registers_one_file(
    db_client: AsyncClient, db_session: AsyncSession, member_article
) -> None:
    """One stored object is one file: the client repeats a confirm whose answer was lost."""
    project_id, _, article_id = member_article
    url = f"/api/v1/articles/{article_id}/files"
    with (
        patch(_EXISTS, AsyncMock(return_value=1234)),
        patch(_ENQUEUE, return_value="task-123") as enq,
    ):
        first, second = [
            await db_client.post(url, json=_body(project_id, article_id)) for _ in range(2)
        ]
    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert second.json()["data"]["id"] == first.json()["data"]["id"]
    enq.assert_called_once()
    rows = await db_session.execute(select(ArticleFile).where(ArticleFile.article_id == article_id))
    rows.scalar_one()
