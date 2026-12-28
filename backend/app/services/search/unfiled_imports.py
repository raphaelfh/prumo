"""Whether the records of a search made elsewhere are all in, when they came without a file.

From Zotero or a pasted list of PMIDs, nothing keeps which records the search found, as a
search run in prumo does, nor a hash that says two imports are of one file. So it is read
from what each run received and what it answered. Reads only, in two statements whatever the
number of searches.

A run can be delivered to a worker more than once. A list of PMIDs then goes on: each id has
its events once, so the events are what the run answered. A Zotero run begins again and writes
its events again, so they say nothing of how far it came; its counters do, being those of the
last delivery. For one record the best answer of any delivery stands: failed first and imported
later, or the reverse, it came in. The caller has checked that the person is a member.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Text, case, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import found_id
from app.services.search.identified import PROOF_STATUSES

#: What a run says of itself when it did not read all there was: an error code, or a key. A
#: collection edited between two pages can have had an item jump over the page border.
_CUT_SHORT = ("ZOTERO_PAGE_FAILED", "IMPORT_TIME_LIMIT")
_NOT_ALL_READ = ("truncated_at", "changed_while_read")

#: How many of the records it received a run answered. An item that is gone from the Zotero
#: collection was not received: ``removed_at_source`` stays out.
_ANSWERED = case(
    (
        ArticleSyncRun.source == "zotero",
        ArticleSyncRun.persisted
        + ArticleSyncRun.updated
        + ArticleSyncRun.reactivated
        + ArticleSyncRun.skipped
        + ArticleSyncRun.failed,
    ),
    else_=func.count(ArticleSyncEvent.id),
)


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
    #: Events of an entry that the list had before.
    repeats_answered: int

    @property
    def whole(self) -> bool:
        """It read all there was and answered every record, a failed one included.

        A run that died after its last record is whole, whatever its status says, unless it
        says itself that it was cut short.
        """
        summary = self.summary or {}
        if summary.get("error_code") in _CUT_SHORT or any(key in summary for key in _NOT_ALL_READ):
            return False
        began = self.status == "completed" or self.received > 0
        return began and self.answered >= self.received

    @property
    def records(self) -> int:
        """How many it received, without the repeats of a list of PMIDs.

        A run from before ``repeated`` was kept tells only those it answered: if it stopped,
        this is too many, never too few.
        """
        repeated: int = (self.summary or {}).get("repeated", self.repeats_answered)
        return self.received - repeated

    @property
    def is_retry(self) -> bool:
        return "retry_of" in (self.summary or {})

    def covers(self, stopped: _Run) -> bool:
        """A later whole import of the same place.

        A list of PMIDs can be another list, so it must hold no fewer records. A Zotero
        collection is itself, also when items have left it since.
        """
        return (
            self.whole
            and self.started_at > stopped.started_at
            and (self.channel, self.collection) == (stopped.channel, stopped.collection)
            and (self.channel == "zotero" or self.records >= stopped.records)
        )


def _stopped(runs: Sequence[_Run]) -> bool:
    """Whether a read stopped short and no later one made up for it.

    A retry of failed items is no read of the collection: it makes up for none, and what it
    did not bring is told by the items that failed.
    """
    reads = [run for run in runs if not run.is_retry]
    return any(not run.whole and not any(later.covers(run) for later in reads) for run in reads)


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
            _ANSWERED,
            func.count(ArticleSyncEvent.id).filter(
                ArticleSyncEvent.status == "duplicate_in_request"
            ),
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
            # An event that names no record answers for no other.
            func.coalesce(found_id(), cast(ArticleSyncEvent.id, Text)),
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
