"""Run a pasted PubMed query as a search of the project, and import again what it still lacks.

The search and its ``pending`` run are committed here; the caller queues the import after
that. Nothing is written until PubMed has listed every record it counts, and no transaction
is open while it, the queue or the quota's storage answers. So the role is read twice: before
anything is spent, and in the transaction that writes.

A run of the saved strategy keeps the version and document it ran, read with the first
role check.

Lock order, as in ``runs.py``: the project's import lock, the search's last run, the search
row. The query goes to PubMed and to its column: never to a log, an error or an answer.
"""

from __future__ import annotations

from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import (
    AppError,
    ConflictError,
    ExternalServiceError,
    ValidationError,
)
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import ArticleSyncRunRepository
from app.schemas.common import ApiErrorCode
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.pubmed_client import MAX_SEARCH_RECORDS, PubMedFetchError, PubMedSearch
from app.services.pubmed_import_service import PubmedImportService, ensure_import_can_start
from app.services.queued_import_service import IMPORT_LOCK, LIVE_RUN_STATUSES, is_stale
from app.services.search.preview import OpenPubMed, ensure_can_search, web_pubmed_client
from app.services.search.query_warnings import query_warnings
from app.services.search.quotas import RUNS, spend
from app.services.search.render.pubmed import render_query
from app.services.search.runs import kind_of, owned_search_run
from app.services.search.strategy import StrategyChangedError, strategy_at

_SOURCE = "pubmed"


class SearchTooLargeError(AppError):
    """PubMed found more records than it can list."""

    def __init__(self, count: int) -> None:
        super().__init__(
            code=ApiErrorCode.SEARCH_TOO_LARGE.value,
            message=(
                f"PubMed found {count:,} records and prumo can bring in {MAX_SEARCH_RECORDS:,}"
                " per search. Split it by publication date and run each part."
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
    pmids: list[str]


async def _found(query: str, open_client: OpenPubMed) -> tuple[PubMedSearch, list[str]]:
    """PubMed's answer and its distinct ids, only when it lists every record it counts."""
    try:
        async with open_client() as client:
            found = await client.esearch(query, limit=MAX_SEARCH_RECORDS)
    except PubMedFetchError as exc:
        raise ExternalServiceError("PubMed", "did not answer. Nothing was saved.") from exc
    if found.count > MAX_SEARCH_RECORDS:
        raise SearchTooLargeError(found.count)
    ids = list(dict.fromkeys(found.ids))
    if len(ids) != found.count:
        raise ExternalServiceError(
            "PubMed", "did not list every record it found. Nothing was saved."
        )
    return found, ids


async def _snapshot(db: AsyncSession, project_id: UUID, version: int, query: str) -> dict[str, Any]:
    """What the search keeps of the saved strategy, when ``query`` is its text at ``version``."""
    document = await strategy_at(db, project_id, version)
    if render_query(document) != query:
        raise StrategyChangedError()
    return {"row_version": version, "document": document.model_dump(mode="json")}


async def _spend_a_run(db: AsyncSession, user_id: UUID) -> None:
    """The refusals that need no search, after the role: email and queue, then quota."""
    # Ends the transaction the role was read in: what follows waits on the network.
    await db.commit()
    ensure_import_can_start()
    spend(RUNS, "run", user_id)


async def run_pubmed_search(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    query: str,
    searched_on: date | None = None,
    strategy_version: int | None = None,
    open_client: OpenPubMed = web_pubmed_client,
) -> QueuedImport:
    """Search PubMed and save the search with every id it found, and the run to import them.

    ``searched_on`` is the person's own date; the UTC date when they did not send it.
    With ``strategy_version``, ``query`` must be the text of the saved strategy at that
    version (``StrategyChangedError`` before PubMed is asked), and the search keeps it.
    """
    await ensure_can_search(db, project_id, user_id)
    snapshot = (
        None
        if strategy_version is None
        else await _snapshot(db, project_id, strategy_version, query)
    )
    await _spend_a_run(db, user_id)
    found, ids = await _found(query, open_client)

    await take_advisory_xact_lock(db, project_id, IMPORT_LOCK)
    await ensure_can_search(db, project_id, user_id)
    search = SearchRun(
        project_id=project_id,
        created_by=user_id,
        source=_SOURCE,
        kind=kind_of(_SOURCE),
        searched_on=searched_on or datetime.now(UTC).date(),
        query_text=query,
        query_origin="run_here",
        reported_count=found.count,
        found_ids=ids,
        strategy_snapshot=snapshot,
        source_detail={
            "reading": found.reading,
            "skipped": list(found.skipped),
            "warnings": [warning.model_dump() for warning in query_warnings(query)],
        },
    )
    db.add(search)
    await db.flush()
    run_id = await _new_run(db, search, user_id) if ids else None
    saved = QueuedImport(search_id=search.id, sync_run_id=run_id, count=found.count, pmids=ids)
    await db.commit()
    return saved


async def _new_run(db: AsyncSession, search: SearchRun, user_id: UUID) -> UUID:
    run = await ArticleSyncRunRepository(db).create_run(
        project_id=search.project_id,
        requested_by_user_id=user_id,
        source=_SOURCE,
        source_collection_key=None,
        search_run_id=search.id,
    )
    return run.id


def outstanding_ids(found_ids: Sequence[str], answered: AbstractSet[str]) -> list[str]:
    """The ids of a search that never got an answer, in PubMed's order."""
    return [pmid for pmid in found_ids if pmid not in answered]


async def _answered(db: AsyncSession, search: SearchRun) -> set[str]:
    """The PMIDs with an event in a run of the search, whatever it says but ``failed``."""
    pmid = ArticleSyncEvent.event_payload["pmid"].astext
    rows = await db.scalars(
        select(pmid)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .where(
            ArticleSyncRun.project_id == search.project_id,
            ArticleSyncRun.search_run_id == search.id,
            ArticleSyncEvent.status != "failed",
        )
        .distinct()
    )
    return set(rows)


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
    await PubmedImportService(db).mark_failed(
        project_id=search.project_id, sync_run_id=last_id, error_code="IMPORT_STALE"
    )


async def retry_pubmed_search(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, search_run_id: UUID
) -> QueuedImport:
    """A new run of the search for the ids that never got an answer; PubMed is not searched."""
    await ensure_can_search(db, project_id, user_id)
    await _spend_a_run(db, user_id)

    await take_advisory_xact_lock(db, project_id, IMPORT_LOCK)
    await ensure_can_search(db, project_id, user_id)
    # Read without its lock, which comes after the run's: every writer holds the import lock.
    search = await owned_search_run(db, project_id, search_run_id)
    if search.withdrawn_at is not None:
        raise ValidationError("This search was withdrawn")
    if search.query_origin != "run_here":
        raise ValidationError("This search was not run in prumo")
    await _ensure_not_importing(db, search)
    search = await owned_search_run(db, project_id, search_run_id, for_update=True)

    pmids = outstanding_ids(search.found_ids or [], await _answered(db, search))
    if not pmids:
        # Keeps the end of a run that stalled after its last answer.
        await db.commit()
        raise ConflictError("Every record of this search has been asked for")
    run_id = await _new_run(db, search, user_id)
    saved = QueuedImport(search_id=search.id, sync_run_id=run_id, count=len(pmids), pmids=pmids)
    await db.commit()
    return saved
