from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.zotero_import_service import ZoteroImportService


@pytest.fixture
def service() -> ZoteroImportService:
    db = AsyncMock(spec=AsyncSession)
    storage = MagicMock()
    svc = ZoteroImportService(
        db=db,
        user_id=str(uuid4()),
        storage=storage,
        trace_id="trace-test",
    )
    return svc


@pytest.fixture
def stubbed_service(service: ZoteroImportService) -> ZoteroImportService:
    """``service`` with the run bookkeeping stubbed out — the shared preamble."""
    run = MagicMock(id=uuid4(), status="pending")
    service._ensure_run = AsyncMock(return_value=run)  # type: ignore[method-assign]
    service._sync_runs.update_counts = AsyncMock()  # type: ignore[attr-defined]
    service._mark_removed_items = AsyncMock(return_value=0)  # type: ignore[method-assign]
    return service


@pytest.mark.asyncio
async def test_import_collection_counts_created_items(
    stubbed_service: ZoteroImportService,
) -> None:
    service = stubbed_service
    service._zotero.fetch_items = AsyncMock(
        return_value={"items": [{"key": "A", "data": {"title": "A"}}]}
    )  # type: ignore[attr-defined]
    service._process_item = AsyncMock(  # type: ignore[method-assign]
        return_value=MagicMock(success=True, error=None, zotero_key="A")
    )

    result = await service.import_collection(
        project_id=uuid4(),
        collection_key="COLL",
        max_items=10,
        import_pdfs=False,
    )
    assert result.total_items == 1
    assert result.imported == 1
    assert result.failed == 0


@pytest.mark.asyncio
async def test_import_collection_skips_removal_on_truncated_fetch(
    stubbed_service: ZoteroImportService,
) -> None:
    """A truncated (paged) fetch must NOT drive the removal reconciliation.

    Zotero pages at 100 items regardless of ``max_items``; the returned page is
    not the full collection, so ``_mark_removed_items`` would falsely tombstone
    every previously-imported article that fell off the page window. Guard: skip
    reconciliation whenever ``fetch_items`` reports ``has_more``.
    """
    service = stubbed_service
    service._process_item = AsyncMock(  # type: ignore[method-assign]
        return_value=MagicMock(success=True, error=None, zotero_key="A")
    )

    # Truncated page (has_more=True): reconciliation must be skipped.
    service._zotero.fetch_items = AsyncMock(  # type: ignore[attr-defined]
        return_value={"items": [{"key": "A", "data": {"title": "A"}}], "has_more": True}
    )
    await service.import_collection(
        project_id=uuid4(),
        collection_key="COLL",
        max_items=1,
        import_pdfs=False,
    )
    service._mark_removed_items.assert_not_called()

    # Complete page (no has_more): reconciliation still runs.
    service._zotero.fetch_items = AsyncMock(  # type: ignore[attr-defined]
        return_value={"items": [{"key": "A", "data": {"title": "A"}}], "has_more": False}
    )
    await service.import_collection(
        project_id=uuid4(),
        collection_key="COLL",
        max_items=10,
        import_pdfs=False,
    )
    service._mark_removed_items.assert_called_once()


@pytest.mark.asyncio
async def test_retry_failed_items_requires_failed_events(service: ZoteroImportService) -> None:
    source_run = MagicMock()
    source_run.source_collection_key = "COLL"
    source_run.id = uuid4()
    service._sync_runs.get_owned_run = AsyncMock(return_value=source_run)  # type: ignore[attr-defined]
    service._sync_events.list_failed_by_run = AsyncMock(return_value=[])  # type: ignore[attr-defined]

    with pytest.raises(ValueError, match="no failed items"):
        await service.retry_failed_items(
            project_id=uuid4(),
            source_run_id=uuid4(),
            limit=10,
        )


@pytest.mark.asyncio
async def test_replayed_items_skip_notes_and_attachments(
    stubbed_service: ZoteroImportService,
) -> None:
    """A retry replays stored payloads, which never pass through the adapter.

    ``fetch_items`` drops notes and attachments for the normal path; the retry
    path feeds ``predefined_items`` straight from stored event payloads, so a
    note captured before that filter existed would still become an "Untitled"
    ghost article without this guard.
    """
    service = stubbed_service
    service._zotero.fetch_items = AsyncMock()  # type: ignore[attr-defined]
    service._process_item = AsyncMock(  # type: ignore[method-assign]
        return_value=MagicMock(success=True, error=None, zotero_key="A")
    )

    result = await service.import_collection(
        project_id=uuid4(),
        collection_key="COLL",
        max_items=10,
        import_pdfs=False,
        predefined_items=[
            {"key": "A", "data": {"itemType": "journalArticle", "title": "A"}},
            {"key": "N", "data": {"itemType": "note", "note": "<p>a note</p>"}},
            {"key": "P", "data": {"itemType": "attachment", "title": "paper.pdf"}},
        ],
    )

    processed_keys = [call.kwargs["item"]["key"] for call in service._process_item.call_args_list]
    assert processed_keys == ["A"]
    assert result.total_items == 1
    service._zotero.fetch_items.assert_not_called()


# --- PDF import: the stored key never comes from the attachment filename ------------------

HOSTILE_FILENAMES = [
    "%2e%2e/%2e%2e/00000000-0000-0000-0000-0000000000aa/00000000-0000-0000-0000-0000000000bb/x.pdf",
    "../../other/x.pdf",
    "a/b/c.pdf",
    "x.pdf?y=1",
    "x.pdf#frag",
    "Relatório São João.pdf",
    "a" * 400 + ".pdf",
    "noextension",
    "x.%2e%2e",
    "back\\slash.pdf",
    "",
]


def _pdf_service(service: ZoteroImportService, filename: str, existing: list | None = None):
    service._zotero.fetch_attachments = AsyncMock(  # type: ignore[attr-defined]
        return_value={"attachments": [{"key": "ATT", "data": {"contentType": "application/pdf"}}]}
    )
    service._zotero.download_attachment = AsyncMock(  # type: ignore[attr-defined]
        return_value={"base64": "JVBERg==", "filename": filename, "content_type": "application/pdf"}
    )
    service.storage.upload = AsyncMock(return_value="ok")  # type: ignore[attr-defined]
    service._article_files = MagicMock()
    service._article_files.list_for_article_ordered = AsyncMock(return_value=existing or [])
    service._article_files.create = AsyncMock()
    return service


@pytest.mark.asyncio
@pytest.mark.parametrize("filename", HOSTILE_FILENAMES)
async def test_a_hostile_attachment_filename_cannot_move_the_object(
    service: ZoteroImportService, filename: str
) -> None:
    from unittest.mock import patch

    from app.infrastructure.storage.keys import is_plain_key

    project_id, article_id = uuid4(), uuid4()
    svc = _pdf_service(service, filename)
    with patch("app.services.zotero_import_service.ArticleFileIngestService"):
        assert await svc._import_pdf(article_id, project_id, "ITEM") is True
    key = svc.storage.upload.await_args.kwargs["path"]  # type: ignore[attr-defined]
    assert key.startswith(f"{project_id}/{article_id}/") and is_plain_key(key)
    assert key.count("/") == 2  # no extra folder from the name
    row = svc._article_files.create.await_args.args[0]  # type: ignore[attr-defined]
    assert row.storage_key == key and row.original_filename == filename


@pytest.mark.asyncio
async def test_resync_of_a_file_imported_before_the_change_does_not_duplicate(
    service: ZoteroImportService,
) -> None:
    legacy = MagicMock(original_filename="Smith 2020.pdf")  # legacy key was the filename itself
    svc = _pdf_service(service, "Smith 2020.pdf", existing=[legacy])
    assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is False
    svc.storage.upload.assert_not_awaited()  # type: ignore[attr-defined]
    svc._article_files.create.assert_not_awaited()  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_a_different_filename_is_imported_alongside_existing_files(
    service: ZoteroImportService,
) -> None:
    from unittest.mock import patch

    svc = _pdf_service(service, "new.pdf", existing=[MagicMock(original_filename="old.pdf")])
    with patch("app.services.zotero_import_service.ArticleFileIngestService"):
        assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is True
