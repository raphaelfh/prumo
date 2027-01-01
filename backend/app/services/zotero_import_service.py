"""Zotero import service."""

from __future__ import annotations

import base64
import time
from dataclasses import dataclass, field
from typing import Any
from uuid import NAMESPACE_DNS, UUID, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import LoggerMixin
from app.infrastructure.storage import StorageAdapter
from app.infrastructure.storage.keys import build_article_object_key
from app.models.article import ArticleFile
from app.models.article_author import ArticleAuthorLink, ArticleSyncRun
from app.repositories.article_author_repository import (
    ArticleAuthorLinkRepository,
    ArticleAuthorRepository,
)
from app.repositories.article_repository import (
    ArticleFileRepository,
    ArticleRepository,
    ArticleSyncEventRepository,
    ArticleSyncRunRepository,
)
from app.schemas.search_run import ImportSearch
from app.schemas.zotero import ZoteroSyncErrorCode
from app.services.article_file_service import (
    ArticleFileService,
    mark_parse_not_queued,
    starts_as_pdf,
)
from app.services.article_source_normalization import normalize_zotero_item
from app.services.queued_import_service import LIVE_RUN_STATUSES, logged_search_id
from app.services.zotero_service import ZOTERO_PAGE_SIZE, ZoteroService, is_article_item

# Below the task's soft time limit, which a blocking call or a broad ``except``
# can swallow.
IMPORT_TIME_BUDGET_S = 2_700


@dataclass(slots=True)
class CollectionFetch:
    """What reading a collection page by page gave."""

    items: list[dict[str, Any]]  # one per key, in page order, at most max_items
    truncated: bool  # the limit cut the collection
    failed: bool  # a page could not be read; items holds the pages before it
    changed: bool  # total_results differed between two pages


@dataclass
class ZoteroImportItemResult:
    """Result of importing one item."""

    zotero_key: str
    title: str
    success: bool
    article_id: str | None = None
    error: str | None = None
    pdf_imported: bool = False


@dataclass
class ZoteroImportResult:
    """Aggregated import result."""

    total_items: int
    imported: int
    failed: int
    skipped: int
    updated: int = 0
    removed_at_source: int = 0
    reactivated: int = 0
    results: list[ZoteroImportItemResult] = field(default_factory=list)
    sync_run_id: str | None = None


def _record_id(zotero_key: str | None) -> str | None:
    """The item's id among the records of a search; weak: it names no record of a database."""
    return f"zotero:{zotero_key}" if zotero_key else None


class ZoteroImportService(LoggerMixin):
    """
    Service for importing Zotero items.

    Responsible for:
    - Fetching items via ZoteroService
    - Creating articles and files
    - Uploading PDFs to storage
    """

    def __init__(
        self,
        db: AsyncSession,
        user_id: str,
        storage: StorageAdapter,
        trace_id: str,
    ):
        self.db = db
        self.user_id = user_id
        self.storage = storage
        self.trace_id = trace_id

        self._zotero = ZoteroService(db=db, user_id=user_id)
        self._articles = ArticleRepository(db)
        self._article_files = ArticleFileRepository(db)
        self._authors = ArticleAuthorRepository(db)
        self._author_links = ArticleAuthorLinkRepository(db)
        self._sync_runs = ArticleSyncRunRepository(db)
        self._sync_events = ArticleSyncEventRepository(db)
        # Files stored since the last commit, whose parses are still to be asked for.
        self._to_parse: list[ArticleFile] = []
        self._queue_away = False

    async def create_sync_run(
        self,
        *,
        project_id: UUID,
        collection_key: str | None,
        search: ImportSearch | None = None,
        retry_of: ArticleSyncRun | None = None,
    ) -> ArticleSyncRun:
        """A ``pending`` run; flush only.

        ``search`` is what the user names, checked here. ``retry_of`` is the source run of a
        retry: its search is kept even when it was withdrawn since, and the new run says that it
        brings that run's failed items and does not read the collection.
        """
        search_run_id = retry_of.search_run_id if retry_of else None
        if search is not None:
            search_run_id = await logged_search_id(
                self.db, project_id=project_id, user_id=self._user_uuid(), requested=search
            )
        return await self._sync_runs.create_run(
            project_id=project_id,
            requested_by_user_id=self._user_uuid(),
            source="zotero",
            source_collection_key=collection_key,
            search_run_id=search_run_id,
            failure_summary={"retry_of": str(retry_of.id)} if retry_of else None,
        )

    async def get_owned_sync_run(self, sync_run_id: UUID) -> ArticleSyncRun | None:
        return await self._sync_runs.get_owned_run(sync_run_id, self._user_uuid())

    async def import_collection(
        self,
        project_id: UUID,
        collection_key: str,
        max_items: int = 100,
        import_pdfs: bool = True,
        update_existing: bool = True,
        sync_run_id: UUID | None = None,
        predefined_items: list[dict[str, Any]] | None = None,
    ) -> ZoteroImportResult:
        """
        Import the items of a Zotero collection.

        Args:
            project_id: Project ID.
            collection_key: Collection key.
            max_items: Maximum number of items to import.
            import_pdfs: Whether to import PDFs.

        Returns:
            ZoteroImportResult with statistics.
        """
        started = time.monotonic()
        self.logger.info(
            "zotero_import_start",
            trace_id=self.trace_id,
            project_id=str(project_id),
            collection_key=collection_key,
            max_items=max_items,
            import_pdfs=import_pdfs,
        )

        run = await self._ensure_run(
            project_id=project_id, collection_key=collection_key, sync_run_id=sync_run_id
        )
        if sync_run_id is not None:
            # Locked and read again: the endpoint fails a run whose message it gave up.
            locked = await self._sync_runs.run_in_project(
                run.id, project_id=project_id, for_update=True
            )
            if locked is not None and locked.status not in LIVE_RUN_STATUSES:
                self.logger.info(
                    "zotero_import_already_over", trace_id=self.trace_id, sync_run_id=str(run.id)
                )
                await self.db.commit()  # nothing written: lets the lock go
                return ZoteroImportResult(
                    total_items=0, imported=0, failed=0, skipped=0, sync_run_id=str(sync_run_id)
                )
        run.status = "running"
        await self.db.flush()
        await self.db.commit()
        await self.db.refresh(run)

        fetched: CollectionFetch | None = None
        if predefined_items is None:
            fetched = await self._fetch_collection(collection_key, max_items)
            items = fetched.items
        else:
            # Replayed payloads never pass through the adapter, which is where
            # notes and attachments are otherwise dropped.
            items = [item for item in predefined_items if is_article_item(item)]

        initial_counts = {
            "total_received": len(items),
            "persisted": 0,
            "updated": 0,
            "skipped": 0,
            "failed": 0,
            "removed_at_source": 0,
            "reactivated": 0,
        }
        # Stored before the first item: a worker that dies later leaves it told. What an
        # earlier delivery of the run stored is written over, with nothing if need be.
        summary = self._read_summary(run, fetched)
        await self._sync_runs.update_counts(
            run,
            initial_counts,
            "running",
            failure_summary=summary if summary or run.failure_summary else None,
        )
        await self.db.commit()
        await self.db.refresh(run)

        imported = 0
        failed = 0
        skipped = 0
        updated = 0
        removed_at_source = 0
        reactivated = 0
        results: list[ZoteroImportItemResult] = []
        # Every fetched key, whether or not its item imports: a failed item is
        # still in Zotero.
        seen_keys = {str(item.get("key")) for item in items}
        out_of_time = False

        for item in items:
            if time.monotonic() - started > IMPORT_TIME_BUDGET_S:
                out_of_time = True
                break
            try:
                result = await self._process_item(
                    item=item,
                    project_id=project_id,
                    collection_key=collection_key,
                    import_pdfs=import_pdfs,
                    update_existing=update_existing,
                    sync_run_id=run.id,
                )
                results.append(result)

                if result.success:
                    if result.error == "updated":
                        updated += 1
                    elif result.error == "reactivated":
                        reactivated += 1
                    else:
                        imported += 1
                elif result.error and "already exists" in result.error:
                    skipped += 1
                else:
                    failed += 1
            except Exception as exc:
                failed += 1
                results.append(
                    ZoteroImportItemResult(
                        zotero_key=item.get("key", "unknown"),
                        title=item.get("data", {}).get("title", "Unknown"),
                        success=False,
                        error=str(exc),
                    )
                )
                self.logger.error(
                    "zotero_item_import_failed",
                    trace_id=self.trace_id,
                    zotero_key=item.get("key"),
                    error=str(exc),
                )
                await self._sync_events.create_event(
                    project_id=project_id,
                    sync_run_id=run.id,
                    zotero_item_key=item.get("key"),
                    status="failed",
                    error_code="UNEXPECTED_ERROR",
                    error_message=str(exc),
                    event_payload={"item": item},
                    source_record_id=_record_id(item.get("key")),
                )
            running_counts = {
                "total_received": len(items),
                "persisted": imported,
                "updated": updated,
                "skipped": skipped,
                "failed": failed,
                "removed_at_source": 0,
                "reactivated": reactivated,
            }
            await self._sync_runs.update_counts(run, running_counts, "running")
            await self.db.commit()
            await self._queue_parses(project_id)
            await self.db.refresh(run)

        # Removal marks every stored article absent from the read, so it needs
        # the whole collection, unedited while it was read.
        if fetched and not (fetched.truncated or fetched.failed or fetched.changed or out_of_time):
            removed_at_source = await self._mark_removed_items(
                project_id=project_id,
                collection_key=collection_key,
                seen_item_keys=seen_keys,
                sync_run_id=run.id,
            )

        self.logger.info(
            "zotero_import_complete",
            trace_id=self.trace_id,
            total_items=len(items),
            imported=imported,
            updated=updated,
            failed=failed,
            skipped=skipped,
            removed_at_source=removed_at_source,
            reactivated=reactivated,
        )

        counts = {
            "total_received": len(items),
            "persisted": imported,
            "updated": updated,
            "skipped": skipped,
            "failed": failed,
            "removed_at_source": removed_at_source,
            "reactivated": reactivated,
        }
        if out_of_time:
            error_code: ZoteroSyncErrorCode = "IMPORT_TIME_LIMIT"
            summary = {**summary, "error_code": error_code}
            summary.pop("truncated_at", None)  # fewer items came in than the limit let through

        await self._sync_runs.update_counts(
            run,
            counts,
            "failed" if failed or "error_code" in summary else "completed",
            failure_summary=summary or None,
        )
        await self.db.commit()
        await self.db.refresh(run)

        return ZoteroImportResult(
            total_items=len(items),
            imported=imported,
            failed=failed,
            skipped=skipped,
            updated=updated,
            removed_at_source=removed_at_source,
            reactivated=reactivated,
            results=results,
            sync_run_id=str(run.id),
        )

    @staticmethod
    def _read_summary(run: ArticleSyncRun, fetched: CollectionFetch | None) -> dict[str, Any]:
        """Why the read was not of the whole collection; empty when it was.

        The search report tells a complete import by it (``search/unfiled_imports.py``).
        """
        if fetched is None:  # replayed items: the collection was not read
            retry_of = (run.failure_summary or {}).get("retry_of")
            return {"retry_of": retry_of} if retry_of else {}
        summary: dict[str, Any] = {}
        if fetched.failed:
            error_code: ZoteroSyncErrorCode = "ZOTERO_PAGE_FAILED"
            summary["error_code"] = error_code
        elif fetched.truncated:
            summary["truncated_at"] = len(fetched.items)
        if fetched.changed:
            summary["changed_while_read"] = True
        return summary

    async def _fetch_collection(self, collection_key: str, max_items: int) -> CollectionFetch:
        """Read the collection's pages until it ends or ``max_items`` are held."""
        items: dict[str, dict[str, Any]] = {}
        start = 0
        total: int | None = None
        has_more = True
        failed = False
        changed = False
        while has_more and len(items) < max_items:
            try:
                page = await self._zotero.fetch_items(
                    collection_key=collection_key, limit=ZOTERO_PAGE_SIZE, start=start
                )
            except Exception as exc:
                self.logger.error(
                    "zotero_page_fetch_failed",
                    trace_id=self.trace_id,
                    collection_key=collection_key,
                    start=start,
                    error=str(exc),
                )
                failed = True
                break
            if start and page.get("total_results") != total:
                changed = True
            total = page.get("total_results")
            for item in page.get("items", []):
                items.setdefault(str(item.get("key")), item)
            has_more = bool(page.get("has_more"))
            # Zotero counts raw entries, notes included, not the items returned.
            start += ZOTERO_PAGE_SIZE

        return CollectionFetch(
            items=list(items.values())[:max_items],
            truncated=len(items) > max_items or (not failed and has_more),
            failed=failed,
            changed=changed,
        )

    async def retry_failed_items(
        self,
        *,
        project_id: UUID,
        source_run_id: UUID,
        target_run_id: UUID | None = None,
        limit: int = 100,
    ) -> tuple[ArticleSyncRun, ZoteroImportResult]:
        source_run = await self._sync_runs.get_owned_run(source_run_id, self._user_uuid())
        if not source_run:
            raise ValueError("Sync run not found")

        failed_events = await self._sync_events.list_failed_by_run(source_run_id, limit=limit)
        if not failed_events:
            raise ValueError("Original sync run has no failed items")

        if target_run_id:
            retry_run = await self._ensure_run(
                project_id=project_id,
                collection_key=source_run.source_collection_key or "",
                sync_run_id=target_run_id,
            )
        else:
            retry_run = await self.create_sync_run(
                project_id=project_id,
                collection_key=source_run.source_collection_key,
                retry_of=source_run,
            )
        predefined_items = [
            (event.event_payload or {}).get("item")
            for event in failed_events
            if (event.event_payload or {}).get("item")
        ]
        result = await self.import_collection(
            project_id=project_id,
            collection_key=source_run.source_collection_key or "",
            max_items=len(predefined_items),
            import_pdfs=True,
            update_existing=True,
            sync_run_id=retry_run.id,
            predefined_items=predefined_items,
        )
        return retry_run, result

    async def _process_item(
        self,
        item: dict[str, Any],
        project_id: UUID,
        collection_key: str,
        import_pdfs: bool,
        update_existing: bool,
        sync_run_id: UUID,
    ) -> ZoteroImportItemResult:
        """Process one Zotero item."""
        zotero_key = item.get("key", "")
        data = item.get("data", {})
        title = data.get("title") or "Untitled"

        normalized = normalize_zotero_item(item=item, collection_key=collection_key)
        existing = await self._articles.get_by_canonical_identity(
            project_id=project_id,
            zotero_item_key=normalized.canonical_identity.get("zotero_item_key"),
            doi=normalized.canonical_identity.get("doi"),
        )
        if existing and not update_existing:
            await self._sync_events.create_event(
                project_id=project_id,
                sync_run_id=sync_run_id,
                zotero_item_key=zotero_key,
                article_id=existing.id,
                status="skipped",
                authority_rule_applied="source_parity_wins",
                event_payload={"item": item},
                source_record_id=_record_id(zotero_key),
            )
            return ZoteroImportItemResult(
                zotero_key=zotero_key,
                title=title,
                success=False,
                article_id=str(existing.id),
                error="Article already exists",
            )

        payload = normalized.article_fields
        if existing:
            payload["sync_state"] = "active"
        saved_article, created = await self._articles.upsert_by_canonical_identity(
            project_id=project_id,
            payload=payload,
            canonical_identity=normalized.canonical_identity,
        )
        if existing and existing.sync_state == "removed_at_source":
            await self._articles.mark_reactivated(saved_article)

        pdf_imported = False
        if import_pdfs:
            pdf_imported = await self._import_pdf(
                article_id=saved_article.id,
                project_id=project_id,
                zotero_key=zotero_key,
            )

        await self._sync_author_links(saved_article.id, normalized.creator_rows)
        status = "success" if created else "updated"
        if existing and existing.sync_state == "removed_at_source":
            status = "reactivated"
        await self._sync_events.create_event(
            project_id=project_id,
            sync_run_id=sync_run_id,
            zotero_item_key=zotero_key,
            article_id=saved_article.id,
            status=status,
            authority_rule_applied="source_parity_wins+local_enrichment_wins",
            event_payload={"item": item},
            source_record_id=_record_id(zotero_key),
        )

        return ZoteroImportItemResult(
            zotero_key=zotero_key,
            title=title,
            success=True,
            article_id=str(saved_article.id),
            pdf_imported=pdf_imported,
            error=status if status in {"updated", "reactivated"} else None,
        )

    async def _import_pdf(
        self,
        article_id: UUID,
        project_id: UUID,
        zotero_key: str,
    ) -> bool:
        """Import the first available PDF for the item."""
        try:
            attachments_result = await self._zotero.fetch_attachments(zotero_key)
            attachments = attachments_result.get("attachments", [])

            pdf_attachments = [
                attachment
                for attachment in attachments
                if attachment.get("data", {}).get("contentType") == "application/pdf"
            ]
            if not pdf_attachments:
                return False

            attachment = pdf_attachments[0]
            attachment_key = attachment.get("key")
            if not attachment_key:
                return False

            # Re-sync idempotency: the key is no longer the filename, so ask the rows that
            # recorded it (legacy rows keyed by filename carry the same original_filename).
            stored_names = {
                f.original_filename
                for f in await self._article_files.list_for_article_ordered(article_id)
            }
            # Asked before the download too, so a restarted import reaches the rest.
            known_name = attachment.get("data", {}).get("filename")
            if known_name and known_name in stored_names:
                return False

            download_result = await self._zotero.download_attachment(attachment_key)
            pdf_bytes = base64.b64decode(download_result["base64"])
            if not starts_as_pdf(pdf_bytes):  # often the sign-in page of a publisher
                self.logger.info(
                    "zotero_attachment_not_a_pdf",
                    trace_id=self.trace_id,
                    article_id=str(article_id),
                )
                return False

            # Rows from before the attachment's name was stored hold the header's one.
            header_name = download_result.get("filename")
            if header_name in stored_names:
                return False
            filename = known_name or header_name
            storage_key = build_article_object_key(project_id, article_id, filename)
            await self.storage.upload(
                bucket="articles",
                path=storage_key,
                data=pdf_bytes,
                content_type=download_result.get("content_type", "application/pdf"),
            )

            article_file = ArticleFile(
                project_id=project_id,
                article_id=article_id,
                file_type=download_result.get("content_type", "application/pdf"),
                storage_key=storage_key,
                original_filename=filename,
                bytes=len(pdf_bytes),
                file_role="MAIN",
            )

            if self._queue_away:
                mark_parse_not_queued(article_file)
            await self._article_files.create(article_file)
            if not self._queue_away:
                self._to_parse.append(article_file)
            return True
        except Exception as exc:
            self.logger.warning(
                "zotero_pdf_import_failed",
                trace_id=self.trace_id,
                article_id=str(article_id),
                zotero_key=zotero_key,
                error=str(exc),
            )
            return False

    async def _queue_parses(self, project_id: UUID) -> None:
        """Ask for the parses of the files just committed: the worker must find their rows.

        Never raises: a PDF is stored whatever the queue does. Each publish to a queue that is
        away waits for many seconds, so after the first one that fails the run asks no more:
        its later files are stored as ``parse_failed``, and a person can ask for them again.
        """
        files, self._to_parse = self._to_parse, []
        for article_file in files:
            try:
                queued = await ArticleFileService(self.db).queue_parse(
                    article_file,
                    project_id=project_id,
                    user_id=self.user_id,
                    trace_id=self.trace_id,
                )
            except Exception as exc:  # its article may have been deleted during the wait
                self.logger.warning(
                    "zotero_pdf_parse_not_marked", trace_id=self.trace_id, error=str(exc)
                )
                await self.db.rollback()
                queued = False
            self._queue_away = self._queue_away or not queued

    async def _sync_author_links(
        self, article_id: UUID, creator_rows: list[dict[str, Any]]
    ) -> None:
        links: list[ArticleAuthorLink] = []
        seen_link_keys: set[tuple[UUID, str]] = set()
        author_cache: dict[str, Any] = {}
        for row in creator_rows:
            display_name = row["display_name"]
            creator_type = row.get("creator_type") or "author"
            raw_creator = row.get("raw") if isinstance(row.get("raw"), dict) else {}
            cache_key = self._canonical_creator_key(display_name, creator_type, raw_creator)
            author = author_cache.get(cache_key)
            if author is None:
                author = await self._authors.get_or_create(
                    display_name,
                    source_hint={"creator_type": creator_type},
                )
                author_cache[cache_key] = author
            link_key = (author.id, creator_type)
            if link_key in seen_link_keys:
                continue
            seen_link_keys.add(link_key)
            links.append(
                ArticleAuthorLink(
                    article_id=article_id,
                    author_id=author.id,
                    author_order=len(links),
                    creator_type=creator_type,
                    raw_creator_payload=row.get("raw"),
                )
            )
        await self._author_links.replace_article_links(article_id, links)

    def _canonical_creator_key(
        self,
        display_name: str,
        creator_type: str,
        raw_creator: dict[str, Any],
    ) -> str:
        """
        Canonical key inspired by Zotero creator modes:
        - two-field personal names (firstName/lastName) => normalized family+given key
        - one-field names (institutions/unknown) => normalized literal key
        """
        first_name = str(raw_creator.get("firstName") or "").strip().lower()
        last_name = str(raw_creator.get("lastName") or "").strip().lower()
        field_mode = raw_creator.get("fieldMode")

        if first_name or last_name:
            return f"{creator_type}|person|{last_name}|{first_name}"

        normalized_display = " ".join(display_name.strip().lower().split())
        if field_mode == 1:
            return f"{creator_type}|onefield|{normalized_display}"

        if "," in normalized_display:
            left, right = [part.strip() for part in normalized_display.split(",", 1)]
            if left and right:
                return f"{creator_type}|person|{left}|{right}"

        tokens = normalized_display.split(" ")
        if len(tokens) == 2 and all(tokens):
            return f"{creator_type}|person|{tokens[1]}|{tokens[0]}"

        return f"{creator_type}|onefield|{normalized_display}"

    async def _mark_removed_items(
        self,
        *,
        project_id: UUID,
        collection_key: str,
        seen_item_keys: set[str],
        sync_run_id: UUID,
    ) -> int:
        removed_count = 0
        candidates = await self._articles.get_zotero_project_articles(project_id, collection_key)
        for article in candidates:
            if not article.zotero_item_key:
                continue
            if article.zotero_item_key in seen_item_keys:
                continue
            await self._articles.mark_removed_at_source(article)
            removed_count += 1
            await self._sync_events.create_event(
                project_id=project_id,
                sync_run_id=sync_run_id,
                zotero_item_key=article.zotero_item_key,
                article_id=article.id,
                status="removed_at_source",
                authority_rule_applied="source_parity_wins",
            )
        return removed_count

    async def _ensure_run(
        self,
        *,
        project_id: UUID,
        collection_key: str,
        sync_run_id: UUID | None,
    ) -> ArticleSyncRun:
        if sync_run_id:
            run = await self._sync_runs.get_by_id(sync_run_id)
            if run:
                return run
        return await self.create_sync_run(project_id=project_id, collection_key=collection_key)

    async def get_sync_status(self, sync_run_id: UUID) -> ArticleSyncRun | None:
        return await self.get_owned_sync_run(sync_run_id)

    async def get_sync_item_results(
        self,
        *,
        sync_run_id: UUID,
        status_filter: str | None,
        offset: int,
        limit: int,
    ) -> tuple[list[Any], int]:
        return await self._sync_events.list_run_events(
            sync_run_id=sync_run_id,
            status_filter=status_filter,
            offset=offset,
            limit=limit,
        )

    def _user_uuid(self) -> UUID:
        try:
            return UUID(self.user_id)
        except ValueError:
            return uuid5(NAMESPACE_DNS, self.user_id)
