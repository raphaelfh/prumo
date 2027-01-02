"""The one place that cuts a protocol version.

:func:`versioned_write` wraps a protocol writer. The writers
(``set_ai_context``, ``update_details``) never call it: the outermost service or
handler does, once per transaction, so one request leaves at most one version
and at most one counter bump. It locks the project row with the same
``ProjectRepository.lock_for_update`` the writers use, so it adds no second lock
and no new lock order.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, TypeVar, cast
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.project import Project
from app.models.protocol_version import ProtocolVersion
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.schemas.protocol import (
    ProtocolFieldChange,
    ProtocolOrigin,
    ProtocolVersionDetail,
    ProtocolVersionPage,
    ProtocolVersionRead,
)
from app.services.profile_names import profile_names
from app.services.protocol_fields import changed_keys, document_of, field_values, snapshot_of
from app.services.protocol_history import review_type_chosen
from app.services.screening_policy import screening_began_at

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class VersionActor:
    """Who a version is attributed to; an agent also names its connection."""

    user_id: UUID
    origin: ProtocolOrigin = "edit"
    agent_connection_id: UUID | None = None
    agent_name: str | None = None


async def owned_protocol_version(
    db: AsyncSession, *, project_id: UUID, number: int
) -> ProtocolVersion:
    """Version ``number`` of ``project_id``, or 404: the same for a missing and a foreign one.

    The project is part of the WHERE clause, so a version of another project is
    never read. Every route that takes a version number goes through here.
    """
    version = (
        await db.execute(
            select(ProtocolVersion).where(
                ProtocolVersion.project_id == project_id, ProtocolVersion.number == number
            )
        )
    ).scalar_one_or_none()
    if version is None:
        raise NotFoundError("Protocol version")
    return version


async def latest_version_number(db: AsyncSession, project_id: UUID) -> int | None:
    return await ProtocolVersionRepository(db).latest_number(project_id)


async def saved_after(
    db: AsyncSession,
    project_id: UUID,
    number: int,
    *,
    within: timedelta,
    outside: Collection[str],
) -> bool | None:
    """See :meth:`ProtocolVersionRepository.saved_after`."""
    return await ProtocolVersionRepository(db).saved_after(
        project_id, number, within=within, outside=outside
    )


def _row(
    project_id: UUID,
    number: int,
    origin: ProtocolOrigin,
    snapshot: dict[str, Any],
    changed_fields: list[str],
    protocol_revision: int,
) -> ProtocolVersion:
    return ProtocolVersion(
        project_id=project_id,
        number=number,
        origin=origin,
        snapshot=snapshot,
        changed_fields=changed_fields,
        protocol_revision=protocol_revision,
    )


async def _keep_the_state_before(
    versions: ProtocolVersionRepository,
    project_id: UUID,
    latest: ProtocolVersion | None,
    before: dict[str, Any],
    counter_before: int,
) -> int:
    """Make the history end at ``before``, and return the number it ends at.

    With no version yet, ``before`` is recorded as the starting point (``baseline``);
    a change the latest version does not hold is recorded as ``external``.
    """
    if latest is None:
        await versions.add(_row(project_id, 1, "baseline", before, [], counter_before))
        return 1
    outside = changed_keys(latest.snapshot, before)
    if not outside:
        return latest.number
    number = latest.number + 1
    await versions.add(_row(project_id, number, "external", before, outside, counter_before))
    return number


async def record_state(
    db: AsyncSession, project: Project, latest: ProtocolVersion | None, live: dict[str, Any]
) -> int:
    """Record the starting point or an outside change alone, through ``_keep_the_state_before``.

    The caller holds the project lock. Returns the number the history ends at.
    """
    return await _keep_the_state_before(
        ProtocolVersionRepository(db), project.id, latest, live, project.protocol_revision
    )


async def versioned_write(
    db: AsyncSession,
    project_id: UUID,
    *,
    actor: VersionActor,
    write: Callable[[], Awaitable[T]],
    note: str | None = None,
    restored_from: int | None = None,
) -> T:
    """Run ``write`` under the project row lock and record what it changed as a version.

    Nothing is recorded when the protocol did not change, not even a starting
    point. The first recorded change is preceded by the stored protocol as it
    was (``baseline``); a later one by any change made outside this path
    (``external``). Both carry the counter as it was before the write.
    """
    project = await ProjectRepository(db).lock_for_update(project_id)
    if project is None:
        return await write()  # the writer raises its own not-found
    before = snapshot_of(project)
    counter_before = project.protocol_revision
    result = await write()
    after = snapshot_of(project)
    changed = changed_keys(before, after)
    if not changed:
        return result
    versions = ProtocolVersionRepository(db)
    latest = await versions.latest(project_id)
    number = await _keep_the_state_before(versions, project_id, latest, before, counter_before)
    version = _row(project_id, number + 1, actor.origin, after, changed, project.protocol_revision)
    version.author_id = actor.user_id
    version.note = (note or "").strip() or None
    version.agent_connection_id = actor.agent_connection_id
    version.agent_name = actor.agent_name
    version.restored_from = restored_from
    await versions.add(version)
    return result


async def record_review_type(
    db: AsyncSession, project_id: UUID, *, actor: VersionActor, seen: str
) -> bool:
    """Record the stored review type as chosen, text unchanged. False, and nothing recorded,
    when the stored type is not ``seen`` or somebody chose it already.

    Everything is read under the project row lock. The counter stays: the text the AI
    gets is the same.
    """
    project = await ProjectRepository(db).lock_for_update(project_id)
    if project is None:
        return False
    snapshot = snapshot_of(project)
    versions = ProtocolVersionRepository(db)
    latest = await versions.latest(project_id)
    history = await versions.facts(project_id)
    stale = changed_keys(latest.snapshot, snapshot) if latest else []
    value = field_values(snapshot)["review_type"]
    if value != seen or review_type_chosen(value, history=history, stale=stale):
        return False
    counter = project.protocol_revision
    number = await _keep_the_state_before(versions, project_id, latest, snapshot, counter)
    version = _row(project_id, number + 1, actor.origin, snapshot, ["review_type"], counter)
    version.author_id = actor.user_id
    version.agent_connection_id = actor.agent_connection_id
    version.agent_name = actor.agent_name
    await versions.add(version)
    return True


async def _reads(
    db: AsyncSession, project_id: UUID, versions: Sequence[ProtocolVersion]
) -> list[ProtocolVersionRead]:
    authors = {v.author_id for v in versions if v.author_id is not None}
    names = await profile_names(db, authors) if authors else {}
    members = (
        await ProtocolVersionRepository(db).members_among(project_id, authors) if authors else set()
    )
    return [
        ProtocolVersionRead(
            number=v.number,
            origin=cast("ProtocolOrigin", v.origin),
            author_id=v.author_id,
            author_name=names.get(v.author_id) if v.author_id else None,
            author_is_member=v.author_id in members,
            agent_connection_id=v.agent_connection_id,
            agent_name=v.agent_name,
            note=v.note,
            restored_from=v.restored_from,
            protocol_revision=v.protocol_revision,
            changed_fields=list(v.changed_fields),
            created_at=v.created_at,
        )
        for v in versions
    ]


async def list_versions(
    db: AsyncSession, project_id: UUID, *, before: int | None, limit: int
) -> ProtocolVersionPage:
    """A page of versions, newest first, without their marks (``versions_with_marks``); one extra
    row says whether another page follows."""
    rows = await ProtocolVersionRepository(db).page(project_id, before=before, limit=limit + 1)
    shown = rows[:limit]
    return ProtocolVersionPage(
        items=await _reads(db, project_id, shown),
        next_before=shown[-1].number if len(rows) > limit else None,
        screening_began_at=await screening_began_at(db, project_id),
        marks=[],
    )


async def version_detail(db: AsyncSession, project_id: UUID, number: int) -> ProtocolVersionDetail:
    """One version, its text and its changes, both read from snapshots, never the live row.

    Numbers have no gaps, so the version before is ``number - 1``; version 1 changes nothing.
    """
    version = await owned_protocol_version(db, project_id=project_id, number=number)
    changes: list[ProtocolFieldChange] = []
    if number > 1:
        previous = await owned_protocol_version(db, project_id=project_id, number=number - 1)
        before, after = field_values(previous.snapshot), field_values(version.snapshot)
        changes = [
            ProtocolFieldChange(key=key, before=before[key], after=after[key])
            for key in changed_keys(previous.snapshot, version.snapshot)
        ]
    (read,) = await _reads(db, project_id, [version])
    return ProtocolVersionDetail(
        version=read, document=document_of(version.snapshot), changes=changes
    )
