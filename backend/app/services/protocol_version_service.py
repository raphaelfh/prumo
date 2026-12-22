"""The one place that cuts a protocol version.

:func:`versioned_write` wraps a protocol writer. The writers
(``set_ai_context``, ``update_details``) never call it: the outermost service or
handler does, once per transaction, so one request leaves at most one version
and at most one counter bump. It locks the project row with the same
``ProjectRepository.lock_for_update`` the writers use, so it adds no second lock
and no new lock order.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, TypeVar
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.protocol_version import ProtocolVersion
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.schemas.protocol import ProtocolOrigin
from app.services.protocol_fields import changed_keys, snapshot_of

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
    if latest is None:
        number = 1
        await versions.add(_row(project_id, number, "baseline", before, [], counter_before))
    else:
        number = latest.number
        outside = changed_keys(latest.snapshot, before)
        if outside:
            number += 1
            await versions.add(
                _row(project_id, number, "external", before, outside, counter_before)
            )
    version = _row(project_id, number + 1, actor.origin, after, changed, project.protocol_revision)
    version.author_id = actor.user_id
    version.note = (note or "").strip() or None
    version.agent_connection_id = actor.agent_connection_id
    version.agent_name = actor.agent_name
    version.restored_from = restored_from
    await versions.add(version)
    return result
