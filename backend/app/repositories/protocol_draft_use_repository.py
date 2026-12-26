"""A person's uses of the deployment's key, counted by kind, for their limits. Flushes only.

``full_until`` and ``add`` need the person's lock (``protocol_draft_uses``): a count
and the use it allows are one step. Every time is the database's ``clock_timestamp()``.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_draft import ProtocolDraftUse
from app.schemas.protocol_draft import UseKind

#: A limit counts the uses of the last 24 hours, whatever the calendar says.
WINDOW = timedelta(hours=24)


class ProtocolDraftUseRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def full_until(self, user_id: UUID, limit: int, *, kind: UseKind) -> datetime | None:
        """When the person may use another; ``None`` when they may now. ``limit`` >= 1.

        That is when the ``limit``-th newest use runs out, so it holds as well for
        somebody above a limit that was lowered.
        """
        blocking = (
            await self.db.execute(
                select(ProtocolDraftUse.created_at)
                .where(
                    ProtocolDraftUse.user_id == user_id,
                    ProtocolDraftUse.kind == kind,
                    ProtocolDraftUse.created_at > func.clock_timestamp() - WINDOW,
                )
                .order_by(ProtocolDraftUse.created_at.desc())
                .offset(limit - 1)
                .limit(1)
            )
        ).scalar_one_or_none()
        return None if blocking is None else blocking + WINDOW

    async def add(self, user_id: UUID, draft_id: UUID, *, kind: UseKind) -> None:
        """Record one use and drop the person's uses that no longer count."""
        await self.db.execute(
            insert(ProtocolDraftUse).values(draft_id=draft_id, user_id=user_id, kind=kind)
        )
        await self.db.execute(
            delete(ProtocolDraftUse).where(
                ProtocolDraftUse.user_id == user_id,
                ProtocolDraftUse.created_at <= func.clock_timestamp() - WINDOW,
            )
        )

    async def remove_draft_use(self, draft_id: UUID) -> None:
        """Give back the ``draft`` use of a draft that ended before any request was made."""
        await self.db.execute(
            delete(ProtocolDraftUse).where(
                ProtocolDraftUse.draft_id == draft_id, ProtocolDraftUse.kind == "draft"
            )
        )
