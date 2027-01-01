"""Repository for ExtractionReviewerState — upsert keyed on (run, reviewer, instance, field)."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction_workflow import ExtractionReviewerDecision, ExtractionReviewerState


class ExtractionReviewerStateRepository:
    """Materialized current-decision state per (reviewer, run, item)."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def point_at(self, decisions: Sequence[ExtractionReviewerDecision]) -> None:
        """Make each decision its reviewer's current one on its coordinate, in one statement."""
        if not decisions:
            return
        stmt = insert(ExtractionReviewerState).values(
            [
                {
                    "run_id": decision.run_id,
                    "reviewer_id": decision.reviewer_id,
                    "instance_id": decision.instance_id,
                    "field_id": decision.field_id,
                    "current_decision_id": decision.id,
                }
                for decision in decisions
            ]
        )
        await self.db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_extraction_reviewer_states_run_reviewer_item",
                set_={
                    "current_decision_id": stmt.excluded.current_decision_id,
                    "last_updated": func.now(),
                },
            )
        )

    async def get(
        self,
        *,
        run_id: UUID,
        reviewer_id: UUID,
        instance_id: UUID,
        field_id: UUID,
    ) -> ExtractionReviewerState | None:
        stmt = select(ExtractionReviewerState).where(
            ExtractionReviewerState.run_id == run_id,
            ExtractionReviewerState.reviewer_id == reviewer_id,
            ExtractionReviewerState.instance_id == instance_id,
            ExtractionReviewerState.field_id == field_id,
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def current_decisions(
        self, run_id: UUID, reviewer_id: UUID
    ) -> list[ExtractionReviewerDecision]:
        """One reviewer's current decision per coordinate they decided on the run."""
        stmt = (
            select(ExtractionReviewerDecision)
            .join(
                ExtractionReviewerState,
                and_(
                    ExtractionReviewerState.run_id == ExtractionReviewerDecision.run_id,
                    ExtractionReviewerState.current_decision_id == ExtractionReviewerDecision.id,
                ),
            )
            .where(
                ExtractionReviewerState.run_id == run_id,
                ExtractionReviewerState.reviewer_id == reviewer_id,
            )
        )
        return list((await self.db.scalars(stmt)).all())
