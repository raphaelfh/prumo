"""Protocol versions: reads and the one insert. Flushes only; the caller commits."""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.protocol_version import ProtocolVersion
from app.models.user import Profile


@dataclass(frozen=True, slots=True)
class VersionFacts:
    """What a version says about itself, without its snapshot."""

    number: int
    origin: str
    restored_from: int | None
    changed_fields: list[str]
    created_at: datetime


class ProtocolVersionRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def latest(self, project_id: UUID) -> ProtocolVersion | None:
        return (
            await self.db.execute(
                select(ProtocolVersion)
                .where(ProtocolVersion.project_id == project_id)
                .order_by(ProtocolVersion.number.desc())
                .limit(1)
            )
        ).scalar_one_or_none()

    async def latest_number(self, project_id: UUID) -> int | None:
        return (
            await self.db.execute(
                select(ProtocolVersion.number)
                .where(ProtocolVersion.project_id == project_id)
                .order_by(ProtocolVersion.number.desc())
                .limit(1)
            )
        ).scalar_one_or_none()

    async def saved_after(
        self, project_id: UUID, number: int, *, within: timedelta, outside: Collection[str]
    ) -> bool | None:
        """Of the first version after ``number`` that changed a field not in ``outside``:
        whether it is younger than ``within``, by the database's clock. ``None``: there is
        none. A version that changed no field (``baseline``) is never that version."""
        return (
            await self.db.execute(
                select(ProtocolVersion.created_at > func.clock_timestamp() - within)
                .where(
                    ProtocolVersion.project_id == project_id,
                    ProtocolVersion.number > number,
                    ~ProtocolVersion.changed_fields.contained_by(list(outside)),
                )
                .order_by(ProtocolVersion.number)
                .limit(1)
            )
        ).scalar_one_or_none()

    async def facts(self, project_id: UUID) -> list[VersionFacts]:
        """Every version of the project, oldest first, without loading the snapshots."""
        rows = await self.db.execute(
            select(
                ProtocolVersion.number,
                ProtocolVersion.origin,
                ProtocolVersion.restored_from,
                ProtocolVersion.changed_fields,
                ProtocolVersion.created_at,
            )
            .where(ProtocolVersion.project_id == project_id)
            .order_by(ProtocolVersion.number)
        )
        return [VersionFacts(*row) for row in rows]

    async def snapshots(
        self, project_id: UUID, numbers: Collection[int]
    ) -> dict[int, dict[str, Any]]:
        """The stored protocol of those versions of the project, by number."""
        rows = await self.db.execute(
            select(ProtocolVersion.number, ProtocolVersion.snapshot).where(
                ProtocolVersion.project_id == project_id, ProtocolVersion.number.in_(numbers)
            )
        )
        return dict(rows.tuples().all())

    async def page(
        self, project_id: UUID, *, before: int | None, limit: int
    ) -> list[ProtocolVersion]:
        """Versions older than ``before``, newest first, without their snapshots."""
        stmt = (
            select(ProtocolVersion)
            .options(defer(ProtocolVersion.snapshot))
            .where(ProtocolVersion.project_id == project_id)
            .order_by(ProtocolVersion.number.desc())
            .limit(limit)
        )
        if before is not None:
            stmt = stmt.where(ProtocolVersion.number < before)
        return list((await self.db.execute(stmt)).scalars())

    async def members_among(self, project_id: UUID, ids: set[UUID]) -> set[UUID]:
        """Those of ``ids`` who are members of the project now (the RLS predicate)."""
        rows = await self.db.execute(
            select(Profile.id).where(
                Profile.id.in_(ids), func.public.is_project_member(project_id, Profile.id)
            )
        )
        return set(rows.scalars())

    async def add(self, version: ProtocolVersion) -> None:
        self.db.add(version)
        await self.db.flush()
