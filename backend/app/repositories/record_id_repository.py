"""Reads of the record ids and file positions that earlier imports left in their events.

An event keeps its project when its article moves to another one, so every read that
answers with an article binds the article itself to the project. The events of a
withdrawn search are read like any other: its records are still in the project.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    ColumnElement,
    Text,
    any_,
    column,
    false,
    func,
    literal,
    not_,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.expression import CollectionAggregate

from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import (
    StoredArticle,
    doi_match_key,
    stored_article_columns,
)
from app.repositories.duplicate_repository import DuplicateRepository

#: Starts an id made here from the row's own text, where the source gave none.
FINGERPRINT = "fp:"
#: How a weak id starts; every other one is strong, the source's own.
WEAK = (FINGERPRINT, "zotero:")
#: One id of a source names at most this many articles of a project: ``id``, ``id#2`` ...
#: ``held`` looks for no suffix past it. A later holder gets a fingerprint and is found by that;
#: the ``#10`` and above that ``renamed_ids`` can write are not found again by their id, only by
#: position, PMID, DOI or URL.
MAX_HOLDERS = 9

#: In the payload of an event that joins a record to an article: it was not joined by its
#: link alone.
TITLES_COMPARED = "titles_compared"

_POSITION = ArticleSyncEvent.event_payload["position"].as_integer()
_FAMILY = func.split_part(ArticleSyncEvent.source_record_id, "#", 1)


@dataclass(frozen=True, slots=True)
class HeldId:
    """An id an article of the project holds, and what tells whether a row is the same record."""

    record_id: str
    article_id: UUID
    event_title_key: str | None  # of the title the source gave with the id
    article_title: str
    pmid: str | None
    doi: str | None  # as ``doi_match_key`` gives it
    event_id: UUID | None = None  # none for a row of the batch being written
    is_doubtful: bool = False  # see ``_is_doubtful``


@dataclass(frozen=True, slots=True)
class FileEvent:
    """What an import of a file has at a position: its id, and an article of the project."""

    event_id: UUID
    sync_run_id: UUID
    position: int
    record_id: str | None
    search_run_id: UUID | None
    is_doubtful: bool  # see ``_is_doubtful``
    article: StoredArticle


@dataclass(frozen=True, slots=True)
class StrongId:
    """A strong id an event gives to an article of the project."""

    event_id: UUID
    record_id: str
    article_id: UUID
    to_rename: bool  # it is in one of the runs that change source


def nth_id(base: str, n: int) -> str:
    """The id of the ``n``-th holder of ``base``."""
    return base if n == 1 else f"{base}#{n}"


def _any_of(values: Collection[str]) -> CollectionAggregate[bool]:
    """For ``column == _any_of(values)``, joined to the values rather than given their array.

    With the array itself the planner takes each of its thousands of ids for a stored row
    and scans the events instead of using their index.
    """
    return any_(select(func.unnest(literal(list(values), ARRAY(Text)))).scalar_subquery())


def _is_doubtful() -> ColumnElement[bool]:
    """Whether the event may join its record to another study's article.

    File imports once joined two records by an equal link alone. The event of such a join holds
    the lost record's title and id, so neither is the article's until the join is judged again.
    Only the events of a file have a position.
    """
    payload = ArticleSyncEvent.event_payload
    return func.coalesce(
        ArticleSyncEvent.status.in_(("skipped", "duplicate_in_request"))
        & payload.has_key("position")
        & not_(payload.has_key(TITLES_COMPARED)),
        false(),
    )


def _of_source(source: str, label: str) -> ColumnElement[bool]:
    """Runs of the source: their search's, or the import channel of one without a search."""
    return (func.coalesce(SearchRun.source, ArticleSyncRun.source) == source) & (
        func.coalesce(func.lower(SearchRun.source_label), "") == func.lower(label)
    )


class RecordIdRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def file_events(
        self, *, project_id: UUID, sha256: str, total: int, first: int, last: int
    ) -> list[FileEvent]:
        """What the project's imports of this very file have at ``first`` to ``last``.

        The same file is the same bytes and the same number of records. Oldest first.
        """
        rows = await self.db.execute(
            select(
                ArticleSyncEvent.id,
                ArticleSyncEvent.sync_run_id,
                _POSITION,
                ArticleSyncEvent.source_record_id,
                ArticleSyncRun.search_run_id,
                _is_doubtful(),
                *stored_article_columns(),
            )
            .select_from(ArticleSyncRun)
            .join(ArticleSyncEvent, ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
            .join(Article, Article.id == ArticleSyncEvent.article_id)
            .where(
                ArticleSyncRun.project_id == project_id,
                ArticleSyncRun.file_sha256 == sha256,
                ArticleSyncRun.total_received == total,
                Article.project_id == project_id,
                _POSITION.between(first, last),
            )
            .order_by(ArticleSyncEvent.processed_at, ArticleSyncEvent.id)
        )
        return [
            FileEvent(
                event_id, run_id, position, record_id, search_id, doubtful, StoredArticle(*article)
            )
            for event_id, run_id, position, record_id, search_id, doubtful, *article in rows
        ]

    async def held(
        self, *, project_id: UUID, source: str, label: str, bases: Collection[str]
    ) -> list[HeldId]:
        """Who holds each of ``bases``, or one of its suffixes, in the source; oldest first.

        ``source`` is a search's, with its ``label`` ('' without one) in any case, or the
        import channel of runs that have no search. A fingerprint is read as it is given.
        """
        ids = [
            nth_id(base, n)
            for base in bases
            for n in range(1, 2 if base.startswith(FINGERPRINT) else MAX_HOLDERS + 1)
        ]
        # Both steps are materialized, so the ids are read first and the articles by their
        # primary key. Just after a large import the planner still expects a handful of rows
        # in the project, and would read all its articles once per id found.
        found = (
            select(
                ArticleSyncEvent.id,
                ArticleSyncEvent.source_record_id,
                ArticleSyncEvent.article_id,
                ArticleSyncEvent.sync_run_id,
                ArticleSyncEvent.processed_at,
                ArticleSyncEvent.event_payload["title_key"].astext.label("title_key"),
                _is_doubtful().label("is_doubtful"),
            )
            .where(
                ArticleSyncEvent.project_id == project_id,
                ArticleSyncEvent.source_record_id == _any_of(ids),
            )
            .cte("found")
            .prefix_with("MATERIALIZED")
        )
        holders = (
            select(
                found,
                Article.project_id,
                Article.title,
                Article.pmid,
                doi_match_key(Article.doi).label("doi"),
            )
            .join(Article, Article.id == found.c.article_id)
            .cte("holders")
            .prefix_with("MATERIALIZED")
        )
        rows = await self.db.execute(
            select(
                holders.c.source_record_id,
                holders.c.article_id,
                holders.c.title_key,
                holders.c.title,
                holders.c.pmid,
                holders.c.doi,
                holders.c.id,
                holders.c.is_doubtful,
            )
            .join(ArticleSyncRun, ArticleSyncRun.id == holders.c.sync_run_id)
            .outerjoin(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
            .where(
                holders.c.project_id == project_id,
                _of_source(source, label),
            )
            .order_by(holders.c.processed_at, holders.c.id)
        )
        return [HeldId(*row) for row in rows.tuples()]

    async def kept_titles(
        self, project_id: UUID, article_ids: Collection[UUID]
    ) -> list[tuple[UUID, str]]:
        """The keys of the titles that sources gave these articles, doubtful joins left out."""
        if not article_ids:
            return []
        key = ArticleSyncEvent.event_payload["title_key"].astext
        wanted = select(func.unnest(literal(list(article_ids), ARRAY(PG_UUID(as_uuid=True)))))
        rows = await self.db.execute(
            select(ArticleSyncEvent.article_id, key)
            .where(
                ArticleSyncEvent.project_id == project_id,
                ArticleSyncEvent.article_id == any_(wanted.scalar_subquery()),
                key.is_not(None),
                not_(_is_doubtful()),
            )
            .distinct()
        )
        return [(article_id, title) for article_id, title in rows if article_id is not None]

    async def in_run(
        self, sync_run_id: UUID, bases: Collection[str]
    ) -> list[tuple[str, UUID | None, int]]:
        """The run's ids of these ``bases``, suffixed or not: id, article, position in the file."""
        rows = await self.db.execute(
            select(ArticleSyncEvent.source_record_id, ArticleSyncEvent.article_id, _POSITION).where(
                ArticleSyncEvent.sync_run_id == sync_run_id, _any_of(bases) == _FAMILY
            )
        )
        return [
            (record_id, article_id, position)
            for record_id, article_id, position in rows.tuples()
            if record_id is not None
        ]

    async def strong_ids(
        self, *, project_id: UUID, run_ids: Sequence[UUID], source: str, label: str
    ) -> list[StrongId]:
        """The strong ids of these runs, and who else holds one of their families in the source.

        Oldest first, and only of articles that are in the project now.
        """
        in_runs = ArticleSyncEvent.sync_run_id.in_(run_ids)
        # A window, not a join of the events with themselves; the articles are then read by
        # their primary key (see ``held``).
        events = (
            select(
                ArticleSyncEvent.id,
                ArticleSyncEvent.source_record_id,
                ArticleSyncEvent.article_id,
                ArticleSyncEvent.processed_at,
                in_runs.label("to_rename"),
                func.bool_or(in_runs).over(partition_by=_FAMILY).label("wanted"),
            )
            .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
            .outerjoin(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
            .where(
                ArticleSyncEvent.project_id == project_id,
                ArticleSyncEvent.source_record_id.is_not(None),
                *(not_(ArticleSyncEvent.source_record_id.startswith(weak)) for weak in WEAK),
                ArticleSyncEvent.article_id.is_not(None),
                or_(in_runs, _of_source(source, label)),
            )
            .subquery()
        )
        found = select(events).where(events.c.wanted).cte("found").prefix_with("MATERIALIZED")
        holders = (
            select(found, Article.project_id)
            .join(Article, Article.id == found.c.article_id)
            .cte("holders")
            .prefix_with("MATERIALIZED")
        )
        rows = await self.db.execute(
            select(
                holders.c.id,
                holders.c.source_record_id,
                holders.c.article_id,
                holders.c.to_rename,
            )
            .where(holders.c.project_id == project_id)
            .order_by(holders.c.processed_at, holders.c.id)
        )
        return [StrongId(*row) for row in rows.tuples()]

    async def rename(self, project_id: UUID, record_ids: Mapping[UUID, str]) -> None:
        """Write the new record id of each of these events, in one statement.

        It holds the articles before it reaches their events, as a deletion does. All of the
        project's: an import still adds events for others of them in the same transaction.
        """
        if not record_ids:
            return
        await DuplicateRepository(self.db).lock_articles(project_id=project_id)
        new = (
            func.unnest(
                literal(list(record_ids), ARRAY(PG_UUID(as_uuid=True))),
                literal(list(record_ids.values()), ARRAY(Text)),
            )
            .table_valued(column("event_id", PG_UUID(as_uuid=True)), column("record_id", Text))
            .render_derived()
        )
        await self.db.execute(
            update(ArticleSyncEvent)
            .where(ArticleSyncEvent.id == new.c.event_id)
            .values(source_record_id=new.c.record_id)
            .execution_options(synchronize_session=False)
        )

    async def give_to(
        self, project_id: UUID, moves: Mapping[UUID, tuple[UUID, str | None]]
    ) -> None:
        """Give each of these events to the article its record has now, in one statement.

        With the record's id there, or none to leave the event's own. It holds the articles
        first, as ``rename`` does.
        """
        if not moves:
            return
        await DuplicateRepository(self.db).lock_articles(project_id=project_id)
        ids = ARRAY(PG_UUID(as_uuid=True))
        new = (
            func.unnest(
                literal(list(moves), ids),
                literal([article_id for article_id, _ in moves.values()], ids),
                literal([record_id for _, record_id in moves.values()], ARRAY(Text)),
            )
            .table_valued(
                column("event_id", PG_UUID(as_uuid=True)),
                column("article_id", PG_UUID(as_uuid=True)),
                column("record_id", Text),
            )
            .render_derived()
        )
        await self.db.execute(
            update(ArticleSyncEvent)
            .where(ArticleSyncEvent.id == new.c.event_id)
            .values(
                article_id=new.c.article_id,
                source_record_id=func.coalesce(new.c.record_id, ArticleSyncEvent.source_record_id),
                event_payload=ArticleSyncEvent.event_payload.op("||")(
                    literal({TITLES_COMPARED: True}, JSONB)
                ),
            )
            .execution_options(synchronize_session=False)
        )
