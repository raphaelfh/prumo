"""Protocol drafts: reads and writes. Flushes only; the caller commits.

Every time is the database's ``clock_timestamp()``, and every query filters by the
project: no client ever sends a draft id.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_draft import ProtocolDraft


class ProtocolDraftRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def latest(self, project_id: UUID) -> tuple[ProtocolDraft, bool] | None:
        """The newest draft, and whether its deadline has passed. An open one is the newest."""
        row = (
            await self.db.execute(
                select(ProtocolDraft, ProtocolDraft.deadline <= func.clock_timestamp())
                .where(ProtocolDraft.project_id == project_id)
                .order_by(ProtocolDraft.created_at.desc())
                .limit(1)
                .execution_options(populate_existing=True)
            )
        ).first()
        return None if row is None else (row[0], row[1])

    async def add(
        self,
        *,
        project_id: UUID,
        created_by: UUID,
        source: str,
        input_text: str,
        engine: dict[str, Any],
        prompt: dict[str, Any],
        seen_version: int,
        queue_seconds: int,
    ) -> ProtocolDraft:
        draft = ProtocolDraft(
            project_id=project_id,
            created_by=created_by,
            source=source,
            input_text=input_text,
            engine=engine,
            prompt=prompt,
            seen_version=seen_version,
            deadline=func.clock_timestamp() + timedelta(seconds=queue_seconds),
        )
        self.db.add(draft)
        await self.db.flush()
        return draft

    async def finish(
        self,
        project_id: UUID,
        draft_id: UUID,
        *,
        outcome: str,
        seen_version: int,
        error_code: str | None = None,
        filled: Sequence[str] = (),
        result: dict[str, Any] | None = None,
        snapshot: dict[str, Any] | None = None,
        unclaimed: bool = False,
    ) -> bool:
        """Close an open draft; ``False`` when it was already over.

        ``unclaimed`` closes it only while no worker has taken it.
        """
        where = [
            ProtocolDraft.id == draft_id,
            ProtocolDraft.project_id == project_id,
            ProtocolDraft.finished_at.is_(None),
        ]
        if unclaimed:
            where.append(ProtocolDraft.claimed_at.is_(None))
        closed = await self.db.execute(
            update(ProtocolDraft)
            .where(*where)
            .values(
                finished_at=func.clock_timestamp(),
                outcome=outcome,
                seen_version=seen_version,
                error_code=error_code,
                filled=list(filled),
                result=result,
                generation_snapshot=snapshot,
            )
            .returning(ProtocolDraft.id)
            .execution_options(synchronize_session=False)
        )
        return closed.first() is not None
