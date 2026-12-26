"""The searches of a project, with what each one brought in.

A fixed number of statements whatever the number of searches, and the columns that can be
large and are not shown (``found_ids``, ``corrections``, ``strategy_snapshot``) are not
loaded. Nothing is written: a run that stalled reads as failed and is failed by its retry.
A search run with the saved strategy is told apart by its query alone; the document it
kept is never loaded. The caller has checked that the person is a member, and says what
their role allows.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import Text, exists, func, or_, select, text
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.reporting_methods import MethodsSearchWithoutRecords
from app.schemas.search_run import (
    SearchFileRead,
    SearchImportRead,
    SearchListRead,
    SearchRow,
)
from app.services.profile_names import profile_names
from app.services.queued_import_service import LIVE_RUN_STATUSES, is_stale, run_error_code
from app.services.search.identified import PROOF_STATUSES
from app.services.search.strategy import StrategyUnreadableError, current_strategy

_NOT_FOUND_SHOWN = 200

# Per search run in prumo, the ids it found and those no run has an answer for. The two sets
# are stacked and grouped, never joined: just after a large import the planner still expects
# a handful of rows, and a join between them becomes a nested loop that does not finish.
_OUTSTANDING = text("""
SELECT search_id,
       count(*) FILTER (WHERE asked) AS total,
       count(*) FILTER (WHERE asked AND NOT answered) AS outstanding
FROM (
    SELECT search_id, pmid, bool_or(asked) AS asked, bool_or(answered) AS answered
    FROM (
        SELECT s.id AS search_id, f.pmid, true AS asked, false AS answered
        FROM public.search_runs s
        CROSS JOIN LATERAL jsonb_array_elements_text(s.found_ids) AS f (pmid)
        WHERE s.project_id = :project_id AND s.query_origin = 'run_here'
        UNION ALL
        SELECT r.search_run_id, e.event_payload ->> 'pmid', false, true
        FROM public.search_runs s
        JOIN public.article_sync_runs r
          ON r.project_id = s.project_id AND r.search_run_id = s.id
        JOIN public.article_sync_events e ON e.sync_run_id = r.id
        WHERE s.project_id = :project_id AND s.query_origin = 'run_here'
          AND e.status <> 'failed'
    ) stacked
    GROUP BY search_id, pmid
) ids
GROUP BY search_id
""")


async def _files(db: AsyncSession, project_id: UUID) -> dict[UUID, list[SearchFileRead]]:
    """Each search's distinct files in the order they came.

    A file is read from its run with the most rows read, the newest on a tie.
    """
    file = (ArticleSyncRun.search_run_id, ArticleSyncRun.file_sha256)
    imported = ArticleSyncRun.persisted + ArticleSyncRun.updated + ArticleSyncRun.skipped
    query = (
        select(
            ArticleSyncRun.search_run_id,
            ArticleSyncRun.file_name,
            imported,
            ArticleSyncRun.failed,
            ArticleSyncRun.status,
            func.max(ArticleSyncRun.started_at).over(partition_by=file),
            func.min(ArticleSyncRun.started_at).over(partition_by=file),
        )
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id.is_not(None),
            ArticleSyncRun.file_sha256.is_not(None),
        )
        .distinct(*file)
        .order_by(
            *file,
            (imported + ArticleSyncRun.failed).desc(),
            ArticleSyncRun.started_at.desc(),
            ArticleSyncRun.id,
        )
    )
    files: defaultdict[UUID, list[SearchFileRead]] = defaultdict(list)
    # A file keeps its place when it is imported again.
    rows = sorted(await db.execute(query), key=lambda row: row[6])
    for search_id, name, count, refused, status, last_import, _first in rows:
        files[search_id].append(
            SearchFileRead(
                file_name=name,
                imported=count,
                refused=refused,
                complete=status == "completed",
                last_import=last_import,
            )
        )
    return dict(files)


async def _records_without_a_file(db: AsyncSession, project_id: UUID) -> dict[UUID | None, int]:
    """The distinct records each search's runs without a file found."""
    record = func.coalesce(
        ArticleSyncEvent.event_payload["pmid"].astext,
        ArticleSyncEvent.source_record_id,
        ArticleSyncEvent.zotero_item_key,
    )
    query = (
        select(ArticleSyncRun.search_run_id, func.count(record.distinct()))
        .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id.is_not(None),
            ArticleSyncRun.file_sha256.is_(None),
            ArticleSyncEvent.status.in_(PROOF_STATUSES),
        )
        .group_by(ArticleSyncRun.search_run_id)
    )
    return dict((await db.execute(query)).tuples().all())


async def _not_found(db: AsyncSession, project_id: UUID) -> dict[UUID, tuple[int, list[str]]]:
    """Per search, the PMIDs no run found: how many, and the first of them."""
    pmid = ArticleSyncEvent.event_payload["pmid"].astext
    missing = (
        select(
            ArticleSyncRun.search_run_id.label("search_id"),
            pmid.label("pmid"),
            func.min(ArticleSyncEvent.processed_at).label("first_at"),
        )
        .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id.is_not(None),
            pmid.is_not(None),
        )
        .group_by(ArticleSyncRun.search_run_id, pmid)
        .having(
            func.bool_or(ArticleSyncEvent.status == "not_found"),
            ~func.bool_or(ArticleSyncEvent.status.in_(PROOF_STATUSES)),
        )
        .subquery()
    )
    ordered = func.array_agg(
        aggregate_order_by(missing.c.pmid, missing.c.first_at, missing.c.pmid),
        type_=ARRAY(Text),
    )
    query = select(missing.c.search_id, func.count(), ordered[1:_NOT_FOUND_SHOWN]).group_by(
        missing.c.search_id
    )
    return {search_id: (count, ids) for search_id, count, ids in await db.execute(query)}


async def _latest_runs(
    db: AsyncSession, project_id: UUID, search_ids: Collection[UUID]
) -> dict[UUID | None, ArticleSyncRun]:
    """The last run of each search, by ``started_at`` as its retry reads it."""
    query = (
        select(ArticleSyncRun)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id.in_(search_ids),
        )
        .distinct(ArticleSyncRun.search_run_id)
        .order_by(ArticleSyncRun.search_run_id, ArticleSyncRun.started_at.desc(), ArticleSyncRun.id)
    )
    return {run.search_run_id: run for run in await db.scalars(query)}


def _import_read(
    run: ArticleSyncRun, total: int, outstanding: int, *, may_retry: bool
) -> SearchImportRead:
    status, error_code = run.status, run_error_code(run)
    if is_stale(run, datetime.now(UTC)):
        status, error_code = "failed", "IMPORT_STALE"
    return SearchImportRead.model_validate(
        {
            "sync_run_id": run.id,
            "status": status,
            "error_code": error_code,
            "done": total - outstanding,
            "total": total,
            "can_retry": may_retry and status not in LIVE_RUN_STATUSES and outstanding > 0,
        }
    )


StrategyState = Literal["current", "earlier"]


async def _strategy_states(
    db: AsyncSession, project_id: UUID, ran: Collection[SearchRun]
) -> dict[UUID, StrategyState]:
    """Whether the saved strategy still gives the query of each search that ran it.

    Empty when the stored strategy cannot be read: that must not close the list.
    """
    try:
        current = await current_strategy(db, project_id)
    except StrategyUnreadableError:
        return {}
    query = None if current is None else current.query_text
    return {s.id: "current" if s.query_text == query else "earlier" for s in ran}


async def list_searches(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, can_review: bool, is_manager: bool
) -> SearchListRead:
    """The project's searches, newest first, and what this person may do with each."""
    unread = (SearchRun.found_ids, SearchRun.corrections, SearchRun.strategy_snapshot)
    listed = (
        await db.execute(
            select(
                SearchRun,
                SearchRun.corrections[-1]["at"].astext,
                SearchRun.strategy_snapshot.is_not(None),
            )
            .options(*(defer(column, raiseload=True) for column in unread))
            .where(SearchRun.project_id == project_id)
            .order_by(SearchRun.created_at.desc(), SearchRun.id)
        )
    ).all()
    searches = [search for search, _, _ in listed]
    corrected_at = {search: at for search, at, _ in listed}
    states = await _strategy_states(db, project_id, [s for s, _, ran in listed if ran])
    files = await _files(db, project_id)
    records = await _records_without_a_file(db, project_id)
    not_found = await _not_found(db, project_id)
    run_here = [s.id for s in searches if s.query_origin == "run_here"]
    runs = await _latest_runs(db, project_id, run_here)
    counts = {
        search_id: (total, outstanding)
        for search_id, total, outstanding in await db.execute(
            _OUTSTANDING, {"project_id": project_id}
        )
    }
    people = {s.created_by for s in searches} | {s.withdrawn_by for s in searches if s.withdrawn_by}
    names = await profile_names(db, people)

    rows = []
    for search in searches:
        own_files = files.get(search.id, [])
        missing, pmids = not_found.get(search.id, (0, []))
        live = search.withdrawn_at is None
        import_run = None
        if (run := runs.get(search.id)) is not None:
            total, outstanding = counts.get(search.id, (0, 0))
            import_run = _import_read(run, total, outstanding, may_retry=can_review and live)
        detail = search.source_detail or {}
        rows.append(
            SearchRow.model_validate(
                {
                    **{
                        name: getattr(search, name)
                        for name in SearchRow.model_fields
                        if name in SearchRun.__table__.columns
                    },
                    "reading": detail.get("reading"),
                    "skipped": detail.get("skipped", []),
                    "imported": records.get(search.id, 0) + sum(f.imported for f in own_files),
                    "refused": sum(f.refused for f in own_files),
                    "files": own_files,
                    "import_run": import_run,
                    "not_found_count": missing,
                    "not_found": pmids,
                    "created_by_name": names.get(search.created_by),
                    "corrected_at": corrected_at[search],
                    "withdrawn_by_name": names.get(search.withdrawn_by)
                    if search.withdrawn_by
                    else None,
                    "strategy": states.get(search.id),
                    "can_change": can_review
                    and live
                    and (is_manager or search.created_by == user_id),
                }
            )
        )
    return SearchListRead(searches=rows, can_review=can_review)


async def searches_without_records(
    db: AsyncSession, project_id: UUID
) -> list[MethodsSearchWithoutRecords]:
    """The live searches that reported zero or give a reason, and of which no run found a record.

    Found is proved as for the list's counts: a repeat of an id alone proves nothing.
    """
    found = (
        select(ArticleSyncEvent.id)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id == SearchRun.id,
            ArticleSyncEvent.status.in_(PROOF_STATUSES),
        )
    )
    query = (
        select(
            SearchRun.source,
            SearchRun.source_label.label("label"),
            SearchRun.searched_on,
            SearchRun.reported_count,
            SearchRun.not_imported_reason.label("reason"),
        )
        .where(
            SearchRun.project_id == project_id,
            SearchRun.withdrawn_at.is_(None),
            or_(SearchRun.reported_count == 0, SearchRun.not_imported_reason.is_not(None)),
            ~exists(found),
        )
        .order_by(SearchRun.searched_on, SearchRun.id)
    )
    return [
        MethodsSearchWithoutRecords.model_validate(dict(row))
        for row in (await db.execute(query)).mappings()
    ]
