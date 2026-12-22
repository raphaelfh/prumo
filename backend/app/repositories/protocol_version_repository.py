"""Protocol versions: reads and the one insert. Flushes only; the caller commits."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_version import ProtocolVersion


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

    async def add(self, version: ProtocolVersion) -> None:
        self.db.add(version)
        await self.db.flush()
