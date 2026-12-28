"""The import loop of the channels the worker imports by id, one per source.

The endpoint writes a ``pending`` run and enqueues; the worker's
:meth:`QueuedImportService._import` fetches serial batches and writes one
``article_sync_events`` row per received id (repeats included), so a
redelivered or concurrent delivery of the same run never writes an id twice.
An id whose article has nothing left to take is recorded ``unchanged`` without
asking the source, so a re-import does no work.

A run stops as ``failed`` with an error code in ``failure_summary``: after
``MAX_CONSECUTIVE_FAILED_BATCHES`` failed fetches in a row (the channel's
``unavailable_code``), at the task's soft time limit (``IMPORT_TIME_LIMIT``),
or when it is still live ``IMPORT_RUN_STALE_AFTER`` after its creation
(``IMPORT_STALE``: written when the task starts on it or its search is retried,
derived on poll). A run given repeats says how many there, as ``repeated``.

Lock order, everywhere: the per-project advisory lock, then the run row.
:meth:`QueuedImportService.mark_failed` takes only the run row, so the two
orders never invert. Network calls happen outside every lock.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import ClassVar, Generic, TypeVar, get_args
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.article_author import ArticleSyncRun
from app.repositories.article_repository import (
    QUEUED_CHANNELS,
    ArticleRepository,
    ArticleSyncEventRepository,
    ArticleSyncRunRepository,
)
from app.schemas.common import ApiErrorCode
from app.schemas.pubmed_import import ImportRunRead
from app.schemas.search_run import ImportRunErrorCode, ImportSearch
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.search.runs import search_for_import
from app.worker import queue_health

#: Right half of the per-project advisory key that serializes the writes of an import.
IMPORT_LOCK = UUID("e2d0f3dc-4692-406e-bcaa-5df90c43fcf6")
LIVE_RUN_STATUSES = ("pending", "running")
MAX_CONSECUTIVE_FAILED_BATCHES = 3
#: Past the task's hard time limit (30 min): a run still live this long after
#: its creation was killed or never consumed.
IMPORT_RUN_STALE_AFTER = timedelta(hours=1)


def is_stale(run: ArticleSyncRun, now: datetime) -> bool:
    """Only a run a task imports: it has a time limit, a file goes on when the user does."""
    if run.source not in QUEUED_CHANNELS:
        return False
    return run.status in LIVE_RUN_STATUSES and run.created_at <= now - IMPORT_RUN_STALE_AFTER


def run_error_code(run: ArticleSyncRun) -> ImportRunErrorCode | None:
    code = (run.failure_summary or {}).get("error_code")
    return code if code in get_args(ImportRunErrorCode) else None


class ImportQueueUnavailableError(AppError):
    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.SERVICE_UNAVAILABLE.value,
            message="The import queue is unavailable. The import may not have started.",
            status_code=503,
        )


class ImportRunNotFoundError(Exception):
    """No run with that id was requested by the caller in that project."""


async def ensure_queue_ready() -> None:
    """503 when the queue does not answer."""
    if not await queue_health.queue_available():
        raise ImportQueueUnavailableError()


def run_counts(status_counts: Mapping[str, int], *, total_received: int) -> dict[str, int]:
    """Map a run's event counts by status onto its ``article_sync_runs`` counters."""
    return {
        "total_received": total_received,
        "persisted": status_counts.get("inserted", 0),
        "updated": status_counts.get("updated", 0),
        "skipped": status_counts.get("duplicate_in_request", 0),
        "failed": status_counts.get("not_found", 0) + status_counts.get("failed", 0),
    }


async def logged_search_id(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, requested: ImportSearch | None
) -> UUID | None:
    """The id of the search a new run belongs to, under the import lock; none when none is named."""
    if requested is None:
        return None
    await take_advisory_xact_lock(db, project_id, IMPORT_LOCK)
    search = await search_for_import(
        db, project_id=project_id, user_id=user_id, requested=requested
    )
    return search.id


ClientT = TypeVar("ClientT")
RecordT = TypeVar("RecordT")  # what the source answers for one id
MatchT = TypeVar("MatchT")  # what the project already has for one id


class QueuedImportService(ABC, Generic[ClientT, RecordT, MatchT]):
    #: The channel of the runs, a key of ``QUEUED_CHANNELS``.
    source: ClassVar[str]
    unavailable_code: ClassVar[ImportRunErrorCode]
    #: What ``fetch`` raises when the source fails.
    fetch_error: ClassVar[type[Exception]]

    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._articles = ArticleRepository(db)
        self._runs = ArticleSyncRunRepository(db)
        self._events = ArticleSyncEventRepository(db)

    # -- what each channel says --------------------------------------------

    @abstractmethod
    async def fetch(self, client: ClientT, ids: Sequence[str]) -> Mapping[str, RecordT]:
        """The records the source returns, by id; an id it does not know is absent."""

    @abstractmethod
    async def already_complete(self, project_id: UUID, ids: Sequence[str]) -> Mapping[str, MatchT]:
        """The ids whose article has nothing left to take: they are not asked for."""

    async def matches_under_lock(
        self, project_id: UUID, ids: Sequence[str], complete: Mapping[str, MatchT]
    ) -> Mapping[str, MatchT]:
        """What ``write_one`` is told of each id, under the lock. ``complete`` was read before."""
        del project_id, ids  # for a channel that reads them again
        return complete

    @abstractmethod
    async def write_one(
        self,
        project_id: UUID,
        sync_run_id: UUID,
        record_id: str,
        records: Mapping[str, RecordT] | None,
        *,
        repeats: int,
        match: MatchT | None,
    ) -> None:
        """The article and the events of one id; ``records`` is ``None`` when the fetch failed."""

    @abstractmethod
    def _log_fetch_failed(self, sync_run_id: UUID, ids: Sequence[str], exc: Exception) -> None: ...

    @abstractmethod
    def _log_unavailable(self, sync_run_id: UUID, failed_batches: int, exc: Exception) -> None: ...

    async def _ensure_can_start(self) -> None:
        await ensure_queue_ready()

    # -- the run -----------------------------------------------------------

    async def start(
        self, project_id: UUID, requester_id: UUID, search: ImportSearch | None = None
    ) -> UUID:
        """Write the ``pending`` run the worker will fill, and its search; flush only."""
        await self._ensure_can_start()
        run = await self._runs.create_run(
            project_id=project_id,
            requested_by_user_id=requester_id,
            source=self.source,
            source_collection_key=None,
            search_run_id=await logged_search_id(
                self.db, project_id=project_id, user_id=requester_id, requested=search
            ),
        )
        return run.id

    async def mark_failed(
        self,
        *,
        project_id: UUID,
        sync_run_id: UUID,
        error_code: ImportRunErrorCode | None = None,
        unstarted: bool = False,
    ) -> str | None:
        """Fail a live run; a missing, foreign or terminal run is left untouched, and with
        ``unstarted`` one that a task already took.

        Returns the run's status afterwards (``None`` when there is no run).
        """
        run = await self._runs.run_in_project(sync_run_id, project_id=project_id, for_update=True)
        if run is None:
            return None
        if run.status == "pending" or (run.status in LIVE_RUN_STATUSES and not unstarted):
            # What the run said of itself stays, a first reason to stop included: a Zotero run
            # tells so that a page failed before its task was given up.
            summary = (
                {"error_code": error_code, **(run.failure_summary or {})} if error_code else None
            )
            await self._runs.update_counts(run, {}, "failed", failure_summary=summary)
        return run.status

    async def get_run(
        self, *, project_id: UUID, requester_id: UUID, sync_run_id: UUID
    ) -> ImportRunRead:
        """A run of any channel: the status route reads them all through one channel's service."""
        run = await self._runs.run_in_project(
            sync_run_id, project_id=project_id, requested_by=requester_id
        )
        if run is None:
            raise ImportRunNotFoundError()
        by_status = await self._events.status_counts(run.id)
        status, error_code = run.status, run_error_code(run)
        if is_stale(run, datetime.now(UTC)):
            status, error_code = "failed", "IMPORT_STALE"
        return ImportRunRead.model_validate(
            {
                "sync_run_id": run.id,
                "source": run.source,
                "status": status,
                "total_received": run.total_received,
                "persisted": run.persisted,
                "updated": run.updated,
                "unchanged": by_status.get("unchanged", 0),
                "skipped": run.skipped,
                "failed": run.failed,
                "not_found": by_status.get("not_found", 0),
                "fetch_failed": by_status.get("failed", 0) if run.source in QUEUED_CHANNELS else 0,
                "error_code": error_code,
                "started_at": run.started_at,
                "completed_at": run.completed_at,
            }
        )

    async def _import(
        self,
        *,
        project_id: UUID,
        sync_run_id: UUID,
        ids: Sequence[str],
        client: ClientT,
        batch_size: int,
    ) -> str | None:
        """Import the run's ids; returns the run's status when it stops.

        ``None`` when the project has no run with that id. A terminal run
        (completed, or failed by the endpoint) is left as it is.
        """
        run = await self._runs.run_in_project(sync_run_id, project_id=project_id, for_update=True)
        if run is None:
            return None
        if run.status not in LIVE_RUN_STATUSES:
            return run.status
        if is_stale(run, datetime.now(UTC)):
            await self.mark_failed(
                project_id=project_id, sync_run_id=sync_run_id, error_code="IMPORT_STALE"
            )
            await self.db.commit()
            return "failed"
        distinct = list(dict.fromkeys(ids))
        repeats = Counter(ids)
        # Told before the first answer: a run that stops has events only for what it reached.
        repeated = len(ids) - len(distinct)
        await self._runs.update_counts(
            run,
            {"total_received": len(ids)},
            "running",
            failure_summary={"repeated": repeated} if repeated else None,
        )
        await self.db.commit()

        failed_in_a_row = 0
        for start in range(0, len(distinct), batch_size):
            chunk = distinct[start : start + batch_size]
            # Unlocked pre-filter: no call for ids an earlier delivery wrote.
            done = await self._events.ids_with_events(sync_run_id, chunk)
            batch = [one for one in chunk if one not in done]
            if not batch:
                continue
            # Nothing to fill: recorded ``unchanged`` without a call.
            complete = await self.already_complete(project_id, batch)
            to_fetch = [one for one in batch if one not in complete]
            records: Mapping[str, RecordT] | None = {}
            if to_fetch:
                # No transaction stays open while the source answers.
                await self.db.commit()
                try:
                    records = await self.fetch(client, to_fetch)
                    failed_in_a_row = 0
                except self.fetch_error as exc:
                    failed_in_a_row += 1
                    if failed_in_a_row >= MAX_CONSECUTIVE_FAILED_BATCHES:
                        self._log_unavailable(sync_run_id, failed_in_a_row, exc)
                        stopped = await self.mark_failed(
                            project_id=project_id,
                            sync_run_id=sync_run_id,
                            error_code=self.unavailable_code,
                        )
                        await self.db.commit()
                        return stopped
                    self._log_fetch_failed(sync_run_id, to_fetch, exc)
                    records = None

            await take_advisory_xact_lock(self.db, project_id, IMPORT_LOCK)
            run = await self._runs.run_in_project(
                sync_run_id, project_id=project_id, for_update=True
            )
            if run is None or run.status not in LIVE_RUN_STATUSES:
                stopped = run.status if run is not None else None
                await self.db.rollback()
                return stopped
            # Recomputed under the lock: a concurrent delivery may have written them.
            done = await self._events.ids_with_events(sync_run_id, batch)
            matches = await self.matches_under_lock(project_id, batch, complete)
            for one in batch:
                # Left out of the request and its match gone since: no event, so it
                # stays unanswered and can be asked for again.
                if one in done or (one not in to_fetch and one not in matches):
                    continue
                await self.write_one(
                    project_id,
                    sync_run_id,
                    one,
                    records,
                    repeats=repeats[one],
                    match=matches.get(one),
                )
            await self._save_counts(run, total_received=len(ids), status="running")
            await self.db.commit()

        run = await self._runs.run_in_project(sync_run_id, project_id=project_id, for_update=True)
        if run is None:
            return None
        if run.status in LIVE_RUN_STATUSES:
            await self._save_counts(run, total_received=len(ids), status="completed")
        final = run.status
        await self.db.commit()
        return final

    async def _write_events(
        self,
        project_id: UUID,
        sync_run_id: UUID,
        *,
        status: str,
        repeats: int,
        article_id: UUID | None,
        error_code: str | None,
        event_payload: dict[str, str],
        source_record_id: str,
    ) -> None:
        """One event for the id, plus one ``duplicate_in_request`` per repeat."""
        for index in range(repeats):
            await self._events.create_event(
                project_id=project_id,
                sync_run_id=sync_run_id,
                status=status if index == 0 else "duplicate_in_request",
                zotero_item_key=None,
                article_id=article_id,
                error_code=error_code if index == 0 else None,
                event_payload=event_payload,
                source_record_id=source_record_id,
            )

    async def _save_counts(self, run: ArticleSyncRun, *, total_received: int, status: str) -> None:
        counts = run_counts(await self._events.status_counts(run.id), total_received=total_received)
        await self._runs.update_counts(run, counts, status)
