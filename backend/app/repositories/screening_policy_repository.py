"""The stored choices of who decides, and the screening work they are checked against."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.screening import (
    FULL_TEXT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from app.schemas.screening import Decides, ScreeningPhase

_WITHDRAWN = "withdrawn"


def _counted_answer() -> ColumnElement[bool]:
    """An answer that still counts: not a withdrawal, and not withdrawn by a later row."""
    withdrawal = aliased(ScreeningDecision)
    return and_(
        ScreeningDecision.decision != _WITHDRAWN,
        ~exists().where(
            withdrawal.assignment_id == ScreeningDecision.assignment_id,
            withdrawal.withdraws_id == ScreeningDecision.id,
        ),
    )


class ScreeningPolicyRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def rows(self, *, project_id: UUID) -> Sequence[ScreeningPolicy]:
        """Every choice of the project, oldest first."""
        stmt = (
            select(ScreeningPolicy)
            .where(ScreeningPolicy.project_id == project_id)
            .order_by(ScreeningPolicy.created_at, ScreeningPolicy.id)
        )
        return (await self.db.execute(stmt)).scalars().all()

    async def add(
        self, *, project_id: UUID, phase: ScreeningPhase, decides: Decides, set_by: UUID
    ) -> None:
        """One INSERT: a choice is never updated."""
        self.db.add(
            ScreeningPolicy(project_id=project_id, phase=phase, decides=decides, set_by=set_by)
        )
        await self.db.flush()

    async def first_answer_at(self, *, project_id: UUID) -> datetime | None:
        """The oldest answer of the project, one withdrawn later included."""
        stmt = (
            select(func.min(ScreeningDecision.created_at))
            .join(ScreeningAssignment, ScreeningAssignment.id == ScreeningDecision.assignment_id)
            .where(
                ScreeningAssignment.project_id == project_id,
                ScreeningDecision.decision != _WITHDRAWN,
            )
        )
        return (await self.db.execute(stmt)).scalar_one()

    async def has_full_text_work(self, *, project_id: UUID) -> bool:
        """A counted answer or a ruling at full text."""
        answered = exists().where(
            ScreeningDecision.assignment_id == ScreeningAssignment.id, _counted_answer()
        )
        ruled = exists().where(ScreeningArbitration.assignment_id == ScreeningAssignment.id)
        stmt = select(
            exists().where(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.phase == FULL_TEXT,
                or_(answered, ruled),
            )
        )
        return bool((await self.db.execute(stmt)).scalar_one())
