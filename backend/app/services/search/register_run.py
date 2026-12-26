"""Check the picked concepts of the saved strategy on ClinicalTrials.gov, and run them.

The server prints the expression; it goes to the register and to its column: never to a
log or an error. Role, strategy and expression are read first, in a transaction closed
before the quota and the register, so a refusal costs nothing and no connection waits on
the network. A run then takes the import lock, reads the role again and writes the search
with every number the register listed, or nothing.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.error_handler import ExternalServiceError
from app.models.search_run import SearchRun
from app.schemas.register_search import (
    RegisterCheck,
    RegisterPick,
    RegisterRunQuery,
    RegisterWord,
)
from app.schemas.search_strategy import StrategyDocument
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.clinicaltrials_client import (
    GATE_INTERVAL_S,
    GATE_KEY,
    ClinicalTrialsClient,
    DataVersion,
    RegisterFetchError,
)
from app.services.pubmed_client import MAX_SEARCH_RECORDS, RedisIntervalGate
from app.services.queued_import_service import IMPORT_LOCK
from app.services.search.preview import ensure_can_search
from app.services.search.queued_run import (
    QueuedImport,
    SearchTooLargeError,
    new_run,
    spend_a_run,
)
from app.services.search.quotas import REGISTER_CHECKS, spend
from app.services.search.render.clinicaltrials import RegisterExpression, Words, render_expression
from app.services.search.runs import kind_of
from app.services.search.strategy import strategy_at

_SOURCE = "clinicaltrials"
_SERVICE = "ClinicalTrials.gov"
_REDIS_TIMEOUT_S = 5
# The longest a person waits for the register, over all the requests of one call.
_CHECK_DEADLINE_S = 20
_RUN_DEADLINE_S = 45
# The whole search, and once more when its data changed meanwhile.
_SEARCH_ATTEMPTS = 2

OpenRegister = Callable[[], AbstractAsyncContextManager[ClinicalTrialsClient]]


@asynccontextmanager
async def web_clinicaltrials_client() -> AsyncIterator[ClinicalTrialsClient]:
    """The web process's client: it passes the register's gate, shared with the worker.

    Entering it sends nothing. The caller bounds its whole call.
    """
    redis = Redis.from_url(
        settings.REDIS_URL,
        socket_timeout=_REDIS_TIMEOUT_S,
        socket_connect_timeout=_REDIS_TIMEOUT_S,
    )
    try:
        gate = RedisIntervalGate(
            redis, blocking_timeout_s=5, key=GATE_KEY, interval_s=GATE_INTERVAL_S
        )
        yield ClinicalTrialsClient(gate)
    finally:
        await redis.aclose()


def _no_answer() -> ExternalServiceError:
    return ExternalServiceError(_SERVICE, "did not answer. Nothing was saved.")


async def _picked(
    db: AsyncSession, project_id: UUID, user_id: UUID, pick: RegisterPick
) -> tuple[StrategyDocument, RegisterExpression]:
    """Role, then the saved strategy at its version, then the expression of the concepts."""
    await ensure_can_search(db, project_id, user_id)
    document = await strategy_at(db, project_id, pick.strategy_version)
    return document, render_expression(document, pick.concept_ids)


def _words(words: Words) -> list[RegisterWord]:
    return [RegisterWord(concept_id=concept_id, text=term) for concept_id, term in words]


async def check_register(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    pick: RegisterPick,
    open_client: OpenRegister,
) -> RegisterCheck:
    """What the picked concepts send and how many studies that finds. Nothing is saved."""
    _, expression = await _picked(db, project_id, user_id, pick)
    # Ends the transaction of the reads: what follows waits on the network.
    await db.commit()
    spend(REGISTER_CHECKS, "register_check", user_id)
    try:
        async with asyncio.timeout(_CHECK_DEADLINE_S), open_client() as client:
            count = await client.count(expression.text)
    except (RegisterFetchError, TimeoutError) as exc:
        raise _no_answer() from exc
    return RegisterCheck(
        expression=expression.text,
        count=count,
        words=_words(expression.words),
        left_out=_words(expression.left_out),
        as_phrase=_words(expression.as_phrase),
    )


async def _listed(client: ClinicalTrialsClient, expression: str) -> tuple[list[str], DataVersion]:
    """Every number the expression finds, all read from one version of the register's data."""
    for _ in range(_SEARCH_ATTEMPTS):
        before = await client.version()
        first = await client.first_page(expression)
        if first.total > MAX_SEARCH_RECORDS:
            raise SearchTooLargeError(
                first.total, service=_SERVICE, advice="Narrow the strategy and run it again."
            )
        try:
            ids = await client.all_ids(expression, first)
        except RegisterFetchError:
            # New data midway moves the pages: that search is done again, not failed.
            if await client.version() == before:
                raise
            continue
        if await client.version() == before:
            return list(ids), before
    raise ExternalServiceError(
        _SERVICE,
        "changed its data while it was searched. Nothing was saved.",
        details={"reason": "data_changed"},
    )


async def run_register_search(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    query: RegisterRunQuery,
    open_client: OpenRegister,
) -> QueuedImport:
    """Search the register and save the search with every number it found, and its import run.

    ``query.searched_on`` is the person's own date; the UTC date when they did not send it.
    """
    document, expression = await _picked(db, project_id, user_id, query)
    snapshot: dict[str, Any] = {
        "row_version": query.strategy_version,
        "document": document.model_dump(mode="json"),
    }
    await spend_a_run(db, user_id, _SOURCE)
    try:
        async with asyncio.timeout(_RUN_DEADLINE_S), open_client() as client:
            ids, version = await _listed(client, expression.text)
    except (RegisterFetchError, TimeoutError) as exc:
        raise _no_answer() from exc

    await take_advisory_xact_lock(db, project_id, IMPORT_LOCK)
    await ensure_can_search(db, project_id, user_id)
    search = SearchRun(
        project_id=project_id,
        created_by=user_id,
        source=_SOURCE,
        kind=kind_of(_SOURCE),
        searched_on=query.searched_on or datetime.now(UTC).date(),
        query_text=expression.text,
        query_origin="run_here",
        reported_count=len(ids),
        found_ids=ids,
        strategy_snapshot=snapshot,
        source_detail={
            "api_version": version.api_version,
            "data_timestamp": version.data_timestamp,
            "synonyms_added": True,
            "concepts": [{"id": one, "name": name} for one, name in expression.concepts],
            "left_out": [term for _, term in expression.left_out],
            "as_phrase": [term for _, term in expression.as_phrase],
        },
    )
    db.add(search)
    await db.flush()
    run_id = await new_run(db, search, user_id) if ids else None
    saved = QueuedImport(
        search_id=search.id, sync_run_id=run_id, count=len(ids), source=_SOURCE, ids=ids
    )
    await db.commit()
    return saved
