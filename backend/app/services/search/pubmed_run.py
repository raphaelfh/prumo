"""Run a pasted PubMed query as a search of the project.

The search and its ``pending`` run are committed here; the caller queues the import after
that. Nothing is written until PubMed has listed every record it counts, and no transaction
is open while it, the queue or the quota's storage answers. So the role is read twice: before
anything is spent, and in the transaction that writes.

A run of the saved strategy keeps the version and document it ran, read with the first
role check. ``queued_run`` holds what this shares with the other sources, and the retry.

The query goes to PubMed and to its column: never to a log, an error or an answer.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ExternalServiceError
from app.models.search_run import SearchRun
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.pubmed_client import MAX_SEARCH_RECORDS, PubMedFetchError, PubMedSearch
from app.services.queued_import_service import IMPORT_LOCK
from app.services.search.preview import OpenPubMed, ensure_can_search, web_pubmed_client
from app.services.search.query_warnings import query_warnings
from app.services.search.queued_run import (
    QueuedImport,
    SearchTooLargeError,
    new_run,
    spend_a_run,
)
from app.services.search.render.pubmed import render_query
from app.services.search.runs import kind_of
from app.services.search.strategy import StrategyChangedError, strategy_at

_SOURCE = "pubmed"


async def _found(query: str, open_client: OpenPubMed) -> tuple[PubMedSearch, list[str]]:
    """PubMed's answer and its distinct ids, only when it lists every record it counts."""
    try:
        async with open_client() as client:
            found = await client.esearch(query, limit=MAX_SEARCH_RECORDS)
    except PubMedFetchError as exc:
        raise ExternalServiceError("PubMed", "did not answer. Nothing was saved.") from exc
    if found.count > MAX_SEARCH_RECORDS:
        raise SearchTooLargeError(
            found.count, service="PubMed", advice="Split it by publication date and run each part."
        )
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
    await spend_a_run(db, user_id, _SOURCE)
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
    run_id = await new_run(db, search, user_id) if ids else None
    saved = QueuedImport(
        search_id=search.id, sync_run_id=run_id, count=found.count, source=_SOURCE, ids=ids
    )
    await db.commit()
    return saved
