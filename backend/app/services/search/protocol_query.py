"""Which query the protocol's search text holds, and the text after a save.

The one place that derives where a query stands in the protocol: the page, the save, the
runs, the list, the report and the Word file ask it, and nothing else looks for a query in
that text.
A run also asks it which strategy a version number names, and whether it ran the protocol's.
It checks no membership: the caller has passed the project's gate. No query or protocol
text goes into a message or a log.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models.search_strategy_version import SearchStrategyVersion
from app.schemas.protocol import ProtocolFieldValue
from app.schemas.protocol_query import ProtocolQueryOrigin, ProtocolQueryRead
from app.schemas.search_run import MAX_QUERY_CHARS
from app.schemas.search_strategy import PeerReview, ReusedSource, StrategyDocument
from app.services.profile_names import profile_names
from app.services.protocol_fields import field_values
from app.services.protocol_history import changed_since
from app.services.protocol_page_service import LiveState, live_state
from app.services.search.render.protocol_fields import limit_fields
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import (
    CurrentStrategy,
    StrategyChangedError,
    StrategyUnreadableError,
    current_strategy,
    parse_document,
    saved_document,
    saved_row,
)

Placement = Literal["replace", "append"]
Block = tuple[int, int]

#: The longest protocol text a query is looked for in: the scan runs on the event loop. A
#: longer text counts as typed.
MAX_SCANNED_CHARS = 4 * MAX_QUERY_CHARS
#: How much of a query the database looks for, before the text is scanned here.
_PREFIX_CHARS = 200
_BREAKS = "\r\n"

_TEXT = "search_strategy"
_QUESTION = "protocol_metadata.review_question"
_DATABASES = "protocol_metadata.databases"


# =================== where a query stands ===================


def _core(query: str) -> str:
    """``query`` without the line breaks around it, which a paste often brings: they are
    no part of what is looked for, compared or written in the protocol."""
    return query.strip(_BREAKS)


def same_query(one: str, other: str) -> bool:
    """Whether two texts are the same query, whatever line breaks stand around them."""
    return _core(one) == _core(other)


def _next_place(text: str, query: str, at: int = 0) -> Block | None:
    """The first place, from ``at`` on, where ``query`` stands in ``text`` as whole lines.

    The line breaks on both sides are part of what is searched, so a long periodic text
    costs one pass and not one per repetition.
    """
    core = _core(query)
    if not core.strip() or len(text) > MAX_SCANNED_CHARS:
        return None
    # An index in ``framed`` is that of the line break before a place: the place's in ``text``.
    framed = f"\n{text}\n"
    start = framed.find(f"\n{core}\n", at)
    before = len(framed) - 1 if start == -1 else start + len(core)
    crlf = framed.find(f"\n{core}\r\n", at, before)
    start = start if crlf == -1 else crlf
    return None if start == -1 else (start, start + len(core))


def block_of(text: str, query: str) -> Block | None:
    """Where ``query`` stands in ``text`` as whole lines, when it does so exactly once."""
    place = _next_place(text, query)
    if place is None or _next_place(text, query, place[0] + 1) is not None:
        return None
    return place


def blocks_of(text: str, queries: Sequence[str]) -> list[Block | None]:
    """``block_of`` each of ``queries``; the same query is looked for once."""
    found = {core: block_of(text, core) for core in {_core(query) for query in queries}}
    return [found[_core(query)] for query in queries]


def _around(place: Block, blocks: Collection[Block | None]) -> list[Block]:
    """The ``blocks`` that ``place`` lies strictly inside."""
    return [o for o in blocks if o and o != place and o[0] <= place[0] and place[1] <= o[1]]


def pick_query(blocks: Sequence[Block | None]) -> int | None:
    """The first query whose block (``blocks_of``) is not strictly inside another's."""
    known = set(blocks)
    for index, block in enumerate(blocks):
        if block and not _around(block, known):
            return index
    return None


def stands_alone(text: str, query: str, blocks: Collection[Block | None]) -> bool:
    """Whether ``query`` stands in ``text`` as whole lines, not only inside one of ``blocks``."""
    known = set(blocks)
    at = 0
    while place := _next_place(text, query, at):
        around = _around(place, known)
        if not around:
            return True
        # Past every place inside the same block: at most one step for each block.
        at = max(end for _, end in around) - (place[1] - place[0]) + 1
    return False


def protocol_text_after(
    text: str,
    held: str | None,
    query: str,
    placement: Placement | None,
    longer: Sequence[str] = (),
) -> str | None:
    """The protocol's text once ``query`` is saved to it, or ``None``: typed, ask the person.

    ``held`` is the query the text holds now. ``longer``: the frozen queries that contain
    ``query``; only they can win over it once it is saved. The line breaks around ``query``
    are not written.
    """
    query = _core(query)

    def answers(after: str) -> bool:
        return pick_query(blocks_of(after, [query, *longer])) == 0

    if not text.strip():
        return query
    if held is not None and (block := block_of(text, held)):
        after = text[: block[0]] + query + text[block[1] :]
        if answers(after):
            return after
    if placement == "replace":
        return query
    after = f"{text}\n\nPubMed strategy:\n{query}"
    return after if placement == "append" and answers(after) else None


# =================== which one the protocol holds ===================


@dataclass(frozen=True)
class QuerySource:
    """The strategy a query of the protocol came from."""

    query_text: str
    strategy_version: int
    #: Raw for a frozen row: a match needs only its text (``document_of_source`` reads it).
    stored: StrategyDocument | dict[str, Any] = field(repr=False)
    saved_at: datetime | None  # None: the working query
    saved_by: UUID | None


@dataclass(frozen=True)
class ProtocolQuery:
    """``source`` is set only when ``origin`` is ``saved``."""

    origin: ProtocolQueryOrigin
    source: QuerySource | None
    #: The working query stands in the text, also when a newer frozen one is the answer.
    holds_working: bool = False


def _prefix(query: ColumnElement[str] | InstrumentedAttribute[str]) -> ColumnElement[str]:
    """The start of a stored query. A search for the whole of a long one can take seconds."""
    return func.left(func.btrim(query, _BREAKS), _PREFIX_CHARS)


async def find_query(
    db: AsyncSession, project_id: UUID, text: str, working: CurrentStrategy | None
) -> ProtocolQuery:
    """The query ``text`` holds: the newest frozen one, else the ``working`` one.

    A query inside the block of a longer one never wins. At most two statements.
    """
    if not text.strip():
        return ProtocolQuery("none", None)
    if len(text) > MAX_SCANNED_CHARS:
        return ProtocolQuery("typed", None)
    versions = SearchStrategyVersion
    rows = (
        await db.execute(
            select(
                versions.id,
                versions.query_text,
                versions.strategy_version,
                versions.created_at,
                versions.created_by,
            )
            .where(
                versions.project_id == project_id,
                func.strpos(text, _prefix(versions.query_text)) > 0,
            )
            .order_by(versions.created_at.desc(), versions.id.desc())
        )
    ).all()
    queries = [row.query_text for row in rows] + ([working.query_text] if working else [])
    blocks = blocks_of(text, queries)
    holds_working = working is not None and stands_alone(text, working.query_text, blocks)
    picked = pick_query(blocks)
    if picked is None:
        return ProtocolQuery("typed", None, holds_working)
    if picked < len(rows):
        row = rows[picked]
        stored = (
            await db.execute(
                select(versions.document).where(
                    versions.id == row.id, versions.project_id == project_id
                )
            )
        ).scalar_one()
        source = QuerySource(
            query_text=row.query_text,
            strategy_version=row.strategy_version,
            stored=stored,
            saved_at=row.created_at,
            saved_by=row.created_by,
        )
    else:
        assert working is not None
        source = QuerySource(
            query_text=working.query_text,
            strategy_version=working.version,
            stored=working.document,
            saved_at=None,
            saved_by=None,
        )
    return ProtocolQuery("saved", source, holds_working)


async def longer_queries(db: AsyncSession, project_id: UUID, query: str) -> list[str]:
    """The project's frozen queries that contain ``query`` and are not it."""
    versions = SearchStrategyVersion
    core = _core(query)
    stored = await db.scalars(
        select(versions.query_text)
        .where(
            versions.project_id == project_id,
            func.strpos(versions.query_text, core[:_PREFIX_CHARS]) > 0,
        )
        .distinct()
    )
    return [text for text in stored if core in text and not same_query(text, core)]


def document_of_source(source: QuerySource) -> StrategyDocument:
    """The document the query was printed from; ``StrategyUnreadableError`` for a newer one."""
    return parse_document(source.stored) if isinstance(source.stored, dict) else source.stored


# =================== what a run runs ===================


@dataclass(frozen=True)
class Runnable:
    """The strategy a run was asked for, and its PubMed query."""

    document: StrategyDocument = field(repr=False)
    query_text: str = field(repr=False)


async def runnable(
    db: AsyncSession, project_id: UUID, version: int, *, query: str | None = None
) -> Runnable:
    """The strategy at ``version``, stored or frozen; with ``query``, only one with that text.

    A frozen row keeps the text it was saved with: it is not printed again, so it still runs
    when this code prints its document differently. Else ``StrategyChangedError``.
    """
    row = await saved_row(db, project_id)
    # The version first: a newer document may have a shape this code does not know.
    if row is not None and row.row_version == version:
        document = parse_document(row.document)
        printed = render_query(document)
        if query is None or printed == query:
            return Runnable(document, printed)
    versions = SearchStrategyVersion
    frozen = select(versions.document, versions.query_text).where(
        versions.project_id == project_id, versions.strategy_version == version
    )
    if query is not None:
        frozen = frozen.where(versions.query_text == query)
    newest = frozen.order_by(versions.created_at.desc(), versions.id.desc()).limit(1)
    found = (await db.execute(newest)).first()
    if found is None:
        raise StrategyChangedError()
    return Runnable(parse_document(found.document), found.query_text)


def _same_document(source: QuerySource, document: StrategyDocument) -> bool:
    try:
        return document_of_source(source) == document
    except StrategyUnreadableError:
        return False


async def run_snapshot(
    db: AsyncSession, project_id: UUID, version: int, ran: Runnable, *, by_document: bool = False
) -> dict[str, Any]:
    """What a search keeps of the strategy it ran.

    ``protocol_version`` is set when what ran is what the protocol holds. ``by_document``:
    for a source that prints its own expression, where the same document is enough.
    """
    state = await live_state(db, project_id)
    try:
        working = await current_strategy(db, project_id)
    except StrategyUnreadableError:
        working = None
    source = (await find_query(db, project_id, protocol_text(state), working)).source
    held = source is not None and (
        same_query(ran.query_text, source.query_text)
        or (
            by_document
            and (
                _same_document(source, ran.document)
                or same_query(render_query(ran.document), source.query_text)
            )
        )
    )
    return {
        "row_version": version,
        "document": ran.document.model_dump(mode="json"),
        "protocol_version": version_holding(state) if held else None,
    }


# =================== the read ===================


def protocol_text(state: LiveState) -> str:
    value = field_values(state.snapshot)[_TEXT]
    return value if isinstance(value, str) else ""


def version_holding(state: LiveState) -> int | None:
    """The protocol version that wrote the live search text.

    ``None`` without a version, when the text was changed outside the versions since the
    latest one, and for a blank text that no version emptied. A text older than every
    version is the first one's.
    """
    if not state.history or _TEXT in state.stale:
        return None
    for version in reversed(state.history):
        if _TEXT in version.changed_fields:
            return version.number
    return state.history[0].number if protocol_text(state).strip() else None


def _question_changed(state: LiveState, number: int | None) -> bool:
    return number is not None and any(
        key == _QUESTION or key.startswith("picots.")
        for key in changed_since(state.history, number)
    )


def _names(value: ProtocolFieldValue) -> list[str]:
    return value if isinstance(value, list) else []


async def read_protocol_query(db: AsyncSession, project_id: UUID) -> ProtocolQueryRead:
    """The query the protocol holds, with its document and the version that wrote the text."""
    state = await live_state(db, project_id)
    text = protocol_text(state)
    found = await find_query(db, project_id, text, await current_strategy(db, project_id))
    source = found.source
    document = document_of_source(source) if source else None
    saved_by = source.saved_by if source else None
    names = await profile_names(db, {saved_by}) if saved_by else {}
    number = version_holding(state)
    return ProtocolQueryRead(
        origin=found.origin,
        query_text=source.query_text if source else None,
        strategy_version=source.strategy_version if source else None,
        document=document,
        saved_at=source.saved_at if source else None,
        saved_by_name=names.get(saved_by) if saved_by else None,
        written=limit_fields(document) if document else None,
        databases=_names(field_values(state.snapshot)[_DATABASES]),
        protocol_text=text if text.strip() else "",
        protocol_version=number,
        question_changed=source is not None and _question_changed(state, number),
    )


# =================== the report ===================


@dataclass(frozen=True)
class StrategyFacts:
    """What the strategy tells beside its query."""

    known_articles: int
    reused: list[ReusedSource] = field(repr=False)
    reused_from: Literal["protocol", "working"]
    peer_review: PeerReview | None = field(repr=False)


@dataclass(frozen=True)
class ReportStrategy:
    """What the protocol and the strategy say of the search, for the search report."""

    title: str
    databases: list[str]
    other_methods: str | None = field(repr=False)
    unpublished_studies: str | None = field(repr=False)
    strategy: StrategyFacts | None  # None: there is none, or it is ``unreadable``
    unreadable: bool


async def _strategy_facts(db: AsyncSession, project_id: UUID, text: str) -> StrategyFacts | None:
    """The strategy's facts, each from where the Search view takes it.

    Known articles and a peer review are often added after the save to the protocol, so the
    working document is asked first, also while it has nothing to search.
    """
    saved = await saved_document(db, project_id)
    working = saved[0] if saved else None
    source = (await find_query(db, project_id, text, await current_strategy(db, project_id))).source
    held = document_of_source(source) if source else None
    first, printed = working or held, held or working
    if first is None or printed is None:
        return None
    return StrategyFacts(
        known_articles=len(first.known_articles),
        reused=printed.reused,
        reused_from="protocol" if held else "working",
        peer_review=first.peer_review or (held.peer_review if held else None),
    )


async def report_strategy(db: AsyncSession, project_id: UUID) -> ReportStrategy:
    """What the protocol holds for the report. A strategy that cannot be read is told as such,
    and the protocol's own fields still come."""
    state = await live_state(db, project_id)
    values = field_values(state.snapshot)

    def written(key: str) -> str | None:
        value = values[key]
        return value if isinstance(value, str) and value.strip() else None

    strategy, unreadable = None, False
    try:
        strategy = await _strategy_facts(db, project_id, protocol_text(state))
    except StrategyUnreadableError:
        unreadable = True
    return ReportStrategy(
        title=written("review_title") or state.project.name,
        databases=_names(values[_DATABASES]),
        other_methods=written("protocol_metadata.other_id_methods"),
        unpublished_studies=written("protocol_metadata.unpublished_studies"),
        strategy=strategy,
        unreadable=unreadable,
    )
