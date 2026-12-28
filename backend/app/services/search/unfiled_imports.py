"""Whether the records of a search made elsewhere are all in, when they came without a file.

From Zotero or a pasted list of PMIDs, nothing keeps which records the search found, as a
search run in prumo does, nor a hash that says two imports are of one file. So it is read
from what each run received and what its events answered. Reads only, in two statements
whatever the number of searches. The caller has checked that the person is a member.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import asked_id
from app.services.search.identified import PROOF_STATUSES


@dataclass(frozen=True)
class UnfiledImport:
    """What the runs of one search without a file left."""

    unfinished: bool = False
    #: Records that came back and could not be read; no retry brings them.
    unreadable: int = 0


@dataclass(frozen=True)
class _Run:
    channel: str
    collection: str | None
    status: str
    received: int
    started_at: datetime
    summary: dict[str, Any] | None
    answered: int

    @property
    def whole(self) -> bool:
        """It read all there was, and every record has an event, a failed one included.

        A run that died after its last record is whole, whatever its status says.
        """
        summary = self.summary or {}
        if summary.get("error_code") == "ZOTERO_PAGE_FAILED" or "truncated_at" in summary:
            return False
        began = self.status == "completed" or self.received > 0
        return began and self.answered >= self.received

    def covers(self, stopped: _Run) -> bool:
        """A later whole import of the same place, with no fewer records."""
        return (
            self.whole
            and self.started_at > stopped.started_at
            and (self.channel, self.collection) == (stopped.channel, stopped.collection)
            and self.received >= stopped.received
        )


def _stopped(runs: Sequence[_Run]) -> bool:
    return any(not run.whole and not any(later.covers(run) for later in runs) for run in runs)


async def unfiled_imports(db: AsyncSession, project_id: UUID) -> dict[UUID, UnfiledImport]:
    """Per search made elsewhere that has a run without a file, what its runs left."""
    search_id = SearchRun.id.label("search_id")
    unfiled = (
        ArticleSyncRun.project_id == project_id,
        ArticleSyncRun.file_sha256.is_(None),
        SearchRun.query_origin != "run_here",
    )
    runs: defaultdict[UUID, list[_Run]] = defaultdict(list)
    for search, *of_run in await db.execute(
        select(
            search_id,
            ArticleSyncRun.source,
            ArticleSyncRun.source_collection_key,
            ArticleSyncRun.status,
            ArticleSyncRun.total_received,
            ArticleSyncRun.started_at,
            ArticleSyncRun.failure_summary,
            func.count(ArticleSyncEvent.id),
        )
        .join(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
        .outerjoin(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(*unfiled)
        .group_by(SearchRun.id, ArticleSyncRun.id)
    ):
        runs[search].append(_Run(*of_run))

    failed = ArticleSyncEvent.status == "failed"
    left = (
        select(
            search_id,
            func.bool_or(failed & (ArticleSyncEvent.error_code == "PARSE_ERROR")).label(
                "unreadable"
            ),
        )
        .select_from(ArticleSyncRun)
        .join(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
        .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
        .where(*unfiled, or_(failed, ArticleSyncEvent.status.in_((*PROOF_STATUSES, "not_found"))))
        .group_by(
            SearchRun.id,
            func.coalesce(
                asked_id(), ArticleSyncEvent.source_record_id, ArticleSyncEvent.zotero_item_key
            ),
        )
        .having(func.bool_and(failed))
        .subquery()
    )
    unreadable = func.coalesce(left.c.unreadable, False)
    counted = select(
        left.c.search_id,
        func.count().filter(~unreadable),
        func.count().filter(unreadable),
    ).group_by(left.c.search_id)
    records = {search: (open_, bad) for search, open_, bad in await db.execute(counted)}

    imports = {}
    for search, of_search in runs.items():
        still_open, could_not_read = records.get(search, (0, 0))
        imports[search] = UnfiledImport(
            unfinished=still_open > 0 or _stopped(of_search), unreadable=could_not_read
        )
    return imports
