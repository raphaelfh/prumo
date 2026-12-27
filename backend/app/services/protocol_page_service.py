"""The protocol page: the live text with the numbers and marks that go with it."""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from types import MappingProxyType
from typing import Any
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError, ValidationError
from app.models.project import Project
from app.models.protocol_version import ProtocolVersion
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository, VersionFacts
from app.schemas.protocol import (
    ProtocolClash,
    ProtocolFieldsWrite,
    ProtocolFieldValue,
    ProtocolRead,
    ProtocolRefusalCode,
    ProtocolRefusalDetails,
)
from app.schemas.protocol_mark import ProtocolFinalMark, ProtocolMarks
from app.services.project_ai_context import labels_for, review_question_of
from app.services.project_protocol import write_project_columns
from app.services.protocol_fields import (
    PROTOCOL_FIELDS,
    canonical_value,
    changed_keys,
    document_of,
    field_values,
    merged_columns,
    restored_columns,
    snapshot_of,
    submitted_values,
)
from app.services.protocol_history import (
    ai_marked_fields,
    field_is_empty,
    protocol_is_empty,
    protocol_is_unstarted,
    review_type_chosen,
)
from app.services.protocol_marks import Standing, changes_since, standing
from app.services.protocol_needs import protocol_needs, waiting_slots
from app.services.protocol_version_service import (
    VersionActor,
    owned_protocol_version,
    record_review_type,
    versioned_write,
)
from app.services.screening_policy import screening_began_at

_REFUSAL_MESSAGES = {
    ProtocolRefusalCode.FIELD_CLASH: "These fields changed since you read them.",
    ProtocolRefusalCode.STALE_VERSION: "The protocol changed since you read it.",
    ProtocolRefusalCode.STRATEGY_TEXT_TYPED: (
        "The protocol's search text does not hold a query saved from the search strategy."
    ),
}


class ProtocolConflictError(AppError):
    """A protocol write refused because of what somebody else wrote since the caller read it."""

    def __init__(
        self, *, code: ProtocolRefusalCode, base_version: int, clashes: list[ProtocolClash]
    ) -> None:
        details = ProtocolRefusalDetails(base_version=base_version, clashes=clashes)
        super().__init__(
            code=code,
            message=_REFUSAL_MESSAGES[code],
            status_code=status.HTTP_409_CONFLICT,
            details=details.model_dump(mode="json"),
        )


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


def _marks_read(
    current: Standing, live: Mapping[str, Any], began: datetime | None
) -> ProtocolMarks:
    mark, final = current.final, None
    if mark is not None and current.marked is not None:
        final = ProtocolFinalMark(
            version=mark.version,
            date=mark.created_at,
            amendment=current.amendment,
            changed=changes_since(current.marked, live),
            screening_begun=mark.screening_begun,
        )
    return ProtocolMarks(
        last=current.last.number if current.last else None,
        final=final,
        can_withdraw=mark is not None and current.amendment is None and began is None,
    )


def page_labels(review_type: str | None) -> dict[str, str]:
    """The names the page and the Word file give the elements of this review type."""
    labels = labels_for(review_type)
    if review_type == "diagnostic":
        # Here only: ``labels_for`` also feeds the AI text, the facts and MCP answers.
        labels["condition_studied"] = "Target condition"
    return labels


async def read_protocol(db: AsyncSession, project_id: UUID, *, can_edit: bool) -> ProtocolRead:
    # The marks first: one that lands between the two reads is then missing for one read,
    # and never paired with an older text.
    current = await standing(db, project_id)
    state = await live_state(db, project_id)
    project = state.project
    values = field_values(state.snapshot)
    type_chosen = review_type_chosen(
        values["review_type"], history=state.history, stale=state.stale
    )
    labels = page_labels(project.review_type)
    began = await screening_began_at(db, project_id)
    empty = protocol_is_empty(values, state.history)  # the Word route's rule for its 409
    return ProtocolRead(
        document=document_of(state.snapshot),
        version=state.latest.number if state.latest else None,
        base_version=state.base_version,
        revision=project.protocol_revision,
        can_edit=can_edit,
        is_empty=empty,
        is_unstarted=protocol_is_unstarted(values, state.history),
        word=not empty,
        ai_fields=_marked_text(state, values),
        labels=labels,
        preview=review_question_of(project).text,
        needs=protocol_needs(values, type_chosen=type_chosen),
        review_type_chosen=type_chosen,
        more_slots=waiting_slots(project.review_type),
        screening_began_at=began,
        marks=_marks_read(current, state.snapshot, began),
    )


def _marked_text(state: LiveState, values: Mapping[str, ProtocolFieldValue]) -> list[str]:
    """The AI's fields that hold something: one a redraw emptied has nothing to mark."""
    marked = set(ai_marked_fields(state.history, state.stale))
    return [
        field.key
        for field in PROTOCOL_FIELDS
        if field.key in marked and not field_is_empty(field, values[field.key], was_set=True)
    ]


async def confirm_review_type(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, seen: str
) -> ProtocolRead:
    """Record the review type the caller saw as chosen, and read the protocol again.

    Nothing is recorded when it changed or was chosen meanwhile; the read shows which.
    """
    await record_review_type(db, project_id, actor=VersionActor(user_id=user_id), seen=seen)
    return await read_protocol(db, project_id, can_edit=True)


async def _base_values(
    db: AsyncSession, project_id: UUID, state: LiveState, base_version: int
) -> dict[str, ProtocolFieldValue] | None:
    """The fields as the caller read them, or ``None`` when no stored state is that one."""
    if state.latest is not None and base_version <= state.latest.number:
        version = await owned_protocol_version(db, project_id=project_id, number=base_version)
        return field_values(version.snapshot)
    if base_version == state.base_version:
        return field_values(state.snapshot)
    return None


def _merge(
    mine: Mapping[str, ProtocolFieldValue],
    base: Mapping[str, ProtocolFieldValue] | None,
    current: Mapping[str, ProtocolFieldValue],
    kept: Mapping[str, ProtocolFieldValue],
    computed: Collection[str] = (),
) -> tuple[dict[str, ProtocolFieldValue], list[ProtocolClash]]:
    """Three-way merge, field by field: what to write, and what both sides changed.

    ``kept`` is the caller's choice to keep its value over the stored one it was
    shown: it applies only while the stored value is still that one. A ``computed``
    value was not read from the page: one that equals the base is still an edit.
    """
    edits: dict[str, ProtocolFieldValue] = {}
    clashes: list[ProtocolClash] = []
    for key, value in mine.items():
        if key not in computed and base is not None and value == base[key]:
            continue  # the caller did not change it
        if value == current[key]:
            continue  # already so
        untouched_since = base is not None and current[key] == base[key]
        if untouched_since or (key in kept and kept[key] == current[key]):
            edits[key] = value
        else:
            clashes.append(ProtocolClash(key=key, current=current[key]))
    return edits, clashes


def kept_values(
    keep: Sequence[ProtocolClash], allowed: Collection[str]
) -> dict[str, ProtocolFieldValue]:
    """The stored values the caller chose to overwrite, or a 422 for a key not ``allowed``.

    The message names protocol fields only and counts the rest: a key can be any text.
    """
    if refused := [clash.key for clash in keep if clash.key not in allowed]:
        known = {field.key for field in PROTOCOL_FIELDS}
        parts = [key for key in refused if key in known]
        if unknown := len(refused) - len(parts):
            parts.append(f"{unknown} unknown field{'' if unknown == 1 else 's'}")
        raise ValidationError(
            f"keep names fields this save cannot write: {', '.join(parts)}", field="keep"
        )
    return {clash.key: canonical_value(clash.key, clash.current) for clash in keep}


async def checked_edits(
    db: AsyncSession,
    project_id: UUID,
    state: LiveState,
    *,
    base_version: int,
    sent: Mapping[str, ProtocolFieldValue],
    kept: Mapping[str, ProtocolFieldValue],
    computed: Mapping[str, ProtocolFieldValue] = MappingProxyType({}),
) -> dict[str, ProtocolFieldValue]:
    """What to write, or ``FIELD_CLASH``. A ``computed`` value was not read from the page, so
    one that equals the base is still an edit when somebody changed the stored value."""
    edits, clashes = _merge(
        {**sent, **computed},
        await _base_values(db, project_id, state, base_version),
        field_values(state.snapshot),
        kept,
        computed,
    )
    if clashes:
        raise ProtocolConflictError(
            code=ProtocolRefusalCode.FIELD_CLASH,
            base_version=state.base_version,
            clashes=clashes,
        )
    return edits


async def save_protocol(
    db: AsyncSession,
    project_id: UUID,
    *,
    user_id: UUID,
    base_version: int,
    fields: ProtocolFieldsWrite,
    note: str | None,
    keep: Sequence[ProtocolClash],
) -> ProtocolRead:
    """Write the fields the caller changed, unless somebody else changed one of them too.

    ``keep`` lists the clashes the caller was shown and chose to overwrite.

    The merge runs under the project row lock, against the stored row. Any clash
    refuses the whole save and writes nothing.
    """
    kept = kept_values(keep, {field.key for field in PROTOCOL_FIELDS})
    mine = submitted_values(fields)

    async def write() -> None:
        state = await live_state(db, project_id)
        edits = await checked_edits(
            db, project_id, state, base_version=base_version, sent=mine, kept=kept
        )
        if not edits:
            return
        switch = edits.get("picots_enabled")
        await write_project_columns(
            db,
            state.project,
            columns=merged_columns(state.snapshot, edits),
            picots_enabled=switch if isinstance(switch, bool) else None,
        )

    await versioned_write(
        db, project_id, actor=VersionActor(user_id=user_id), write=write, note=note
    )
    return await read_protocol(db, project_id, can_edit=True)


async def restore_version(
    db: AsyncSession, project_id: UUID, *, number: int, user_id: UUID, base_version: int
) -> ProtocolRead:
    """Write the stored columns of version ``number`` back, as a new version.

    The columns are the raw stored ones, so a legacy shape returns as it was; the
    switch returns with them. Refused (``STALE_VERSION``) unless ``base_version``
    is what the caller's page read returned, checked under the project row lock.
    """
    target = await owned_protocol_version(db, project_id=project_id, number=number)

    async def write() -> None:
        state = await live_state(db, project_id)
        if base_version != state.base_version:
            raise ProtocolConflictError(
                code=ProtocolRefusalCode.STALE_VERSION,
                base_version=state.base_version,
                clashes=[],
            )
        switch = field_values(target.snapshot)["picots_enabled"]
        await write_project_columns(
            db,
            state.project,
            columns=restored_columns(state.snapshot, target.snapshot),
            picots_enabled=switch
            if isinstance(switch, bool) and switch != state.snapshot["picots_enabled"]
            else None,
        )

    await versioned_write(
        db,
        project_id,
        actor=VersionActor(user_id=user_id, origin="restore"),
        write=write,
        restored_from=number,
    )
    return await read_protocol(db, project_id, can_edit=True)
