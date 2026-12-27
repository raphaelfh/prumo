"""Save the search strategy to the protocol: its query, its limits and the fields sent.

One transaction, the project locked before the strategy: at most one protocol version, and
a frozen copy of the strategy the query came from. The caller has checked the manager role
and commits. No text of a query or of the protocol goes into a message or a log: a 409
carries it in ``details``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import cast
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.models.search_strategy_version import SearchStrategyVersion
from app.schemas.protocol import (
    ProtocolClash,
    ProtocolFieldValue,
    ProtocolRead,
    ProtocolRefusalCode,
    ProtocolSearchSave,
)
from app.schemas.search_strategy import ProtocolLimitFields
from app.services.project_protocol import write_project_columns
from app.services.protocol_fields import (
    SEARCH_KEYS,
    field_values,
    merged_columns,
    submitted_values,
)
from app.services.protocol_page_service import (
    ProtocolConflictError,
    checked_edits,
    kept_values,
    live_state,
    read_protocol,
)
from app.services.protocol_version_service import VersionActor, versioned_write
from app.services.search.protocol_query import (
    document_of_source,
    find_query,
    longer_queries,
    protocol_text_after,
)
from app.services.search.render.protocol_fields import limit_fields
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import CurrentStrategy, strategy_at

_TEXT = "search_strategy"
#: The protocol fields the strategy's limits fill, by their name in ``ProtocolLimitFields``.
_LIMITS = {name: f"protocol_metadata.{name}" for name in ProtocolLimitFields.model_fields}
LIMIT_KEYS = frozenset(_LIMITS.values())


def _limits(
    new: ProtocolLimitFields,
    before: ProtocolLimitFields,
    stored: Mapping[str, ProtocolFieldValue],
    sent: Mapping[str, ProtocolFieldValue],
) -> dict[str, ProtocolFieldValue]:
    """The limits to write: a new one always, and a blank over one only the last save wrote.

    A field the person sent, and one typed over since a limit was there, are left out.
    """
    written: dict[str, ProtocolFieldValue] = {}
    for name, key in _LIMITS.items():
        if key in sent:
            continue
        value: str | None = getattr(new, name)
        if value is not None:
            written[key] = value
        elif stored[key] == getattr(before, name):
            written[key] = ""
    return written


async def _newest_version(db: AsyncSession, project_id: UUID) -> int | None:
    """The strategy version of the row frozen last."""
    versions = SearchStrategyVersion
    newest: int | None = await db.scalar(
        select(versions.strategy_version)
        .where(versions.project_id == project_id)
        .order_by(versions.created_at.desc(), versions.id.desc())
        .limit(1)
    )
    return newest


async def save_to_protocol(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, body: ProtocolSearchSave
) -> ProtocolRead:
    """Write the strategy ``body`` names into the protocol, with the fields sent.

    Nothing is written after a refusal, and nothing by the same request sent again.
    """
    sent = submitted_values(body.fields)
    if outside := [key for key in sent if key not in SEARCH_KEYS - {_TEXT}]:
        raise ValidationError(
            f"These fields are not saved with the search: {', '.join(outside)}", field="fields"
        )
    kept = kept_values(body.keep, SEARCH_KEYS)

    async def write() -> None:
        state = await live_state(db, project_id)
        document = await strategy_at(db, project_id, body.strategy_version, for_update=True)
        query = render_query(document)
        if not query.strip():
            raise ValidationError(
                "This strategy has nothing to search yet.", field="strategy_version"
            )
        if document.mode == "blocks" and LIMIT_KEYS & sent.keys():
            raise ValidationError(
                "Dates and languages come from the strategy's limits.", field="fields"
            )
        stored = field_values(state.snapshot)
        text = cast("str", stored[_TEXT])
        working = CurrentStrategy(
            query_text=query, version=body.strategy_version, mode=document.mode, document=document
        )
        held = (await find_query(db, project_id, text, working)).source
        after = protocol_text_after(
            text,
            held.query_text if held else None,
            query,
            body.placement,
            await longer_queries(db, project_id, query),
        )
        # Not checked with ``find_query``: the row of this save, which will win, is not there yet.
        if after is None:
            raise ProtocolConflictError(
                code=ProtocolRefusalCode.STRATEGY_TEXT_TYPED,
                base_version=state.base_version,
                clashes=[ProtocolClash(key=_TEXT, current=text)],
            )
        before = limit_fields(document_of_source(held)) if held else ProtocolLimitFields()
        limits = _limits(limit_fields(document), before, stored, sent)
        edits = await checked_edits(
            db,
            project_id,
            state,
            base_version=body.base_version,
            sent=sent,
            kept=kept,
            computed={_TEXT: after} | limits,
        )
        if edits or await _newest_version(db, project_id) != body.strategy_version:
            db.add(
                SearchStrategyVersion(
                    project_id=project_id,
                    strategy_version=body.strategy_version,
                    document=document.model_dump(mode="json"),
                    query_text=query,
                    created_by=user_id,
                )
            )
        if edits:
            await write_project_columns(
                db, state.project, columns=merged_columns(state.snapshot, edits)
            )

    await versioned_write(
        db, project_id, actor=VersionActor(user_id=user_id), write=write, note=body.note
    )
    return await read_protocol(db, project_id, can_edit=True)
