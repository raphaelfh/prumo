"""What the searches that prumo runs share: the run quota, the import run and the retry.

A retry asks the source's import for the ids that never got an answer; the source is not
searched again. The source of the search decides the channel and the readiness check, and
the caller's enqueue picks the job by it.

Lock order, as in ``runs.py``: the project's import lock, the search's last run, the search
row.
"""

from __future__ import annotations

from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, ConflictError, ValidationError
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import ArticleSyncRunRepository, asked_id
from app.schemas.common import ApiErrorCode
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.pubmed_client import MAX_SEARCH_RECORDS
from app.services.pubmed_import_service import PubmedImportService, ensure_import_can_start
from app.services.queued_import_service import (
    IMPORT_LOCK,
    LIVE_RUN_STATUSES,
    ensure_queue_ready,
    is_stale,
)
from app.services.search.preview import ensure_can_search
from app.services.search.quotas import RUNS, spend
from app.services.search.runs import owned_search_run


class SearchTooLargeError(AppError):
    """The source found more records than one search can bring in."""

    def __init__(self, count: int, *, service: str, advice: str) -> None:
        super().__init__(
            code=ApiErrorCode.SEARCH_TOO_LARGE.value,
            message=(
                f"{service} found {count:,} records and prumo can bring in"
                f" {MAX_SEARCH_RECORDS:,} per search. {advice}"
            ),
            status_code=422,
            details={"count": count, "limit": MAX_SEARCH_RECORDS},
        )


@dataclass(frozen=True)
class QueuedImport:
    """A saved search and the import to queue; no run when there is nothing to import."""

    search_id: UUID
    sync_run_id: UUID | None
    count: int
    source: str
    ids: list[str]


async def spend_a_run(db: AsyncSession, user_id: UUID, source: str) -> None:
    """The refusals that need no write, after the role: what ``source`` needs, then quota.

    PubMed needs its email and the queue, any other source the queue.
    """
    # Ends the transaction the role was read in: what follows waits on the network.
    await db.commit()
    if source == "pubmed":
        await ensure_import_can_start()
    else:
        await ensure_queue_ready()
    spend(RUNS, "run", user_id)


async def new_run(db: AsyncSession, search: SearchRun, user_id: UUID) -> UUID:
    """The ``pending`` import run of ``search``, on the channel of its source."""
    run = await ArticleSyncRunRepository(db).create_run(
        project_id=search.project_id,
        requested_by_user_id=user_id,
        source=str(search.source),
        source_collection_key=None,
        search_run_id=search.id,
    )
    return run.id


def outstanding_ids(found_ids: Sequence[str], answered: AbstractSet[str]) -> list[str]:
    """The ids of a search that never got an answer, in the source's order."""
    return [one for one in found_ids if one not in answered]


async def _answered(db: AsyncSession, search: SearchRun) -> set[str]:
    """The ids with an event in a run of the search, whatever it says but ``failed``."""
    rows = await db.scalars(
        select(asked_id())
        .select_from(ArticleSyncEvent)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .where(
            ArticleSyncRun.project_id == search.project_id,
            ArticleSyncRun.search_run_id == search.id,
            ArticleSyncEvent.status != "failed",
        )
        .distinct()
    )
    return {one for one in rows if one is not None}


async def _ensure_not_importing(db: AsyncSession, search: SearchRun) -> None:
    """Refuse while the search's last import is live; one that stalled is failed here."""
    # By ``started_at``, set under the import lock; ``created_at`` is when the transaction
    # began, before its wait for that lock.
    last_id = await db.scalar(
        select(ArticleSyncRun.id)
        .where(
            ArticleSyncRun.project_id == search.project_id,
            ArticleSyncRun.search_run_id == search.id,
        )
        .order_by(ArticleSyncRun.started_at.desc(), ArticleSyncRun.id)
        .limit(1)
    )
    if last_id is None:
        return
    last = await ArticleSyncRunRepository(db).run_in_project(
        last_id, project_id=search.project_id, for_update=True
    )
    if last is None or last.status not in LIVE_RUN_STATUSES:
        return
    if not is_stale(last, datetime.now(UTC)):
        raise ConflictError("This search is still importing")
    # Failing a run is the same on every channel.
    await PubmedImportService(db).mark_failed(
        project_id=search.project_id, sync_run_id=last_id, error_code="IMPORT_STALE"
    )


async def retry_search(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, search_run_id: UUID
) -> QueuedImport:
    """A new run of the search for the ids that never got an answer; no source is searched."""
    await ensure_can_search(db, project_id, user_id)
    # Its source says what a retry needs; a search keeps its source once it is run here.
    source = str((await owned_search_run(db, project_id, search_run_id)).source)
    await spend_a_run(db, user_id, source)

    await take_advisory_xact_lock(db, project_id, IMPORT_LOCK)
    await ensure_can_search(db, project_id, user_id)
    # Read without its lock, which comes after the run's: every writer holds the import lock.
    # Refreshed: the session may still hold the copy read above.
    search = await owned_search_run(db, project_id, search_run_id)
    await db.refresh(search)
    if search.withdrawn_at is not None:
        raise ValidationError("This search was withdrawn")
    if search.query_origin != "run_here":
        raise ValidationError("This search was not run in prumo")
    await _ensure_not_importing(db, search)
    search = await owned_search_run(db, project_id, search_run_id, for_update=True)

    ids = outstanding_ids(search.found_ids or [], await _answered(db, search))
    if not ids:
        # Keeps the end of a run that stalled after its last answer.
        await db.commit()
        raise ConflictError("Every record of this search has been asked for")
    run_id = await new_run(db, search, user_id)
    saved = QueuedImport(
        search_id=search.id,
        sync_run_id=run_id,
        count=len(ids),
        source=str(search.source),
        ids=ids,
    )
    await db.commit()
    return saved
