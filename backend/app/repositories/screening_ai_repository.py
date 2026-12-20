"""Persistence of AI pre-screen runs and their suggestions.

Every read is keyed by a run the caller already resolved (``get_run`` is the
worker's by-id read; the HTTP side resolves runs by ``project_id``) and selects
live assignments only: an article that left the project or became a removed
duplicate drops out of a run's counts.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.repositories.screening_repository import live_assignments


class ScreeningAiRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_run(self, run_id: UUID) -> ScreeningAiRun | None:
        """The worker's by-id read: the Celery step carries nothing but the run id."""
        run = await self.db.get(ScreeningAiRun, run_id)
        if run is not None:
            await self.db.refresh(run)  # a cancel committed elsewhere must be seen
        return run

    async def unprocessed_ids(self, run: ScreeningAiRun) -> list[UUID]:
        """The run's assignments that are still live (article in the project, not a removed
        duplicate) and have no row in this run, in the run's own order. A deleted or removed
        assignment drops out, so a finished run never stays active."""
        done = select(ScreeningAiSuggestion.assignment_id).where(
            ScreeningAiSuggestion.run_id == run.id
        )
        live = live_assignments(run.project_id, TITLE_ABSTRACT).where(
            ScreeningAssignment.id.in_(run.assignment_ids), ScreeningAssignment.id.not_in(done)
        )
        left = {a.id for a in (await self.db.execute(live)).scalars()}
        return [i for i in run.assignment_ids if i in left]

    async def article_text(
        self, *, project_id: UUID, assignment_id: UUID
    ) -> tuple[str, str | None] | None:
        """(title, abstract) of the assignment's article, ``None`` when it is gone."""
        stmt = (
            select(Article.title, Article.abstract)
            .join(ScreeningAssignment, ScreeningAssignment.article_id == Article.id)
            .where(
                ScreeningAssignment.id == assignment_id,
                ScreeningAssignment.project_id == project_id,
            )
        )
        row = (await self.db.execute(stmt)).first()
        return None if row is None else (row[0], row[1])

    async def insert_suggestion(self, **values: Any) -> bool:
        """``INSERT ... ON CONFLICT (run_id, assignment_id) DO NOTHING``; True when a row landed."""
        stmt = (
            pg_insert(ScreeningAiSuggestion)
            .values(**values)
            .on_conflict_do_nothing(index_elements=["run_id", "assignment_id"])
            .returning(ScreeningAiSuggestion.id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def cancel(self, run_id: UUID) -> bool:
        """Stop a run: ``cancelled_at`` is the only column a run ever changes. True when it
        was still running."""
        stmt = (
            update(ScreeningAiRun)
            .where(ScreeningAiRun.id == run_id, ScreeningAiRun.cancelled_at.is_(None))
            .values(cancelled_at=func.now())
            .returning(ScreeningAiRun.id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None
