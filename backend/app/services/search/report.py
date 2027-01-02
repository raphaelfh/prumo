"""The search report: what was searched, where, when and how, composed from what others count.

The figures of a source are ``identified_by_source``, those of a search ``list_searches``, with
``unfiled_imports`` for the records that came without a file, and the strategy's facts
``report_strategy``; only the limits each search kept are read here. A fixed number of
statements whatever the number of searches, each of its own moment: a search withdrawn between
two of them can leave its source without a search until the next read. Reads only. It checks no
membership: the caller has passed the project's gate. No query, protocol text or name goes
into a message or a log.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from pydantic import ValidationError as SchemaError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.search_run import SearchRun
from app.schemas.search_report import (
    LimitsState,
    SearchReportPeerReview,
    SearchReportRead,
    SearchReportRun,
    SearchReportStrategy,
)
from app.schemas.search_run import SearchRow
from app.schemas.search_strategy import Limits, PeerReview
from app.services.search.identified import identified_by_source
from app.services.search.listing import list_searches
from app.services.search.protocol_query import StrategyFacts, report_strategy, same_query
from app.services.search.suggestions import ai_use
from app.services.search.unfiled_imports import UnfiledImport, unfiled_imports


@dataclass(frozen=True)
class _Kept:
    """The parts of a search's strategy snapshot that say its limits."""

    version: Any
    mode: Any
    limits: Any = field(repr=False)
    limits_note: Any = field(repr=False)
    protocol_version: int | None


async def _kept(db: AsyncSession, project_id: UUID) -> dict[UUID, _Kept]:
    """What each search that ran a strategy kept, by path: a document can be 1.1 MB.

    The withdrawn too: one withdrawn after the searches were listed still stands in this report.
    """
    snapshot = SearchRun.strategy_snapshot
    kept = snapshot["document"]
    query = select(
        SearchRun.id,
        kept["version"],
        kept["mode"],
        kept["limits"],
        kept["limits_note"],
        snapshot["protocol_version"],
    ).where(
        SearchRun.project_id == project_id,
        snapshot.is_not(None),
    )
    return {search_id: _Kept(*parts) for search_id, *parts in await db.execute(query)}


def _limits(row: SearchRow, kept: _Kept | None) -> tuple[LimitsState, Limits | None, str | None]:
    """How the limits of a search are told, with the limits or the note when there are any.

    From what that search kept, never from today's strategy. A search with a snapshot has no
    note of its own: only one made outside prumo can get one.
    """
    if row.register_run is not None:
        return "not_sent", None, None  # the register's renderer sends none
    if kept is None:
        if row.query_origin == "run_here":
            return "in_query", None, None
        return ("note", None, row.limits_note) if row.limits_note else ("not_recorded", None, None)
    if kept.version not in (1, 2) or kept.mode not in ("blocks", "text"):
        return "unreadable", None, None
    if kept.mode == "text":
        return ("note", None, kept.limits_note) if kept.limits_note else ("in_query", None, None)
    try:
        limits = Limits.model_validate(kept.limits or {})
    except SchemaError:
        # Not logged: the schema error repeats the stored text.
        return "unreadable", None, None
    return ("none", None, None) if limits == Limits() else ("listed", limits, None)


def _unfinished(row: SearchRow, unfiled: UnfiledImport) -> bool:
    """Whether records may still come in: what is left says it, not the status of a run, which
    can have died after its last record. An unreadable one counts as outstanding in ``done``,
    and no retry brings it. Not ``can_retry``, which depends on who asks."""
    run = row.import_run
    return (
        unfiled.unfinished
        or any(not file.complete for file in row.files)
        or (run is not None and run.total - run.done > row.unreadable_count)
    )


def _run(row: SearchRow, kept: _Kept | None, unfiled: UnfiledImport) -> SearchReportRun:
    state, limits, note = _limits(row, kept)
    return SearchReportRun(
        id=row.id,
        source=row.source,
        source_label=row.source_label,
        kind=row.kind,
        platform=row.platform,
        searched_on=row.searched_on,
        query_text=row.query_text,
        query_origin=row.query_origin,
        reading=row.reading,
        skipped=row.skipped,
        register_run=row.register_run,
        found=row.reported_count,
        imported=row.imported,
        repeated=row.repeated,
        refused=row.refused,
        not_found=row.not_found_count,
        # One of the two is always 0: only a search run in prumo has the first.
        unreadable=row.unreadable_count + unfiled.unreadable,
        not_imported_reason=row.not_imported_reason,
        unfinished=_unfinished(row, unfiled),
        limits_state=state,
        limits=limits,
        limits_note=note,
        protocol_version=kept.protocol_version if kept else None,
    )


def _peer_review(
    review: PeerReview | None, searches: list[SearchReportRun]
) -> SearchReportPeerReview | None:
    """The review, with the searches that ran its query: it covers the PubMed query only."""
    if review is None:
        return None
    return SearchReportPeerReview(
        name=review.name,
        reviewed_on=review.reviewed_on,
        ran_in=[
            search.id
            for search in searches
            if search.source == "pubmed"
            and search.query_text is not None
            and same_query(review.query_text, search.query_text)
        ],
    )


def _strategy(
    facts: StrategyFacts | None, searches: list[SearchReportRun]
) -> SearchReportStrategy | None:
    if facts is None:
        return None
    return SearchReportStrategy(
        known_articles=facts.known_articles,
        reused=facts.reused,
        reused_from=facts.reused_from,
        peer_review=_peer_review(facts.peer_review, searches),
    )


async def search_report(db: AsyncSession, *, project_id: UUID, user_id: UUID) -> SearchReportRead:
    """The report's facts, the same for every member."""
    identified = await identified_by_source(db, project_id)
    listed = await list_searches(
        db, project_id=project_id, user_id=user_id, can_review=False, is_manager=False
    )
    unfiled = await unfiled_imports(db, project_id)
    kept = await _kept(db, project_id)
    live = [row for row in listed.searches if row.withdrawn_at is None]
    live.sort(key=lambda row: (row.searched_on, row.created_at, row.id))
    searches = [_run(row, kept.get(row.id), unfiled.get(row.id, UnfiledImport())) for row in live]
    protocol = await report_strategy(db, project_id)
    return SearchReportRead(
        title=protocol.title,
        identified=identified,
        identified_total=sum(source.count for source in identified),
        searches=searches,
        strategy=_strategy(protocol.strategy, searches),
        strategy_unreadable=protocol.unreadable,
        databases=protocol.databases,
        other_methods=protocol.other_methods,
        unpublished_studies=protocol.unpublished_studies,
        ai_use=await ai_use(db, project_id),
    )
