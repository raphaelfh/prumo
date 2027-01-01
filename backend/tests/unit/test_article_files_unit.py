"""Unit tests for ArticleFileService + the article-file endpoint handlers.

These call the service methods and the endpoint coroutines directly (with
mocked collaborators) so every branch — including the error paths the
integration tests cannot exercise through the ASGI transport — is covered.
"""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints.article_files import (
    confirm_article_file_upload,
    reparse_article_file,
)
from app.infrastructure.storage.base import StorageError
from app.models.article import ArticleFile
from app.schemas.article import ConfirmUploadRequest
from app.services.article_file_service import (
    ArticleFileService,
    ParseEnqueueError,
    StorageUnavailableError,
    UploadedFileNotPdfError,
    UploadedObjectMissingError,
    UploadedObjectSizeMismatchError,
)
from app.services.article_read_service import ArticleNotFoundError
from app.services.article_text_block_read_service import ArticleFileNotFoundError
from app.worker.off_loop import QueueNotAnsweringError

_INGEST = "app.services.article_file_service.ArticleFileIngestService"
_EP = "app.api.v1.endpoints.article_files"


def _fake_article_file(article_id, project_id, *, status="pending"):
    af = ArticleFile(
        project_id=project_id,
        article_id=article_id,
        file_type="PDF",
        storage_key=f"{project_id}/{article_id}/f.pdf",
        original_filename="f.pdf",
        bytes=1,
        file_role="MAIN",
    )
    af.id = uuid4()
    af.extraction_status = status
    af.extraction_error = None
    now = datetime(2026, 1, 1, tzinfo=UTC)
    af.created_at = now
    af.updated_at = now
    return af


def _make_service():
    db = AsyncMock()
    svc = ArticleFileService(db)
    svc._repo = AsyncMock()
    return svc, db


# --------------------------------------------------------------------------
# ArticleFileService
# --------------------------------------------------------------------------


def _storage(size: int | None, head: bytes = b"%PDF-1.7") -> MagicMock:
    storage = MagicMock()
    storage.object_size = AsyncMock(return_value=size)
    storage.read_head = AsyncMock(return_value=head)
    return storage


@pytest.mark.asyncio
async def test_register_uploaded_file_refuses_a_key_with_no_object_and_writes_nothing() -> None:
    svc, db = _make_service()
    storage = _storage(None)
    with patch(_INGEST, autospec=True) as ingest, pytest.raises(UploadedObjectMissingError) as exc:
        await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/ghost.pdf",
            file_type="PDF",
            original_filename="ghost.pdf",
            bytes_=1,
            file_role="MAIN",
            user_id="u",
            trace_id=None,
            storage=storage,
        )
    assert exc.value.status_code == 422
    assert "not found in storage" in exc.value.message
    storage.object_size.assert_awaited_once_with("articles", "p/a/ghost.pdf")
    svc._repo.create.assert_not_awaited()
    db.commit.assert_not_awaited()
    ingest.return_value.enqueue_parse_at_ingest.assert_not_called()


@pytest.mark.asyncio
async def test_register_uploaded_file_refuses_a_size_that_differs_and_writes_nothing() -> None:
    svc, db = _make_service()
    with patch(_INGEST), pytest.raises(UploadedObjectSizeMismatchError) as exc:
        await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/f.pdf",
            file_type="PDF",
            original_filename="f.pdf",
            bytes_=5,
            file_role="MAIN",
            user_id="u",
            trace_id=None,
            storage=_storage(6),
        )
    assert exc.value.status_code == 422
    svc._repo.create.assert_not_awaited()
    db.commit.assert_not_awaited()


async def _register(svc: ArticleFileService, storage: MagicMock, *, file_type: str = "PDF"):
    return await svc.register_uploaded_file(
        project_id=uuid4(),
        article_id=uuid4(),
        storage_key="p/a/f.pdf",
        file_type=file_type,
        original_filename="f.pdf",
        bytes_=6,
        file_role="MAIN",
        user_id="u",
        trace_id=None,
        storage=storage,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("file_type", ["PDF", "application/pdf"])
async def test_register_uploaded_file_refuses_a_pdf_that_is_none_and_writes_nothing(
    file_type: str,
) -> None:
    svc, db = _make_service()
    storage = _storage(6, head=b"<html><body>Sign in to read</body></html>")
    with patch(_INGEST) as ingest, pytest.raises(UploadedFileNotPdfError) as exc:
        await _register(svc, storage, file_type=file_type)
    assert (exc.value.status_code, exc.value.code) == (422, "UPLOADED_FILE_NOT_PDF")
    svc._repo.create.assert_not_awaited()
    db.commit.assert_not_awaited()
    ingest.return_value.enqueue_parse_at_ingest.assert_not_called()


@pytest.mark.asyncio
async def test_register_uploaded_file_takes_a_pdf_with_something_before_its_header() -> None:
    svc, _ = _make_service()
    with patch(_INGEST):
        result = await _register(svc, _storage(6, head=b"\r\n\r\n%PDF-1.4"))
    assert result.file_type == "PDF"


@pytest.mark.asyncio
async def test_register_uploaded_file_reads_nothing_of_a_file_that_claims_to_be_no_pdf() -> None:
    svc, _ = _make_service()
    storage = _storage(6, head=b"a,b,c")
    with patch(_INGEST):
        await _register(svc, storage, file_type="CSV")
    storage.read_head.assert_not_awaited()


@pytest.mark.asyncio
async def test_register_uploaded_file_an_unread_start_is_503_not_a_bad_pdf() -> None:
    svc, db = _make_service()
    storage = _storage(6)
    storage.read_head = AsyncMock(side_effect=StorageError("down"))
    with patch(_INGEST), pytest.raises(StorageUnavailableError):
        await _register(svc, storage)
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_register_uploaded_file_stores_the_size_storage_reports() -> None:
    svc, _ = _make_service()
    with patch(_INGEST):
        result = await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/f.pdf",
            file_type="PDF",
            original_filename="f.pdf",
            bytes_=6,
            file_role="MAIN",
            user_id="u",
            trace_id=None,
            storage=_storage(6),
        )
    assert result.bytes == 6


@pytest.mark.asyncio
async def test_register_uploaded_file_a_storage_outage_is_503_not_missing() -> None:
    svc, db = _make_service()
    storage = MagicMock()
    storage.object_size = AsyncMock(side_effect=StorageError("down", "articles", "p/a/f.pdf"))
    with patch(_INGEST), pytest.raises(StorageUnavailableError) as exc:
        await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/f.pdf",
            file_type="PDF",
            original_filename="f.pdf",
            bytes_=1,
            file_role="MAIN",
            user_id="u",
            trace_id=None,
            storage=storage,
        )
    assert exc.value.status_code == 503
    assert "upload it again" not in exc.value.message
    svc._repo.create.assert_not_awaited()
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "tail",
    [
        "../other/x.pdf",
        "a/./x.pdf",
        "a//x.pdf",
        "x.pdf/",
        "",
        "%2e%2e/%2e%2e/other/x.pdf",
        "%2E%2E/x.pdf",
        "a%2Fb.pdf",
        "x.pdf?y",
        "x.pdf#y",
        "x%00.pdf",
        "x\\y.pdf",
    ],
)
async def test_confirm_endpoint_rejects_traversal_and_empty_segments(tail) -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(aid, pid, key=f"{pid}/{aid}/{tail}")
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
        pytest.raises(HTTPException) as exc,
    ):
        await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 400
    svc.return_value.register_uploaded_file.assert_not_called()


@pytest.mark.asyncio
async def test_confirm_endpoint_rejects_a_leading_slash() -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(aid, pid, key=f"/{pid}/{aid}/f.pdf")
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        pytest.raises(HTTPException) as exc,
    ):
        await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_register_uploaded_file_commits_before_enqueue() -> None:
    svc, db = _make_service()
    with patch(_INGEST, autospec=True) as ingest:
        result = await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/f.pdf",
            file_type="PDF",
            original_filename="f.pdf",
            bytes_=1,
            file_role="MAIN",
            user_id="u",
            trace_id=None,
            storage=_storage(1),
        )
    assert isinstance(result, ArticleFile)
    svc._repo.create.assert_awaited_once()
    db.commit.assert_awaited()
    db.refresh.assert_awaited_with(result)
    ingest.return_value.enqueue_parse_at_ingest.assert_awaited_once()


@pytest.mark.asyncio
async def test_register_uploaded_file_enqueue_failure_marks_parse_failed(
    _no_storage_sweep_enqueue: AsyncMock,
) -> None:
    svc, db = _make_service()
    with patch(_INGEST, autospec=True) as ingest:
        ingest.return_value.enqueue_parse_at_ingest.side_effect = RuntimeError("broker down")
        article_file = await svc.register_uploaded_file(
            project_id=uuid4(),
            article_id=uuid4(),
            storage_key="p/a/f.pdf",
            file_type="PDF",
            original_filename="f.pdf",
            bytes_=1,
            file_role="MAIN",
            user_id="u",
            trace_id="t",
            storage=_storage(1),
        )
    # the row is kept and says so; the caller is not told to treat it as lost
    assert article_file.extraction_status == "parse_failed"
    # commit happened twice: once before enqueue, once after marking parse_failed
    assert db.commit.await_count == 2
    # a queue that just refused one task is not asked again: the person would wait for it
    _no_storage_sweep_enqueue.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["parsed", "parse_failed"])
async def test_a_parse_that_was_given_up_and_ran_keeps_its_result(outcome: str) -> None:
    """The message arrived late and a worker was quicker: its answer is the true one."""
    svc, db = _make_service()
    af = _fake_article_file(uuid4(), uuid4(), status="parse_failed")
    svc._repo.get_by_id = AsyncMock(return_value=af)

    async def worker_was_here(row: object, **options: object) -> None:  # noqa: ARG001
        if options.get("with_for_update"):
            af.extraction_status, af.extraction_error = outcome, "the worker's"

    db.refresh.side_effect = worker_was_here
    with patch(_INGEST, autospec=True) as ingest:
        ingest.return_value.enqueue_parse_at_ingest.side_effect = QueueNotAnsweringError
        result = await svc.reparse(
            article_file_id=af.id, project_id=uuid4(), user_id="u", trace_id=None
        )
    assert result is af
    assert (af.extraction_status, af.extraction_error) == (outcome, "the worker's")


@pytest.mark.asyncio
async def test_reparse_resets_and_enqueues() -> None:
    svc, db = _make_service()
    af = _fake_article_file(uuid4(), uuid4(), status="parse_failed")
    af.extraction_error = "boom"
    svc._repo.get_by_id = AsyncMock(return_value=af)
    with patch(_INGEST, autospec=True) as ingest:
        result = await svc.reparse(
            article_file_id=af.id, project_id=uuid4(), user_id="u", trace_id=None
        )
    assert result is af
    assert af.extraction_status == "pending"
    assert af.extraction_error is None
    ingest.return_value.enqueue_parse_at_ingest.assert_awaited_once()


@pytest.mark.asyncio
async def test_reparse_returns_none_when_missing() -> None:
    svc, _ = _make_service()
    svc._repo.get_by_id = AsyncMock(return_value=None)
    result = await svc.reparse(
        article_file_id=uuid4(), project_id=uuid4(), user_id="u", trace_id=None
    )
    assert result is None


@pytest.mark.asyncio
async def test_reparse_enqueue_failure_raises() -> None:
    svc, _ = _make_service()
    af = _fake_article_file(uuid4(), uuid4())
    svc._repo.get_by_id = AsyncMock(return_value=af)
    with patch(_INGEST, autospec=True) as ingest:
        ingest.return_value.enqueue_parse_at_ingest.side_effect = RuntimeError("x")
        with pytest.raises(ParseEnqueueError):
            await svc.reparse(article_file_id=af.id, project_id=uuid4(), user_id="u", trace_id="t")
    assert af.extraction_status == "parse_failed"


# --------------------------------------------------------------------------
# confirm_article_file_upload endpoint
# --------------------------------------------------------------------------


def _confirm_body(article_id, project_id, *, key=None):
    return ConfirmUploadRequest(
        article_id=article_id,
        storage_key=key or f"{project_id}/{article_id}/f.pdf",
        original_filename="f.pdf",
        content_type="PDF",
        bytes=1,
        file_role="MAIN",
    )


def _request():
    req = MagicMock()
    req.state.trace_id = "trace"
    return req


@pytest.mark.asyncio
async def test_confirm_endpoint_rejects_article_id_mismatch() -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(uuid4(), pid)  # body.article_id != path aid
    with pytest.raises(HTTPException) as exc:
        await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_confirm_endpoint_404_when_article_missing() -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(aid, pid)
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(side_effect=ArticleNotFoundError("nope"))),
        pytest.raises(HTTPException) as exc,
    ):
        await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_confirm_endpoint_rejects_foreign_storage_key() -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(aid, pid, key=f"{uuid4()}/{uuid4()}/evil.pdf")
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        pytest.raises(HTTPException) as exc,
    ):
        await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_confirm_endpoint_success_returns_envelope() -> None:
    aid, pid = uuid4(), uuid4()
    body = _confirm_body(aid, pid)
    af = _fake_article_file(aid, pid)
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
    ):
        svc.return_value.register_uploaded_file = AsyncMock(return_value=af)
        resp = await confirm_article_file_upload(
            article_id=aid,
            body=body,
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert resp.ok is True
    assert resp.data.extraction_status == "pending"


@pytest.mark.asyncio
async def test_confirm_endpoint_refuses_a_non_reviewer_before_anything_is_written() -> None:
    aid, pid = uuid4(), uuid4()
    refused = HTTPException(status_code=403, detail="Reviewer role required")
    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock(side_effect=refused)),
        patch(f"{_EP}.ArticleFileService") as svc,
        pytest.raises(HTTPException) as exc,
    ):
        await confirm_article_file_upload(
            article_id=aid,
            body=_confirm_body(aid, pid),
            request=_request(),
            db=AsyncMock(),
            supabase=MagicMock(),
            current_user_sub=uuid4(),
        )
    assert exc.value.status_code == 403
    svc.return_value.register_uploaded_file.assert_not_called()


@pytest.mark.asyncio
async def test_reparse_endpoint_refuses_a_non_reviewer_before_anything_is_written() -> None:
    refused = HTTPException(status_code=403, detail="Reviewer role required")
    with (
        patch(f"{_EP}.get_article_file_project_id", AsyncMock(return_value=uuid4())),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock(side_effect=refused)),
        patch(f"{_EP}.ArticleFileService") as svc,
        pytest.raises(HTTPException) as exc,
    ):
        await reparse_article_file(
            article_file_id=uuid4(), request=_request(), db=AsyncMock(), current_user_sub=uuid4()
        )
    assert exc.value.status_code == 403
    svc.return_value.reparse.assert_not_called()


# --------------------------------------------------------------------------
# reparse_article_file endpoint
# --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_reparse_endpoint_404_when_file_missing() -> None:
    with (
        patch(
            f"{_EP}.get_article_file_project_id",
            AsyncMock(side_effect=ArticleFileNotFoundError("nope")),
        ),
        pytest.raises(HTTPException) as exc,
    ):
        await reparse_article_file(
            article_file_id=uuid4(), request=_request(), db=AsyncMock(), current_user_sub=uuid4()
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_reparse_endpoint_success_returns_envelope() -> None:
    aid, pid = uuid4(), uuid4()
    af = _fake_article_file(aid, pid)
    with (
        patch(f"{_EP}.get_article_file_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
    ):
        svc.return_value.reparse = AsyncMock(return_value=af)
        resp = await reparse_article_file(
            article_file_id=af.id, request=_request(), db=AsyncMock(), current_user_sub=uuid4()
        )
    assert resp.ok is True
    assert resp.data.extraction_status == "pending"


@pytest.mark.asyncio
async def test_reparse_endpoint_maps_enqueue_failure_to_503() -> None:
    with (
        patch(f"{_EP}.get_article_file_project_id", AsyncMock(return_value=uuid4())),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
    ):
        svc.return_value.reparse = AsyncMock(side_effect=ParseEnqueueError("x"))
        with pytest.raises(HTTPException) as exc:
            await reparse_article_file(
                article_file_id=uuid4(),
                request=_request(),
                db=AsyncMock(),
                current_user_sub=uuid4(),
            )
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_reparse_endpoint_defensive_404_when_service_returns_none() -> None:
    with (
        patch(f"{_EP}.get_article_file_project_id", AsyncMock(return_value=uuid4())),
        patch(f"{_EP}.ensure_project_reviewer", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
    ):
        svc.return_value.reparse = AsyncMock(return_value=None)
        with pytest.raises(HTTPException) as exc:
            await reparse_article_file(
                article_file_id=uuid4(),
                request=_request(),
                db=AsyncMock(),
                current_user_sub=uuid4(),
            )
    assert exc.value.status_code == 404


# --------------------------------------------------------------------------
# list_article_files endpoint
# --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_article_files_includes_extraction_error() -> None:
    """A parse_failed file surfaces its extraction_error in the list item."""
    from app.api.v1.endpoints.article_files import list_article_files

    aid, pid = uuid4(), uuid4()
    failed = _fake_article_file(aid, pid, status="parse_failed")
    failed.extraction_error = "libxcb.so.1: cannot open shared object file"

    with (
        patch(f"{_EP}.get_article_project_id", AsyncMock(return_value=pid)),
        patch(f"{_EP}.ensure_project_member", AsyncMock()),
        patch(f"{_EP}.ArticleFileService") as svc,
    ):
        svc.return_value.list_for_article = AsyncMock(return_value=[failed])
        resp = await list_article_files(
            article_id=aid,
            request=_request(),
            db=AsyncMock(),
            current_user_sub=uuid4(),
        )
    item = resp.data[0]
    assert item.extraction_error == "libxcb.so.1: cannot open shared object file"
