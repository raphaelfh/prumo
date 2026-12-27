"""The search strategy of a project: the page it is built on, its save and its reads.

No text of a term, query or article goes into a message or a log: the 409 of a save
carries it in ``details``, which the error handler does not log. The protocol is read
only through ``protocol_facts``, and nothing here writes it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID

from fastapi import status
from pydantic import TypeAdapter
from pydantic import ValidationError as SchemaError
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.dml import ReturningInsert, ReturningUpdate

from app.core.error_handler import AppError, ValidationError
from app.models.search_strategy import SearchStrategy
from app.schemas.common import ApiErrorCode
from app.schemas.search_run import MAX_QUERY_CHARS
from app.schemas.search_strategy import (
    ConceptProposal,
    StrategyDocument,
    StrategyPageRead,
    StrategyRead,
)
from app.services.profile_names import profile_names
from app.services.protocol_facts_service import protocol_facts
from app.services.search.preview import may_search
from app.services.search.render.protocol_fields import limit_fields
from app.services.search.render.pubmed import render_query

_DOCUMENT: TypeAdapter[StrategyDocument] = TypeAdapter(StrategyDocument)
#: The elements whose concept starts switched on.
_SUGGESTED = ("population", "index_models")


class StrategyChangedError(AppError):
    """The stored strategy is not the version the caller works from."""

    def __init__(self, details: dict[str, object] | None = None) -> None:
        super().__init__(
            code=ApiErrorCode.STRATEGY_CHANGED.value,
            message="This strategy was changed elsewhere.",
            status_code=status.HTTP_409_CONFLICT,
            details=details,
        )


class StrategyUnreadableError(AppError):
    """The stored document has a shape this code does not know."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.SERVICE_UNAVAILABLE.value,
            message=(
                "This strategy was saved by a newer version of prumo. "
                "Reload the page in a few minutes."
            ),
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


@dataclass(frozen=True)
class CurrentStrategy:
    """The query of the saved strategy (``docs/reference/current-strategy.md``)."""

    query_text: str
    version: int
    mode: Literal["blocks", "text"]
    #: What the query is printed from, for a source that prints its own. Not part of equality.
    document: StrategyDocument | None = field(default=None, compare=False, repr=False)


async def saved_row(
    db: AsyncSession, project_id: UUID, *, for_update: bool = False
) -> SearchStrategy | None:
    """The stored row, its document not parsed. No role is checked: the caller has done it."""
    query = (
        select(SearchStrategy)
        .where(SearchStrategy.project_id == project_id)
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update()
    return (await db.execute(query)).scalar_one_or_none()


def parse_document(raw: dict[str, Any]) -> StrategyDocument:
    """A stored document, or ``StrategyUnreadableError`` when this code cannot read it."""
    try:
        return _DOCUMENT.validate_python(raw)
    except SchemaError:
        # Not chained: the schema error repeats the stored text.
        raise StrategyUnreadableError() from None


async def _read(db: AsyncSession, row: SearchStrategy) -> StrategyRead:
    document = parse_document(row.document)
    names = await profile_names(db, {row.updated_by})
    return StrategyRead(
        row_version=row.row_version,
        document=document,
        query_text=render_query(document),
        updated_at=row.updated_at,
        updated_by_name=names.get(row.updated_by),
        protocol_fields=limit_fields(document),
    )


async def read_page(db: AsyncSession, *, project_id: UUID, user_id: UUID) -> StrategyPageRead:
    """The saved strategy and what the protocol proposes. The caller has checked membership."""
    row = await saved_row(db, project_id)
    facts = await protocol_facts(db, project_id)
    return StrategyPageRead(
        strategy=None if row is None else await _read(db, row),
        concepts=[
            ConceptProposal(
                element=element.key,
                name=element.label,
                description=element.description or "",
                suggested=element.key in _SUGGESTED,
            )
            for element in facts.elements
        ],
        keywords=list(facts.keywords),
        can_review=await may_search(db, project_id, user_id),
    )


async def save_strategy(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    row_version: int | None,
    document: StrategyDocument,
) -> StrategyRead:
    """Save ``document`` over ``row_version`` (``None``: the first save), and commit.

    When another version is stored: an equal document is answered as saved, so a save
    sent again after its answer was lost is not a conflict; any other raises
    ``StrategyChangedError``. The caller has checked the reviewer role.
    """
    query_text = render_query(document)
    if len(query_text) > MAX_QUERY_CHARS:
        raise ValidationError(f"The query is longer than {MAX_QUERY_CHARS:,} characters.")
    stored = document.model_dump(mode="json")
    write: ReturningInsert[tuple[SearchStrategy]] | ReturningUpdate[tuple[SearchStrategy]]
    if row_version is None:
        write = (
            insert(SearchStrategy)
            .values(project_id=project_id, document=stored, created_by=user_id, updated_by=user_id)
            .on_conflict_do_nothing(index_elements=["project_id"])
            .returning(SearchStrategy)
        )
    else:
        write = (
            update(SearchStrategy)
            .where(
                SearchStrategy.project_id == project_id,
                SearchStrategy.row_version == row_version,
            )
            .values(document=stored, row_version=row_version + 1, updated_by=user_id)
            .returning(SearchStrategy)
        )
    row = (
        await db.execute(write, execution_options={"populate_existing": True})
    ).scalar_one_or_none()
    if row is not None:
        saved = await _read(db, row)
        await db.commit()
        return saved

    other = await saved_row(db, project_id)
    if other is None:
        raise StrategyChangedError()
    current = await _read(db, other)
    if current.document.model_dump(mode="json") == stored:
        return current
    raise StrategyChangedError(
        {"current": current.model_dump(mode="json"), "your_query_text": query_text}
    )


async def current_strategy(db: AsyncSession, project_id: UUID) -> CurrentStrategy | None:
    """The saved query, or ``None`` without a strategy or with nothing to search.

    Reads only. No membership is checked: the caller has passed the project's gate.
    """
    row = await saved_row(db, project_id)
    if row is None:
        return None
    document = parse_document(row.document)
    query_text = render_query(document)
    if not query_text:
        return None
    return CurrentStrategy(
        query_text=query_text, version=row.row_version, mode=document.mode, document=document
    )


async def saved_document(db: AsyncSession, project_id: UUID) -> tuple[StrategyDocument, int] | None:
    """The saved document and its version, also when it has nothing to search yet.

    Reads only. No membership is checked: the caller has done it.
    """
    row = await saved_row(db, project_id)
    return None if row is None else (parse_document(row.document), row.row_version)


async def strategy_at(
    db: AsyncSession, project_id: UUID, version: int, *, for_update: bool = False
) -> StrategyDocument:
    """The stored document when it is still ``version``, else ``StrategyChangedError``.

    No role is checked: the caller has done it (``ensure_can_search``, or the route's guard).
    ``for_update`` holds the strategy to the end of the transaction; the project row is
    locked before it.
    """
    row = await saved_row(db, project_id, for_update=for_update)
    # Before the document is read: a newer one may have a shape this code does not know.
    if row is None or row.row_version != version:
        raise StrategyChangedError()
    return parse_document(row.document)
