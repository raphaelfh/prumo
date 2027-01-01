"""Searches, import runs and their events, written row by row; flush only.

The PRISMA counting rule reads only these rows, so a test states a history
directly instead of driving an importer into it.
"""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED

_REGISTERS = ("ictrp", "clinicaltrials")


async def add_search(
    db: AsyncSession,
    project_id: UUID,
    source: str,
    *,
    label: str | None = None,
    withdrawn: bool = False,
    searched_on: date = date(2026, 1, 2),
    reported_count: int | None = None,
    reason: str | None = None,
    query: str | None = None,
) -> UUID:
    """A search of ``source``; an ``other`` one needs its ``label``.

    ``reason`` says why its records stay out; ``query`` makes it one that prumo ran.
    """
    search_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.search_runs (id, project_id, created_by, source, kind,"
            " source_label, searched_on, query_origin, query_text, reported_count,"
            " not_imported_reason) VALUES (:id, :pid, :uid, :source, :kind, :label, :on,"
            " :origin, :query, :reported, :reason)"
        ),
        {
            "id": search_id,
            "pid": project_id,
            "uid": SEED.primary_profile,
            "source": source,
            "kind": "register" if source in _REGISTERS else "database",
            "label": label,
            "on": searched_on,
            "origin": "not_recorded" if query is None else "run_here",
            "query": query,
            "reported": reported_count,
            "reason": reason,
        },
    )
    if withdrawn:
        await withdraw_search(db, search_id)
    return search_id


async def withdraw_search(db: AsyncSession, search_id: UUID) -> None:
    await db.execute(
        text("UPDATE public.search_runs SET withdrawn_at = now(), withdrawn_by = :u WHERE id = :s"),
        {"u": SEED.primary_profile, "s": search_id},
    )


async def add_run(
    db: AsyncSession,
    project_id: UUID,
    channel: str,
    *,
    search: UUID | None = None,
    sha: str | None = None,
) -> UUID:
    """An import run on ``channel``, linked to ``search`` when given; ``sha`` names its file."""
    run_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.article_sync_runs (id, project_id, requested_by_user_id,"
            " started_at, status, source, search_run_id, file_sha256, total_received, persisted, updated,"
            " skipped, failed, removed_at_source, reactivated)"
            " VALUES (:id, :pid, :uid, now(), 'completed', :channel, :search, :sha, 0, 0, 0, 0, 0, 0, 0)"
        ),
        {
            "id": run_id,
            "pid": project_id,
            "uid": SEED.primary_profile,
            "channel": channel,
            "search": search,
            "sha": sha,
        },
    )
    return run_id


async def add_event(
    db: AsyncSession,
    run: UUID,
    article: UUID | None,
    status: str,
    rid: str | None = None,
    pmid: str | None = None,
    nct: str | None = None,
    error_code: str | None = None,
    zotero_key: str | None = None,
) -> None:
    """One event of ``run``, later than every event added before it.

    ``pmid`` and ``nct`` are the id asked for, as a PubMed or a register import keeps it.
    ``zotero_key`` without ``rid`` is an event of a worker older than ``source_record_id``.
    """
    asked = {"pmid": pmid, "nct": nct}
    payload = {key: value for key, value in asked.items() if value is not None}
    await db.execute(
        text(
            "INSERT INTO public.article_sync_events (id, project_id, sync_run_id, article_id,"
            " status, error_code, source_record_id, zotero_item_key, event_payload, processed_at)"
            " SELECT gen_random_uuid(), r.project_id, r.id, :article, :status, :error, :rid, :key,"
            " CAST(:payload AS jsonb), :at FROM public.article_sync_runs r WHERE r.id = :run"
        ),
        {
            "run": run,
            "article": article,
            "status": status,
            "error": error_code,
            "rid": rid,
            "key": zotero_key,
            "payload": json.dumps(payload) if payload else None,
            "at": datetime.now(UTC),
        },
    )
