"""The reads behind the protocol's Word file, in order, as plain values.

It checks no membership: the caller has passed the gate. It writes nothing; the caller
commits to release the project row, and renders after that.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.schemas.common import ApiErrorCode
from app.services.exports.protocol.docx_file import Block
from app.services.protocol_fields import field_values
from app.services.protocol_history import ai_drafts, protocol_is_empty, review_type_chosen
from app.services.protocol_marks import changes_since, standing_of
from app.services.protocol_page_service import live_state, page_labels
from app.services.protocol_version_service import owned_protocol_version
from app.services.protocol_word_content import WordInputs, document_title, word_blocks
from app.services.search.strategy import (
    CurrentStrategy,
    StrategyUnreadableError,
    current_strategy,
)


@dataclass(frozen=True, slots=True)
class WordFile:
    title: str
    blocks: tuple[Block, ...]
    filename: str
    version: int | None


async def _saved_query(
    db: AsyncSession, project_id: UUID
) -> CurrentStrategy | Literal["unreadable"] | None:
    """A strategy saved by a newer prumo does not stop the file; any other error does."""
    try:
        return await current_strategy(db, project_id)
    except StrategyUnreadableError:
        return "unreadable"


async def protocol_word(db: AsyncSession, project_id: UUID, *, now: datetime) -> WordFile:
    # One consistent read. Every save, draft, agent write and mark takes the project row
    # FOR UPDATE first, so none lands until this transaction ends. Without the lock a save
    # between the reads would print as a change made outside prumo.
    await ProjectRepository(db).settings_for_share(project_id)
    marks = await ProtocolMarkRepository(db).marks(project_id)
    current = standing_of(marks, None)
    state = await live_state(db, project_id)
    values = field_values(state.snapshot)
    if protocol_is_empty(values, state.history):
        raise AppError(
            code=ApiErrorCode.PROTOCOL_EMPTY,
            message="The protocol has no text yet.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if current.final is not None:
        marked = await owned_protocol_version(
            db, project_id=project_id, number=current.final.version
        )
        current = replace(current, marked=marked.snapshot)
    review_type = values["review_type"]
    version = state.latest.number if state.latest else None
    living = "protocol_metadata.is_living_review"
    written = await ProtocolDraftRepository(db).written_by(project_id)
    first = state.history[0] if state.history else None
    inputs = WordInputs(
        project_name=state.project.name,
        values=values,
        labels=page_labels(review_type if isinstance(review_type, str) else None),
        type_chosen=review_type_chosen(review_type, history=state.history, stale=state.stale),
        living_set=living in state.stale or any(living in v.changed_fields for v in state.history),
        standing=current,
        final_since=next((m for m in reversed(marks) if m.kind == "final"), None)
        if current.final
        else None,
        changed_since=tuple(changes_since(current.marked, state.snapshot))
        if current.marked is not None
        else (),
        version=version,
        saved_at=state.latest.created_at if state.latest else None,
        outside=bool(state.stale),
        now=now,
        drafts=ai_drafts(state.history, state.stale),
        written_by={draft.version: draft for draft in written},
        recorded_from=first.created_at if first and first.origin == "baseline" else None,
        strategy=await _saved_query(db, project_id),
    )
    return WordFile(
        title=document_title(inputs),
        blocks=tuple(word_blocks(inputs)),
        filename="protocol.docx" if version is None else f"protocol-v{version}.docx",
        version=version,
    )
