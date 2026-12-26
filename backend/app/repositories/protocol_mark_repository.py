"""Protocol marks: one read and the one insert. Flushes only; the caller commits."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_mark import ProtocolMark


class ProtocolMarkRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def marks(self, project_id: UUID) -> list[ProtocolMark]:
        """Every mark of the project, oldest first."""
        rows = await self.db.execute(
            select(ProtocolMark)
            .where(ProtocolMark.project_id == project_id)
            .order_by(ProtocolMark.number)
        )
        return list(rows.scalars())

    async def add(self, mark: ProtocolMark) -> None:
        self.db.add(mark)
        await self.db.flush()
