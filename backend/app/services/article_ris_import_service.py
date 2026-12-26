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
its neighbours down. A record without a title, with a title or raw tags over their
cap, or with a NUL in a text it is matched by is refused and reported per row. Any
other field over its cap is left out by the schema, and the answer names it.

A record the project already has is skipped and the stored row is left as it is.
The first of these that answers decides: its position in an earlier import of the
same file, its record id in the search's source (``SeenRecords``), then PMID, DOI or landing
link (``IdentityIndex``; a link needs an equal title too). Each event keeps the record's
id; one the run already has for that article is ``duplicate_in_request``. When the source
numbers its records otherwise than the file's earlier events do, those get the new ids too.

Earlier versions joined records by an equal link alone, and so lost studies. An event that
may be such a join is judged again when its record comes back: a refused one gives the record
an article of its own, and the event goes with it, so the record is still counted once.
"""

from __future__ import annotations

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
)
from app.repositories.record_id_repository import TITLES_COMPARED, FileEvent, RecordIdRepository
from app.schemas.article_import import (
    FAILURE_TITLE_LENGTH,
    RisArticleRecord,
    RisImportFailure,
    RisImportFailureReason,
    RisImportLeftOut,
    RisImportRequest,
    RisImportResult,
)
from app.schemas.search_run import SearchRunRef
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_source_normalization import http_url
from app.services.queued_import_service import IMPORT_LOCK
from app.services.search.record_ids import (
    IdentityIndex,
    SeenRecords,
    has_another_number,
    id_bases,
    identity,
    ids_to_look_up,
    known_titles,
    new_article,
    record_id,
    title_key,
)
from app.services.search.runs import owned_search_run, search_for_file

logger = get_logger(__name__)

_SOURCE = "ris"
#: In ``failure_summary``: the ``import_id`` that made the run's search, while that import is
#: the one going on in the run.
_MADE_BY = "search_made_by"
_NOT_DUMPED = {"title", "pmid", "doi", "url_landing", "url_pdf", "ris_fields"}


def _has_nul(record: RisArticleRecord) -> bool:
    """A NUL in a text the record is matched by would fail the whole batch's SELECT."""
    return any("\x00" in (value or "") for value in (record.pmid, record.doi, record.url_landing))


@dataclass(frozen=True, slots=True)
class _Row:
    position: int  # in the file
    record: RisArticleRecord
    base: str  # its record id, before any suffix


@dataclass(frozen=True, slots=True)
class _Batch:
    run: ArticleSyncRun
    source: str
    label: str
    rows: list[_Row]  # those to write
    file_events: list[FileEvent]  # what the imports of the file have at the batch's positions
    renumbered: list[tuple[_Row, FileEvent]]  # those whose id is not the source's
    joined: dict[int, UUID]  # by position, the article of a row that this run wrote already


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
    renumbered: set[UUID]  # the events that get a new id whatever article they are of
    moves: dict[UUID, tuple[UUID, str | None]]  # by event: its record's article, and a new id

    def find(self, row: _Row) -> UUID | None:
        return self.seen.find(row.position, row.record, row.base) or self.index.find(row.record)

    def record(self, row: _Row, outcome: RowOutcome) -> None:
        """Give a written row its record id, and let the rows after it match its article."""
        if outcome.article_id is None:
            return
        released = self.seen.release(row.position, row.record, row.base, outcome.article_id)
        outcome.record_id, repeated = self.seen.store(
            row.position, row.record, row.base, outcome.article_id
        )
        if repeated:
            outcome.status = "duplicate_in_request"
        for event_id, had_the_id in released.items():
            renames = had_the_id or event_id in self.renumbered
            self.moves[event_id] = (outcome.article_id, outcome.record_id if renames else None)
        if outcome.status == "inserted":
            self.index.add(new_article(outcome.article_id, row.record))
        else:
            self.index.learn(outcome.article_id, title_key(row.record.title))


def _decide(project_id: UUID, row: _Row, known: _Known) -> tuple[RowOutcome, Article | None]:
    """What becomes of one record, and the article to insert when it is new."""
    record = row.record
    if record.refused_fields:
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


def _stays(batch: _Batch, row: _Row, known: _Known) -> bool:
    """Whether this run joined the row already, and rightly."""
    joined = batch.joined.get(row.position)
    return joined is not None and known.find(row) == joined


def _set_event(event: ArticleSyncEvent, row: _Row, outcome: RowOutcome) -> None:
    payload: dict[str, object] = {"position": row.position}
    fields = row.record.left_out_fields if outcome.status == "inserted" else []
    if outcome.status == "failed" or fields:
        payload["title"] = row.record.title.replace("\x00", "").strip()[:FAILURE_TITLE_LENGTH]
    if fields:
        payload["left_out"] = fields
    if outcome.status == "failed":
        payload["fields"] = row.record.refused_fields
    else:
        payload["title_key"] = title_key(row.record.title)
        if outcome.status != "inserted":
            payload[TITLES_COMPARED] = True
    event.status = outcome.status
    event.article_id = outcome.article_id
    event.source_record_id = outcome.record_id
    event.error_code = outcome.reason
    event.event_payload = payload
    event.processed_at = datetime.now(UTC)


def _is_written(event: ArticleSyncEvent | None, record: RisArticleRecord) -> bool:
    """False too when the article of a written record was deleted since, and for a record
    refused by an earlier version for a field that is now left out."""
    if event is None:
        return False
    if event.error_code == "FIELD_TOO_LONG" and not record.refused_fields:
        return False
    return event.status == "failed" or event.article_id is not None


def _result(
    run: ArticleSyncRun, events: dict[int, ArticleSyncEvent], search: SearchRun | None
) -> RisImportResult:
    statuses = [event.status for event in events.values()]
    return RisImportResult(
        sync_run_id=run.id,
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
        left_out=[
            RisImportLeftOut(
                index=position,
                title=(event.event_payload or {}).get("title", ""),
                fields=(event.event_payload or {})["left_out"],
            )
            for position, event in sorted(events.items())
            if "left_out" in (event.event_payload or {})
        ],
        search=None
        if search is None
        else SearchRunRef.model_validate(search, from_attributes=True),
        search_existed=search is not None and _MADE_BY not in (run.failure_summary or {}),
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
        await take_advisory_xact_lock(self.db, project_id, IMPORT_LOCK)
        run = await self._run_of(project_id, requester_id, body)
        first, last = body.first_index, body.first_index + len(body.records) - 1
        if last >= run.total_received:
            raise ValidationError("The batch goes past the end of the file", field="first_index")

        search, summary = await self._search_of(run, requester_id, body)
        source, label = _SOURCE, ""
        if search is not None:
            source, label = search.source, search.source_label or ""

        events = await self._events.events_by_position(run.id, first=first, last=last)
        rows = {
            position: _Row(position, record, record_id(record, source))
            for position, record in enumerate(body.records, start=first)
        }
        file_events: list[FileEvent] = []
        if run.file_sha256 is not None:
            file_events = await self._record_ids.file_events(
                project_id=project_id,
                sha256=run.file_sha256,
                total=run.total_received,
                first=first,
                last=last,
            )
        joined = {
            one.position: one.article.id
            for one in file_events
            if one.sync_run_id == run.id and one.is_doubtful
        }
        pending = [
            row
            for row in rows.values()
            if row.position in joined or not _is_written(events.get(row.position), row.record)
        ]
        renumbered = [
            (rows[one.position], one)
            for one in file_events
            if one.search_run_id == run.search_run_id
            and has_another_number(one.record_id, rows[one.position].base)
        ]
        outcomes = await self._write(
            _Batch(run, source, label, pending, file_events, renumbered, joined)
        )
        new: list[ArticleSyncEvent] = []
        for row, outcome in zip(pending, outcomes, strict=True):
            if outcome is None:
                continue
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
            failure_summary=summary,
        )
        result = _result(run, events, search)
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
    ) -> tuple[SearchRun | None, dict[str, object] | None]:
        """The run's search. Only the batch that names the file can give it one.

        With it, from that batch, the run's summary to store: it notes whether its import
        made the search, for the answer to it and to the later batches.
        """
        if body.file is not None:
            search, made = await search_for_file(
                self.db,
                project_id=run.project_id,
                user_id=requester_id,
                run=run,
                requested=body.search,
            )
            summary = dict(run.failure_summary or {})
            if made:
                summary[_MADE_BY] = str(body.file.import_id)
            elif summary.get(_MADE_BY) != str(body.file.import_id):
                summary.pop(_MADE_BY, None)
            return search, summary
        if run.search_run_id is None:
            return None, None
        return await owned_search_run(self.db, run.project_id, run.search_run_id), None

    async def _write(self, batch: _Batch) -> list[RowOutcome | None]:
        """One outcome per row, none where this run's join stays as it is.

        The new articles are flushed, not committed.
        """
        if not batch.rows and not batch.renumbered:
            return []
        project_id = batch.run.project_id
        known = await self._known(batch)
        await self._record_ids.rename(
            project_id,
            {
                one.event_id: known.seen.renumber(
                    row.record,
                    row.base,
                    one.article.id,
                    in_this_run=one.sync_run_id == batch.run.id,
                )
                for row, one in batch.renumbered
                if known.seen.confirms(one, row.record)
            },
        )
        outcomes: list[RowOutcome | None] = []
        new: list[Article] = []
        for row in batch.rows:
            if _stays(batch, row, known):
                outcomes.append(None)
                continue
            outcome, article = _decide(project_id, row, known)
            known.record(row, outcome)
            outcomes.append(outcome)
            if article is not None:
                new.append(article)
        try:
            async with self.db.begin_nested():
                self.db.add_all(new)
                await self.db.flush()
        except SQLAlchemyError:
            logger.warning("ris_import_batch_retried", project_id=str(project_id), exc_info=True)
            outcomes, known = await self._write_row_by_row(batch)
        own = {one.event_id for one in batch.file_events if one.sync_run_id == batch.run.id}
        await self._record_ids.give_to(
            project_id, {event: to for event, to in known.moves.items() if event not in own}
        )
        return outcomes

    async def _write_row_by_row(self, batch: _Batch) -> tuple[list[RowOutcome | None], _Known]:
        """A row is recorded only once its article is stored, so a repeat of a refused
        row is not matched to an article that does not exist, nor kept from its id."""
        project_id = batch.run.project_id
        known = await self._known(batch)
        outcomes: list[RowOutcome | None] = []
        for row in batch.rows:
            if _stays(batch, row, known):
                outcomes.append(None)
                continue
            outcome, article = _decide(project_id, row, known)
            if article is not None:
                try:
                    async with self.db.begin_nested():
                        await self._articles.create(article)
                except SQLAlchemyError:
                    logger.warning(
                        "ris_import_row_failed", project_id=str(project_id), exc_info=True
                    )
                    outcome = RowOutcome("failed", None, "INSERT_FAILED")
            known.record(row, outcome)
            outcomes.append(outcome)
        return outcomes, known

    async def _known(self, batch: _Batch) -> _Known:
        """Four reads at most, whatever the size of the batch."""
        run = batch.run
        rows = [*batch.rows, *(row for row, _ in batch.renumbered)]
        in_run = await self._record_ids.in_run(
            run.id, {base for row in rows for base in id_bases(row.record, row.base)}
        )
        held = await self._record_ids.held(
            project_id=run.project_id,
            source=batch.source,
            label=batch.label,
            bases=ids_to_look_up([(row.position, row.record, row.base) for row in rows], in_run),
        )
        keys = [identity(row.record) for row in batch.rows if not _has_nul(row.record)]
        matched = await self._articles.sharing_an_identifier(
            run.project_id,
            pmids={pmid for pmid, _, _ in keys if pmid},
            dois={doi for _, doi, _ in keys if doi},
            urls={url for _, _, url in keys if url},
        )
        # Only a link and a doubtful join ask for an article's titles.
        in_doubt = {article.id for article in matched if article.url_landing}
        in_doubt |= {one.article.id for one in batch.file_events if one.is_doubtful}
        in_doubt |= {one.article.id for one in held if one.is_doubtful}
        titles = known_titles(
            [
                *matched,
                *(one.article for one in batch.file_events),
                *(one.article for one in held),
            ],
            await self._record_ids.kept_titles(run.project_id, in_doubt),
        )
        seen = SeenRecords(
            file_events=batch.file_events,
            held=held,
            in_run=in_run,
            matched=matched,
            titles=titles,
        )
        renumbered = {one.event_id for _, one in batch.renumbered}
        return _Known(seen, IdentityIndex(matched, titles), renumbered, {})
