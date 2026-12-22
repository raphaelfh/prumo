"""The protocol page: the live text with the numbers and marks that go with it."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.project import Project
from app.models.protocol_version import ProtocolVersion
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository, VersionFacts
from app.schemas.protocol import ProtocolRead
from app.services.project_ai_context import labels_for, review_question_of
from app.services.protocol_fields import changed_keys, document_of, field_values, snapshot_of
from app.services.protocol_history import ai_marked_fields, protocol_is_empty


@dataclass(frozen=True, slots=True)
class LiveState:
    """The stored protocol, the latest saved version it is measured against, and its history.

    ``stale`` is the fields the stored text changed since that version.
    """

    project: Project
    snapshot: dict[str, Any]
    latest: ProtocolVersion | None
    history: list[VersionFacts]
    stale: list[str]
    base_version: int


async def live_state(db: AsyncSession, project_id: UUID) -> LiveState:
    """Read the versions, then the project row, so a number never outlives its text.

    A save landing between the two reads leaves a row newer than the version read,
    which then reads as the next number, the one that save was given. The other
    order could pair the text of a state with the number of a later one.
    """
    versions = ProtocolVersionRepository(db)
    latest = await versions.latest(project_id)
    history = await versions.facts(project_id)
    project = await ProjectRepository(db).get_fresh(project_id)
    if project is None:
        raise NotFoundError("Project")
    snapshot = snapshot_of(project)
    stale = changed_keys(latest.snapshot, snapshot) if latest else []
    if latest is None:
        base_version = 1
    elif stale:
        base_version = latest.number + 1
    else:
        base_version = latest.number
    return LiveState(project, snapshot, latest, history, stale, base_version)


async def read_protocol(db: AsyncSession, project_id: UUID, *, can_edit: bool) -> ProtocolRead:
    state = await live_state(db, project_id)
    project = state.project
    return ProtocolRead(
        document=document_of(state.snapshot),
        version=state.latest.number if state.latest else None,
        base_version=state.base_version,
        revision=project.protocol_revision,
        can_edit=can_edit,
        is_empty=protocol_is_empty(field_values(state.snapshot), state.history),
        ai_fields=ai_marked_fields(state.history, state.stale),
        labels=labels_for(project.review_type),
        preview=review_question_of(project).text,
    )
