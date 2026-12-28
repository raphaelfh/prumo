from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.article_file_service import PARSE_NOT_QUEUED_ERROR
from app.services.zotero_import_service import ZoteroImportResult, ZoteroImportService
from app.worker.off_loop import QueueNotAnsweringError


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


# --- the collection is read page by page -------------------------------------------------


def keys(first: int, last: int) -> list[str]:
    return [f"K{n}" for n in range(first, last)]


def pages(*page_keys: list[str] | Exception, totals: list[int] | None = None) -> AsyncMock:
    """The ``fetch_items`` side effect: page ``n`` answers ``start = n * 100``."""

    async def fetch(**request: int) -> dict:
        number = request["start"] // 100
        page = page_keys[number]
        if isinstance(page, Exception):
            raise page
        everything = sum(len(p) for p in page_keys if not isinstance(p, Exception))
        return {
            "items": [{"key": key, "data": {"title": key}} for key in page],
            "total_results": totals[number] if totals else everything,
            "has_more": number < len(page_keys) - 1,
        }

    return AsyncMock(side_effect=fetch)


def processed(*, item: dict, **_: object) -> MagicMock:
    return MagicMock(success=True, error=None, zotero_key=item["key"])


async def read(
    service: ZoteroImportService,
    fetch: AsyncMock,
    *,
    max_items: int = 1000,
    process: object = processed,
) -> ZoteroImportResult:
    service._zotero.fetch_items = fetch  # type: ignore[method-assign]
    service._process_item = AsyncMock(side_effect=process)  # type: ignore[method-assign]
    service._sync_events.create_event = AsyncMock()  # type: ignore[method-assign]
    return await service.import_collection(
        project_id=uuid4(), collection_key="COLL", max_items=max_items, import_pdfs=False
    )


def last_update(service: ZoteroImportService):
    return service._sync_runs.update_counts.await_args  # type: ignore[attr-defined]


async def test_three_pages_with_one_failing_item_remove_nothing(
    stubbed_service: ZoteroImportService,
) -> None:
    stored = set(keys(0, 250))

    async def mark(*, seen_item_keys: set[str], **_: object) -> int:
        return len(stored - seen_item_keys)

    stubbed_service._mark_removed_items = AsyncMock(side_effect=mark)  # type: ignore[method-assign]

    def fail_one(*, item: dict, **_: object) -> MagicMock:
        if item["key"] == "K120":
            raise RuntimeError("boom")
        return processed(item=item)

    fetch = pages(keys(0, 100), keys(100, 200), keys(200, 250))
    result = await read(stubbed_service, fetch, process=fail_one)

    assert [c.kwargs["start"] for c in fetch.await_args_list] == [0, 100, 200]
    assert (result.total_items, result.failed, result.removed_at_source) == (250, 1, 0)
    stubbed_service._mark_removed_items.assert_awaited_once()


async def test_a_failed_second_page_keeps_the_first_and_removes_nothing(
    stubbed_service: ZoteroImportService,
) -> None:
    result = await read(stubbed_service, pages(keys(0, 100), ValueError("Zotero API error: 500")))

    assert result.imported == 100
    stubbed_service._mark_removed_items.assert_not_awaited()
    assert last_update(stubbed_service).args[2] == "failed"
    assert last_update(stubbed_service).kwargs["failure_summary"] == {
        "error_code": "ZOTERO_PAGE_FAILED"
    }


async def test_a_failed_first_page_ends_the_run_failed_and_removes_nothing(
    stubbed_service: ZoteroImportService,
) -> None:
    result = await read(stubbed_service, pages(ValueError("Zotero API error: 500")))

    assert (result.total_items, result.imported) == (0, 0)
    stubbed_service._mark_removed_items.assert_not_awaited()
    assert last_update(stubbed_service).args[2] == "failed"
    assert last_update(stubbed_service).kwargs["failure_summary"] == {
        "error_code": "ZOTERO_PAGE_FAILED"
    }


async def test_the_limit_cuts_is_stored_and_removes_nothing(
    stubbed_service: ZoteroImportService,
) -> None:
    fetch = pages(keys(0, 100), keys(100, 200), keys(200, 300))
    result = await read(stubbed_service, fetch, max_items=250)

    assert result.total_items == 250
    stubbed_service._mark_removed_items.assert_not_awaited()
    assert last_update(stubbed_service).args[2] == "completed"
    assert last_update(stubbed_service).kwargs["failure_summary"] == {"truncated_at": 250}


async def test_a_collection_edited_while_read_removes_nothing(
    stubbed_service: ZoteroImportService,
) -> None:
    await read(stubbed_service, pages(keys(0, 100), keys(100, 150), totals=[150, 149]))

    stubbed_service._mark_removed_items.assert_not_awaited()


async def test_a_page_of_notes_does_not_shift_the_next_page(
    stubbed_service: ZoteroImportService,
) -> None:
    fetch = pages(keys(0, 40), keys(100, 150))  # 60 of the first 100 entries were notes
    result = await read(stubbed_service, fetch)

    assert [c.kwargs["start"] for c in fetch.await_args_list] == [0, 100]
    assert result.total_items == 90


async def test_a_key_seen_on_two_pages_is_processed_once(
    stubbed_service: ZoteroImportService,
) -> None:
    result = await read(stubbed_service, pages(["A", "B"], ["B", "C"]))

    calls = stubbed_service._process_item.await_args_list  # type: ignore[attr-defined]
    assert [c.kwargs["item"]["key"] for c in calls] == ["A", "B", "C"]
    assert result.total_items == 3


async def test_the_time_budget_stops_between_items(
    stubbed_service: ZoteroImportService,
) -> None:
    now = [0.0]

    def slow_third(*, item: dict, **_: object) -> MagicMock:
        if item["key"] == "K2":
            now[0] = 2_701.0
        return processed(item=item)

    with patch(
        "app.services.zotero_import_service.time", SimpleNamespace(monotonic=lambda: now[0])
    ):
        result = await read(stubbed_service, pages(keys(0, 5)), process=slow_third)

    assert result.imported == 3
    stubbed_service._mark_removed_items.assert_not_awaited()
    assert last_update(stubbed_service).args[2] == "failed"
    assert last_update(stubbed_service).kwargs["failure_summary"] == {
        "error_code": "IMPORT_TIME_LIMIT"
    }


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
    with patch("app.services.zotero_import_service.ArticleFileIngestService", autospec=True):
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
    with patch("app.services.zotero_import_service.ArticleFileIngestService", autospec=True):
        assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is True


async def test_a_pdf_whose_parse_cannot_be_queued_says_so(
    service: ZoteroImportService,
) -> None:
    """``pending`` would be for ever: nothing asks for the parse again."""
    svc = _pdf_service(service, "new.pdf")
    with patch(
        "app.services.article_file_ingest_service.publish",
        new=AsyncMock(side_effect=QueueNotAnsweringError),
    ):
        assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is True
    row = svc._article_files.create.await_args.args[0]  # type: ignore[attr-defined]
    assert row.extraction_status == "parse_failed"
    assert row.extraction_error == PARSE_NOT_QUEUED_ERROR


async def test_a_pdf_the_article_already_has_is_not_downloaded_again(
    service: ZoteroImportService,
) -> None:
    svc = _pdf_service(
        service, "Smith 2020.pdf", existing=[MagicMock(original_filename="Smith 2020.pdf")]
    )
    svc._zotero.fetch_attachments.return_value["attachments"][0]["data"]["filename"] = (  # type: ignore[attr-defined]
        "Smith 2020.pdf"
    )

    assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is False
    svc._zotero.download_attachment.assert_not_awaited()  # type: ignore[attr-defined]


async def test_the_attachment_filename_is_stored_so_the_next_sync_skips_the_download(
    service: ZoteroImportService,
) -> None:
    # The header's name is cut at the apostrophe: it never equals the attachment's.
    svc = _pdf_service(service, "O")
    svc._zotero.fetch_attachments.return_value["attachments"][0]["data"]["filename"] = (  # type: ignore[attr-defined]
        "O'Neil 2020.pdf"
    )
    with patch("app.services.zotero_import_service.ArticleFileIngestService", autospec=True):
        assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is True
    row = svc._article_files.create.await_args.args[0]  # type: ignore[attr-defined]
    assert row.original_filename == "O'Neil 2020.pdf"

    svc._article_files.list_for_article_ordered.return_value = [row]  # type: ignore[attr-defined]
    svc._zotero.download_attachment.reset_mock()  # type: ignore[attr-defined]
    assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is False
    svc._zotero.download_attachment.assert_not_awaited()  # type: ignore[attr-defined]


async def test_a_file_stored_under_the_header_name_is_not_stored_again(
    service: ZoteroImportService,
) -> None:
    svc = _pdf_service(service, "O", existing=[MagicMock(original_filename="O")])
    svc._zotero.fetch_attachments.return_value["attachments"][0]["data"]["filename"] = (  # type: ignore[attr-defined]
        "O'Neil 2020.pdf"
    )

    assert await svc._import_pdf(uuid4(), uuid4(), "ITEM") is False
    svc._article_files.create.assert_not_awaited()  # type: ignore[attr-defined]
