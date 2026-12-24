"""RIS import through the canonical article path.

The browser parses the file and sends it in batches; this service writes the
records and keeps one ``article_sync_runs`` row per file, with one event per
record at its position in the file. A batch is one transaction. A position that
already has its event is not written again, so a batch is safe to send again
after a lost answer, and the answer is built from the events. A record whose
article was deleted since counts as not written.

Per project it serializes with the PubMed import's advisory lock (so neither
writer can pass the dedupe check for the same identity while the other is
inserting), then locks the run row, reads the identities of the whole batch once
and inserts the new records with one flush. When the database refuses that
flush, the records are written one savepoint each, so a refused row never takes
its neighbours down. A record with a field over its cap (flagged by the schema,
never truncated), without a title or with a NUL in a text it is matched by is
reported per row.

A record the project already has is skipped and the stored row is left as it is.
The first of these that answers decides: its position in an earlier import of the
same file, its record id in the search's source (``SeenRecords``), then PMID, DOI or landing URL
(``IdentityIndex``, the order of the PubMed lookup). Each event keeps the record's
id; one the run already has for that article is ``duplicate_in_request``.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError, ValidationError
from app.core.logging import get_logger
from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import (
    ArticleRepository,
    ArticleSyncEventRepository,
    ArticleSyncRunRepository,
    IdentityIndex,
    StoredArticle,
)
from app.repositories.record_id_repository import RecordIdRepository
from app.schemas.article_import import (
    FAILURE_TITLE_LENGTH,
    RisArticleRecord,
    RisImportFailure,
    RisImportFailureReason,
    RisImportRequest,
    RisImportResult,
)
from app.schemas.search_run import SearchRunRef
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_source_normalization import http_url
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK
from app.services.search.record_ids import (
    SeenRecords,
    id_bases,
    identity,
    ids_to_look_up,
    record_id,
    title_key,
)
from app.services.search.runs import owned_search_run, search_for_file

logger = get_logger(__name__)

_SOURCE = "ris"
_NOT_DUMPED = {"title", "pmid", "doi", "url_landing", "url_pdf", "ris_fields"}


def _has_nul(record: RisArticleRecord) -> bool:
    """A NUL in a text the record is matched by would fail the whole batch's SELECT."""
    return any("\x00" in (value or "") for value in (record.pmid, record.doi, record.url_landing))


@dataclass(frozen=True, slots=True)
class _Row:
    position: int  # in the file
    record: RisArticleRecord
    base: str  # its record id, before any suffix


@dataclass(slots=True)
class RowOutcome:
    status: Literal["inserted", "skipped", "duplicate_in_request", "failed"]
    article_id: UUID | None  # the new or the matched article
    reason: RisImportFailureReason | None = None  # only when failed
    record_id: str | None = None  # none when failed


@dataclass(slots=True)
class _Known:
    """What the project has, for one batch; ``record`` keeps it up to date."""

    seen: SeenRecords
    index: IdentityIndex

    def find(self, row: _Row) -> UUID | None:
        pmid, doi, url = identity(row.record)
        return self.seen.find(row.position, row.record, row.base) or self.index.find(
            pmid=pmid, doi=doi, url_landing=url
        )

    def record(self, row: _Row, outcome: RowOutcome) -> None:
        """Give a written row its record id, and let the rows after it match its article."""
        if outcome.article_id is None:
            return
        outcome.record_id, repeated = self.seen.store(
            row.position, row.record, row.base, outcome.article_id
        )
        if repeated:
            outcome.status = "duplicate_in_request"
        if outcome.status == "inserted":
            pmid, doi, url = identity(row.record)
            self.index.add(outcome.article_id, pmid=pmid, doi=doi, url_landing=url)


def _decide(project_id: UUID, row: _Row, known: _Known) -> tuple[RowOutcome, Article | None]:
    """What becomes of one record, and the article to insert when it is new."""
    record = row.record
    if record.over_cap_fields:
        return RowOutcome("failed", None, "FIELD_TOO_LONG"), None
    title = record.title.strip()
    if not title:
        return RowOutcome("failed", None, "MISSING_TITLE"), None
    if _has_nul(record):
        return RowOutcome("failed", None, "INSERT_FAILED"), None
    match = known.find(row)
    if match is not None:
        return RowOutcome("skipped", match), None
    pmid, doi, url = identity(record)
    article = Article(
        id=uuid4(),
        project_id=project_id,
        title=title,
        pmid=pmid,
        doi=doi,
        url_landing=url,
        url_pdf=http_url(record.url_pdf),
        ingestion_source="RIS",
        source_payload={"ris_fields": record.ris_fields},
        **record.model_dump(exclude=_NOT_DUMPED),
    )
    return RowOutcome("inserted", article.id), article


def _set_event(event: ArticleSyncEvent, row: _Row, outcome: RowOutcome) -> None:
    payload: dict[str, object] = {"position": row.position}
    if outcome.status == "failed":
        payload["title"] = row.record.title.replace("\x00", "").strip()[:FAILURE_TITLE_LENGTH]
        payload["fields"] = row.record.over_cap_fields
    else:
        payload["title_key"] = title_key(row.record.title)
    event.status = outcome.status
    event.article_id = outcome.article_id
    event.source_record_id = outcome.record_id
    event.error_code = outcome.reason
    event.event_payload = payload
    event.processed_at = datetime.now(UTC)


def _is_written(event: ArticleSyncEvent | None) -> bool:
    """False too when the article of a written record was deleted since."""
    return event is not None and (event.status == "failed" or event.article_id is not None)


def _fill_file_columns(run: ArticleSyncRun) -> None:
    """A run the old code opened has its file's name and hash in the JSON only."""
    file = (run.failure_summary or {}).get("file") or {}
    if run.file_sha256 is None and "sha256" in file:
        run.file_name, run.file_sha256 = file.get("name"), file["sha256"]


def _result(
    sync_run_id: UUID, events: dict[int, ArticleSyncEvent], search: SearchRun | None
) -> RisImportResult:
    statuses = [event.status for event in events.values()]
    return RisImportResult(
        sync_run_id=sync_run_id,
        created=statuses.count("inserted"),
        skipped=statuses.count("skipped") + statuses.count("duplicate_in_request"),
        failed=[
            RisImportFailure.model_validate(
                {
                    "index": position,
                    "title": (event.event_payload or {}).get("title", ""),
                    "reason": event.error_code,
                    "fields": (event.event_payload or {}).get("fields", []),
                }
            )
            for position, event in sorted(events.items())
            if event.status == "failed"
        ],
        search=None
        if search is None
        else SearchRunRef.model_validate(search, from_attributes=True),
    )


class ArticleRisImportService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._articles = ArticleRepository(db)
        self._runs = ArticleSyncRunRepository(db)
        self._events = ArticleSyncEventRepository(db)
        self._record_ids = RecordIdRepository(db)

    async def import_batch(
        self, project_id: UUID, requester_id: UUID, body: RisImportRequest
    ) -> RisImportResult:
        """Write the batch's records that are not written yet, in one transaction."""
        await take_advisory_xact_lock(self.db, project_id, PUBMED_IMPORT_LOCK)
        run = await self._run_of(project_id, requester_id, body)
        first, last = body.first_index, body.first_index + len(body.records) - 1
        if last >= run.total_received:
            raise ValidationError("The batch goes past the end of the file", field="first_index")

        search = await self._search_of(run, requester_id, body)
        source, label = _SOURCE, ""
        if search is not None:
            source, label = search.source, search.source_label or ""

        events = await self._events.events_by_position(run.id, first=first, last=last)
        pending = [
            _Row(position, record, record_id(record, source))
            for position, record in enumerate(body.records, start=first)
            if not _is_written(events.get(position))
        ]
        outcomes = await self._write(run, pending, source, label)
        new: list[ArticleSyncEvent] = []
        for row, outcome in zip(pending, outcomes, strict=True):
            event = events.get(row.position)
            if event is None:
                event = ArticleSyncEvent(project_id=project_id, sync_run_id=run.id)
                events[row.position] = event
                new.append(event)
            _set_event(event, row, outcome)
        # Flushes the events updated in place too: the app's sessions do not autoflush.
        await self._events.add_events(new)

        counts = await self._events.status_counts(run.id)
        await self._runs.update_counts(
            run,
            {
                "persisted": counts.get("inserted", 0),
                "skipped": counts.get("skipped", 0) + counts.get("duplicate_in_request", 0),
                "failed": counts.get("failed", 0),
            },
            "completed" if sum(counts.values()) >= run.total_received else "running",
        )
        result = _result(run.id, events, search)
        await self.db.commit()
        return result

    async def _run_of(
        self, project_id: UUID, requester_id: UUID, body: RisImportRequest
    ) -> ArticleSyncRun:
        """The batch's run, row-locked: the one it names, the one its file goes on in, or a new one."""
        file = body.file
        sync_run_id = body.sync_run_id
        if file is not None:
            sync_run_id = await self._runs.resumable_file_run(
                project_id=project_id,
                requested_by=requester_id,
                source=_SOURCE,
                import_id=file.import_id,
                sha256=file.sha256,
                total=file.total_records,
            )
        if sync_run_id is not None:
            run = await self._runs.run_in_project(
                sync_run_id,
                project_id=project_id,
                requested_by=requester_id,
                source=_SOURCE,
                for_update=True,
            )
            if run is not None:
                _fill_file_columns(run)
                return run
        if file is None:
            raise NotFoundError(resource="sync_run", resource_id=str(body.sync_run_id))
        run = await self._runs.create_run(
            project_id=project_id,
            requested_by_user_id=requester_id,
            source=_SOURCE,
            source_collection_key=None,
            file_name=file.name,
            file_sha256=file.sha256,
        )
        return await self._runs.update_counts(
            run,
            {"total_received": file.total_records},
            "running",
            failure_summary={"file": file.model_dump(mode="json", include={"import_id"})},
        )

    async def _search_of(
        self, run: ArticleSyncRun, requester_id: UUID, body: RisImportRequest
    ) -> SearchRun | None:
        """The run's search. Only the batch that names the file can give it one."""
        if body.file is not None:
            return await search_for_file(
                self.db,
                project_id=run.project_id,
                user_id=requester_id,
                run=run,
                requested=body.search,
            )
        if run.search_run_id is None:
            return None
        return await owned_search_run(self.db, run.project_id, run.search_run_id)

    async def _write(
        self, run: ArticleSyncRun, rows: Sequence[_Row], source: str, label: str
    ) -> list[RowOutcome]:
        """One outcome per row; the new articles are flushed, not committed."""
        if not rows:
            return []
        known = await self._known(run, rows, source, label)
        outcomes: list[RowOutcome] = []
        new: list[Article] = []
        for row in rows:
            outcome, article = _decide(run.project_id, row, known)
            known.record(row, outcome)
            outcomes.append(outcome)
            if article is not None:
                new.append(article)
        try:
            async with self.db.begin_nested():
                self.db.add_all(new)
                await self.db.flush()
        except SQLAlchemyError:
            logger.warning(
                "ris_import_batch_retried", project_id=str(run.project_id), exc_info=True
            )
            return await self._write_row_by_row(run, rows, source, label)
        return outcomes

    async def _write_row_by_row(
        self, run: ArticleSyncRun, rows: Sequence[_Row], source: str, label: str
    ) -> list[RowOutcome]:
        """A row is recorded only once its article is stored, so a repeat of a refused
        row is not matched to an article that does not exist, nor kept from its id."""
        known = await self._known(run, rows, source, label)
        outcomes: list[RowOutcome] = []
        for row in rows:
            outcome, article = _decide(run.project_id, row, known)
            if article is not None:
                try:
                    async with self.db.begin_nested():
                        await self._articles.create(article)
                except SQLAlchemyError:
                    logger.warning(
                        "ris_import_row_failed", project_id=str(run.project_id), exc_info=True
                    )
                    outcome = RowOutcome("failed", None, "INSERT_FAILED")
            known.record(row, outcome)
            outcomes.append(outcome)
        return outcomes

    async def _known(
        self, run: ArticleSyncRun, rows: Sequence[_Row], source: str, label: str
    ) -> _Known:
        """Four reads, whatever the size of the batch."""
        by_position: dict[int, StoredArticle] = {}
        if run.file_sha256 is not None:
            by_position = await self._record_ids.articles_by_position(
                project_id=run.project_id,
                sha256=run.file_sha256,
                total=run.total_received,
                except_run=run.id,
                first=rows[0].position,
                last=rows[-1].position,
            )
        in_run = await self._record_ids.in_run(
            run.id, {base for row in rows for base in id_bases(row.record, row.base)}
        )
        held = await self._record_ids.held(
            project_id=run.project_id,
            source=source,
            label=label,
            bases=ids_to_look_up([(row.position, row.record, row.base) for row in rows], in_run),
        )
        keys = [identity(row.record) for row in rows if not _has_nul(row.record)]
        index = await self._articles.identity_index(
            run.project_id,
            pmids={pmid for pmid, _, _ in keys if pmid},
            dois={doi for _, doi, _ in keys if doi},
            urls={url for _, _, url in keys if url},
        )
        seen = SeenRecords(
            by_position=by_position, held=held, in_run=in_run, matched=index.articles
        )
        return _Known(seen, index)
