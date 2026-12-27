"""The reads behind the protocol's Word file, in order, as plain values.

It checks no membership: the caller has passed the gate. It writes nothing; the caller
commits to release the project row, and renders after that.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository, VersionFacts
from app.schemas.common import ApiErrorCode
from app.services.exports.protocol.docx_file import Block
from app.services.protocol_amendments import amendments, versions_compared
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values
from app.services.protocol_history import (
    AI_ORIGINS,
    ai_drafts,
    protocol_is_empty,
    review_type_chosen,
)
from app.services.protocol_labels import gap_fields
from app.services.protocol_marks import changes_since, standing_of
from app.services.protocol_page_service import live_state, page_labels
from app.services.protocol_word_content import WordInputs, document_title, word_blocks
from app.services.screening_policy import screening_began_at
from app.services.search.protocol_query import find_query, protocol_text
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


async def _working_query(
    db: AsyncSession, project_id: UUID
) -> CurrentStrategy | Literal["unreadable"] | None:
    """A strategy saved by a newer prumo does not stop the file; any other error does."""
    try:
        return await current_strategy(db, project_id)
    except StrategyUnreadableError:
        return "unreadable"


def _read_for_history(history: Sequence[VersionFacts]) -> list[VersionFacts]:
    """The versions whose text the history alone does not tell enough about: the AI ones,
    and the baseline."""
    return [
        version
        for index, version in enumerate(history)
        if version.origin in AI_ORIGINS or (index == 0 and version.origin == "baseline")
    ]


def _left_empty(
    history: Sequence[VersionFacts], stored: Mapping[int, Mapping[str, Any]]
) -> tuple[dict[int, set[str]], datetime | None]:
    """The fields each AI version left empty, and since when changes are recorded. The
    latter is ``None`` when the baseline held no text: nothing was there to record."""
    read = _read_for_history(history)
    gaps = {
        version.number: gap_fields(field_values(stored[version.number]), version.changed_fields)
        for version in read
    }
    blanked = {
        version.number: gaps[version.number].intersection(version.changed_fields)
        for version in read
        if version.origin in AI_ORIGINS
    }
    first = next((version for version in read if version.origin == "baseline"), None)
    had_text = first is not None and any(
        field.kind != "switch" and field.key not in gaps[first.number] for field in PROTOCOL_FIELDS
    )
    return blanked, first.created_at if first is not None and had_text else None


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
    began = await screening_began_at(db, project_id)
    # One read for every stored text the file needs. The numbers come from the project's
    # own history and marks.
    stored = await ProtocolVersionRepository(db).snapshots(
        project_id,
        {version.number for version in _read_for_history(state.history)}
        | versions_compared(state.history, marks, began),
    )
    if current.final is not None:
        current = replace(current, marked=stored[current.final.version])
    review_type = values["review_type"]
    version = state.latest.number if state.latest else None
    living = "protocol_metadata.is_living_review"
    written = await ProtocolDraftRepository(db).written_by(project_id)
    blanked, recorded_from = _left_empty(state.history, stored)
    working = await _working_query(db, project_id)
    found = await find_query(
        db,
        project_id,
        protocol_text(state),
        working if isinstance(working, CurrentStrategy) else None,
    )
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
        drafts=ai_drafts(state.history, state.stale, blanked),
        written_by={draft.version: draft for draft in written},
        recorded_from=recorded_from,
        strategy=working,
        working_in_protocol=found.holds_working,
        amendments=amendments(state, marks, began=began, stored=stored, history_from=recorded_from),
    )
    return WordFile(
        title=document_title(inputs),
        blocks=tuple(word_blocks(inputs)),
        filename="protocol.docx" if version is None else f"protocol-v{version}.docx",
        version=version,
    )
