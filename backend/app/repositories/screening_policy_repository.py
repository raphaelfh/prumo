"""The stored choices of who decides, and the screening work they are checked against."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.extraction import ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.models.screening import (
    FULL_TEXT,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from app.repositories.screening_repository import answered_or_ruled, any_of
from app.schemas.screening import Decides, ScreeningPhase

_WITHDRAWN = "withdrawn"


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
        stmt = select(
            exists().where(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.phase == FULL_TEXT,
                answered_or_ruled(),
            )
        )
        return bool((await self.db.execute(stmt)).scalar_one())

    async def titles_with_extraction(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> list[str]:
        """Titles of the listed project articles that have an extraction run (quality
        assessment included) or instance, by title."""
        run = exists().where(
            ExtractionRun.article_id == Article.id, ExtractionRun.project_id == project_id
        )
        instance = exists().where(
            ExtractionInstance.article_id == Article.id,
            ExtractionInstance.project_id == project_id,
        )
        stmt = (
            select(Article.title)
            .where(
                Article.project_id == project_id,
                any_of(Article.id, article_ids),
                or_(run, instance),
            )
            .order_by(Article.title, Article.id)
        )
        return list((await self.db.execute(stmt)).scalars().all())
