"""Which query the protocol's search text holds, and the text after a save.

The one place that derives where a query stands in the protocol: the page, the save, the
runs, the list and the Word file ask it, and nothing else looks for a query in that text.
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

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.search_strategy_version import SearchStrategyVersion
from app.schemas.protocol_query import ProtocolQueryOrigin, ProtocolQueryRead
from app.schemas.search_strategy import StrategyDocument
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
    saved_row,
)

Placement = Literal["replace", "append"]
Block = tuple[int, int]

_TEXT = "search_strategy"
_QUESTION = "protocol_metadata.review_question"


# =================== where a query stands ===================


def _places(text: str, query: str) -> list[Block]:
    """Every place where ``query`` stands in ``text`` as whole lines."""
    if not query.strip():
        return []
    found: list[Block] = []
    at = text.find(query)
    while at != -1:
        end = at + len(query)
        starts_a_line = at == 0 or text[at - 1] == "\n"
        if starts_a_line and (end == len(text) or text.startswith(("\n", "\r\n"), end)):
            found.append((at, end))
        at = text.find(query, at + 1)
    return found


def block_of(text: str, query: str) -> Block | None:
    """Where ``query`` stands in ``text`` as whole lines, when it does so exactly once."""
    places = _places(text, query)
    return places[0] if len(places) == 1 else None


def _inside(place: Block, blocks: Collection[Block]) -> bool:
    return any(o != place and o[0] <= place[0] and place[1] <= o[1] for o in blocks)


def pick_query(text: str, queries: Sequence[str]) -> int | None:
    """The first of ``queries`` whose block is not strictly inside the block of another."""
    blocks = [block_of(text, query) for query in queries]
    known = {block for block in blocks if block}
    for index, block in enumerate(blocks):
        if block and not _inside(block, known):
            return index
    return None


def stands_alone(text: str, query: str, others: Sequence[str]) -> bool:
    """Whether ``query`` stands in ``text`` as whole lines, not only inside one of ``others``."""
    known = {block for other in others if (block := block_of(text, other))}
    return any(not _inside(place, known) for place in _places(text, query))


def protocol_text_after(
    text: str,
    held: str | None,
    query: str,
    placement: Placement | None,
    longer: Sequence[str] = (),
) -> str | None:
    """The protocol's text once ``query`` is saved to it, or ``None``: typed, ask the person.

    ``held`` is the query the text holds now. ``longer``: the frozen queries that contain
    ``query``; only they can win over it once it is saved.
    """

    def answers(after: str) -> bool:
        return pick_query(after, [query, *longer]) == 0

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


async def find_query(
    db: AsyncSession, project_id: UUID, text: str, working: CurrentStrategy | None
) -> ProtocolQuery:
    """The query ``text`` holds: the newest frozen one, else the ``working`` one.

    A query inside the block of a longer one never wins. At most two statements.
    """
    if not text.strip():
        return ProtocolQuery("none", None)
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
                func.strpos(text, versions.query_text) > 0,
            )
            .order_by(versions.created_at.desc(), versions.id.desc())
        )
    ).all()
    frozen = [row.query_text for row in rows]
    holds_working = working is not None and stands_alone(text, working.query_text, frozen)
    picked = pick_query(text, [*frozen, working.query_text] if working else frozen)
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
            # Without a document, ``document_of_source`` refuses it as unreadable.
            stored=working.document or {},
            saved_at=None,
            saved_by=None,
        )
    return ProtocolQuery("saved", source, holds_working)


async def longer_queries(db: AsyncSession, project_id: UUID, query: str) -> list[str]:
    """The project's frozen queries that contain ``query`` and are not it."""
    versions = SearchStrategyVersion
    return list(
        await db.scalars(
            select(versions.query_text).where(
                versions.project_id == project_id,
                func.strpos(versions.query_text, query) > 0,
                versions.query_text != query,
            )
        )
    )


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
    source = (await find_query(db, project_id, _protocol_text(state), working)).source
    held = source is not None and (
        ran.query_text == source.query_text
        or (
            by_document
            and (
                _same_document(source, ran.document)
                or render_query(ran.document) == source.query_text
            )
        )
    )
    return {
        "row_version": version,
        "document": ran.document.model_dump(mode="json"),
        "protocol_version": version_holding(state) if held else None,
    }


# =================== the read ===================


def _protocol_text(state: LiveState) -> str:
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
    return state.history[0].number if _protocol_text(state).strip() else None


def _question_changed(state: LiveState, number: int | None) -> bool:
    return number is not None and any(
        key == _QUESTION or key.startswith("picots.")
        for key in changed_since(state.history, number)
    )


async def read_protocol_query(db: AsyncSession, project_id: UUID) -> ProtocolQueryRead:
    """The query the protocol holds, with its document and the version that wrote the text."""
    state = await live_state(db, project_id)
    text = _protocol_text(state)
    found = await find_query(db, project_id, text, await current_strategy(db, project_id))
    source = found.source
    document = document_of_source(source) if source else None
    saved_by = source.saved_by if source else None
    names = await profile_names(db, {saved_by}) if saved_by else {}
    databases = field_values(state.snapshot)["protocol_metadata.databases"]
    number = version_holding(state)
    return ProtocolQueryRead(
        origin=found.origin,
        query_text=source.query_text if source else None,
        strategy_version=source.strategy_version if source else None,
        document=document,
        saved_at=source.saved_at if source else None,
        saved_by_name=names.get(saved_by) if saved_by else None,
        written=limit_fields(document) if document else None,
        databases=databases if isinstance(databases, list) else [],
        protocol_text=text if text.strip() else "",
        protocol_version=number,
        question_changed=source is not None and _question_changed(state, number),
    )
