"""The searches of a project, with what each one brought in.

A fixed number of statements whatever the number of searches, and the columns that can be
large and are not shown (``found_ids``, ``corrections``, ``strategy_snapshot``) are not
loaded. Nothing is written: a run that stalled reads as failed and is failed by its retry.
A search run with a strategy is told apart by its query alone, against the protocol's query
when its text holds one, else the working strategy's; the document it kept is never
loaded. The caller has checked that the person is a member, and says what their role allows.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Mapping
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import (
    Select,
    Text,
    bindparam,
    exists,
    false,
    func,
    or_,
    select,
    true,
    type_coerce,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, defer

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import asked_id, found_id
from app.schemas.reporting_methods import MethodsSearchWithoutRecords
from app.schemas.search_run import (
    RegisterRunRead,
    SearchFileRead,
    SearchImportRead,
    SearchListRead,
    SearchRow,
)
from app.schemas.search_strategy import StrategyDocument
from app.services.profile_names import profile_names
from app.services.protocol_page_service import live_state
from app.services.queued_import_service import LIVE_RUN_STATUSES, is_stale, run_error_code
from app.services.search.identified import PROOF_STATUSES, identified_by_source
from app.services.search.protocol_query import (
    document_of_source,
    find_query,
    protocol_text,
    same_query,
)
from app.services.search.render.clinicaltrials import RegisterExpressionError, render_expression
from app.services.search.strategy import StrategyUnreadableError, current_strategy

_IDS_SHOWN = 200


def _outstanding_statement() -> Select[tuple[UUID, int, int, int, list[str] | None]]:
    """Per search run in prumo, how many ids it found and how many no run has an answer for.

    Of the latter, how many came back in a form that could not be read, and the first of them:
    asking for those again brings the same record.

    The two sets are stacked and grouped, never joined: just after a large import the planner
    still expects a handful of rows, and a join between them becomes a nested loop that does
    not finish.
    """
    search = aliased(SearchRun, name="s")
    run_here = (
        search.project_id == bindparam("project_id", type_=PG_UUID(as_uuid=True)),
        search.query_origin == "run_here",
    )
    found = func.jsonb_array_elements_text(search.found_ids).table_valued("record_id")
    found_ids = found.render_derived(name="f").lateral()
    asked = (
        select(
            search.id.label("search_id"),
            found_ids.c.record_id,
            true().label("asked"),
            false().label("answered"),
            false().label("unreadable"),
        )
        .join(found_ids, true())
        .where(*run_here)
    )
    failed = ArticleSyncEvent.status == "failed"
    came_back = (
        select(ArticleSyncRun.search_run_id, asked_id(), false(), ~failed, failed)
        .select_from(search)
        .join(
            ArticleSyncRun,
            (ArticleSyncRun.project_id == search.project_id)
            & (ArticleSyncRun.search_run_id == search.id),
        )
        .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(*run_here, or_(~failed, ArticleSyncEvent.error_code == "PARSE_ERROR"))
    )
    stacked = union_all(asked, came_back).subquery("stacked")
    ids = (
        select(
            stacked.c.search_id,
            stacked.c.record_id,
            func.bool_or(stacked.c.asked).label("asked"),
            func.bool_or(stacked.c.answered).label("answered"),
            func.bool_or(stacked.c.unreadable).label("unreadable"),
        )
        .group_by(stacked.c.search_id, stacked.c.record_id)
        .subquery("ids")
    )
    outstanding = (ids.c.asked, ~ids.c.answered)
    unreadable = (*outstanding, ids.c.unreadable)
    in_order = func.array_agg(
        aggregate_order_by(ids.c.record_id, ids.c.record_id), type_=ARRAY(Text)
    ).filter(*unreadable)
    return select(
        ids.c.search_id,
        func.count().filter(ids.c.asked).label("total"),
        func.count().filter(*outstanding).label("outstanding"),
        func.count().filter(*unreadable).label("unreadable"),
        type_coerce(in_order, ARRAY(Text))[1:_IDS_SHOWN].label("unreadable_ids"),
    ).group_by(ids.c.search_id)


_OUTSTANDING = _outstanding_statement()


async def _files(db: AsyncSession, project_id: UUID) -> dict[UUID | None, list[SearchFileRead]]:
    """Each search's distinct files in the order they came; under ``None`` those of no search.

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
    files: defaultdict[UUID | None, list[SearchFileRead]] = defaultdict(list)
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
    query = (
        select(ArticleSyncRun.search_run_id, func.count(found_id().distinct()))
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


async def _unnamed_records(db: AsyncSession, project_id: UUID) -> int:
    """The records without a source that came without a file, as the PRISMA counts have them.

    Counted only when an import left some: the count reads every event of the project, and the
    list is asked for again and again while an import runs.
    """
    without_source = exists().where(
        ArticleSyncRun.project_id == project_id,
        ArticleSyncRun.search_run_id.is_(None),
        ArticleSyncRun.file_sha256.is_(None),
    )
    if not await db.scalar(select(without_source)):
        return 0
    counts = await identified_by_source(db, project_id)
    return sum(row.unsearched_count for row in counts if row.source in ("zotero", "pubmed"))


async def _not_found(db: AsyncSession, project_id: UUID) -> dict[UUID, tuple[int, list[str]]]:
    """Per search, the ids asked for that no run found: how many, and the first of them."""
    events = (
        select(
            ArticleSyncRun.search_run_id.label("search_id"),
            asked_id().label("record_id"),
            ArticleSyncEvent.status,
            ArticleSyncEvent.processed_at,
        )
        .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.search_run_id.is_not(None),
        )
        .subquery()
    )
    missing = (
        select(
            events.c.search_id,
            events.c.record_id,
            func.min(events.c.processed_at).label("first_at"),
        )
        .where(events.c.record_id.is_not(None))
        .group_by(events.c.search_id, events.c.record_id)
        .having(
            func.bool_or(events.c.status == "not_found"),
            ~func.bool_or(events.c.status.in_(PROOF_STATUSES)),
        )
        .subquery()
    )
    ordered = func.array_agg(
        aggregate_order_by(missing.c.record_id, missing.c.first_at, missing.c.record_id),
        type_=ARRAY(Text),
    )
    query = select(missing.c.search_id, func.count(), ordered[1:_IDS_SHOWN]).group_by(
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


def _register_run(detail: Mapping[str, Any]) -> RegisterRunRead:
    return RegisterRunRead(
        concepts=[concept["name"] for concept in detail["concepts"]],
        left_out=detail["left_out"],
        api_version=detail["api_version"],
        data_timestamp=detail["data_timestamp"],
    )


def _import_read(
    run: ArticleSyncRun, total: int, outstanding: int, unreadable: int, *, may_retry: bool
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
            "can_retry": may_retry and status not in LIVE_RUN_STATUSES and outstanding > unreadable,
        }
    )


StrategyState = Literal["current", "earlier"]
ComparedWith = Literal["protocol", "working"]


def _expression(document: StrategyDocument, search: SearchRun) -> str | None:
    """What ``document`` sends for the concepts a register search picked; ``None`` when refused."""
    picked = [concept["id"] for concept in (search.source_detail or {}).get("concepts", [])]
    try:
        return render_expression(document, picked).text
    except RegisterExpressionError:
        return None


async def _strategy_states(
    db: AsyncSession, project_id: UUID, ran: Collection[SearchRun]
) -> tuple[dict[UUID, StrategyState], ComparedWith | None]:
    """Whether each search that ran a strategy still has its query, and what it was compared with.

    A register search is compared with what its picked concepts give now, and has no state
    when the document to print them from cannot be read. A working strategy that cannot be
    read must not close the list: without a query in the protocol, nothing is compared.
    """
    state = await live_state(db, project_id)
    unreadable = False
    try:
        working = await current_strategy(db, project_id)
    except StrategyUnreadableError:
        working, unreadable = None, True
    source = (await find_query(db, project_id, protocol_text(state), working)).source

    compared_with: ComparedWith
    query_text: str | None = None
    document: StrategyDocument | None = None
    document_unreadable = False
    if source is not None:
        compared_with, query_text = "protocol", source.query_text
        try:
            document = document_of_source(source)
        except StrategyUnreadableError:
            document_unreadable = True
    elif unreadable:
        return {}, None
    else:
        compared_with = "working"
        if working is not None:
            query_text, document = working.query_text, working.document

    states: dict[UUID, StrategyState] = {}
    for search in ran:
        query = query_text
        if search.source == "clinicaltrials":
            if document_unreadable:
                continue
            query = None if document is None else _expression(document, search)
        # A search that ran a strategy has a query: only what it is compared with may be missing.
        same = query is not None and same_query(search.query_text or "", query)
        states[search.id] = "current" if same else "earlier"
    return states, compared_with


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
    states, compared_with = await _strategy_states(
        db, project_id, [s for s, _, ran in listed if ran]
    )
    files = await _files(db, project_id)
    records = await _records_without_a_file(db, project_id)
    not_found = await _not_found(db, project_id)
    run_here = [s.id for s in searches if s.query_origin == "run_here"]
    runs = await _latest_runs(db, project_id, run_here)
    counts = {
        search_id: tuple(read)
        for search_id, *read in await db.execute(_OUTSTANDING, {"project_id": project_id})
    }
    people = {s.created_by for s in searches} | {s.withdrawn_by for s in searches if s.withdrawn_by}
    names = await profile_names(db, people)

    rows = []
    for search in searches:
        own_files = files.get(search.id, [])
        missing, pmids = not_found.get(search.id, (0, []))
        live = search.withdrawn_at is None
        total, outstanding, unreadable, unreadable_ids = counts.get(search.id, (0, 0, 0, None))
        import_run = None
        if (run := runs.get(search.id)) is not None:
            import_run = _import_read(
                run, total, outstanding, unreadable, may_retry=can_review and live
            )
        detail = search.source_detail or {}
        rows.append(
            SearchRow.model_validate(
                {
                    **{
                        name: getattr(search, name)
                        for name in SearchRow.model_fields
                        if name in SearchRun.__table__.columns
                    },
                    # Only a register run keeps the version of the service it asked.
                    "register_run": _register_run(detail) if "api_version" in detail else None,
                    "reading": detail.get("reading"),
                    "skipped": detail.get("skipped", []),
                    "imported": records.get(search.id, 0) + sum(f.imported for f in own_files),
                    "refused": sum(f.refused for f in own_files),
                    "files": own_files,
                    "import_run": import_run,
                    "not_found_count": missing,
                    "not_found": pmids,
                    "unreadable_count": unreadable,
                    "unreadable": unreadable_ids or [],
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
    return SearchListRead(
        searches=rows,
        can_review=can_review,
        compared_with=compared_with,
        unnamed_files=[file for file in files.get(None, []) if file.imported],
        unnamed_records=await _unnamed_records(db, project_id),
    )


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


async def every_search_has_query(db: AsyncSession, project_id: UUID) -> bool:
    """Whether the project has live searches and each of them holds its query."""
    query = select(func.coalesce(func.bool_and(SearchRun.query_text.is_not(None)), false())).where(
        SearchRun.project_id == project_id, SearchRun.withdrawn_at.is_(None)
    )
    return bool((await db.execute(query)).scalar_one())
