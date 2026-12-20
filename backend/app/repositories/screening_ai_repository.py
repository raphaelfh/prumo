"""Persistence of AI pre-screen runs and their suggestions.

Every read is keyed by a run the caller already resolved (``get_run`` is the
worker's by-id read; the HTTP side resolves runs by ``project_id``) and selects
live assignments only: an article that left the project or became a removed
duplicate drops out of a run's counts.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import Integer, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.project import Project
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.repositories.screening_repository import QUEUE_ORDER, live_assignments
from app.schemas.screening_ai import RunKey


@dataclass(frozen=True, slots=True)
class RunCounts:
    """Progress of a run over its LIVE assignments."""

    total: int
    ok: int
    failed: int
    no_abstract: int

    @property
    def unprocessed(self) -> int:
        return self.total - self.ok - self.failed - self.no_abstract


def is_active(run: ScreeningAiRun, counts: RunCounts) -> bool:
    """THE definition of an active run: not cancelled and something is left to do."""
    return run.cancelled_at is None and counts.unprocessed > 0


class ScreeningAiRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_run(self, run_id: UUID) -> ScreeningAiRun | None:
        """The worker's by-id read: the Celery step carries nothing but the run id."""
        run = await self.db.get(ScreeningAiRun, run_id)
        if run is not None:
            await self.db.refresh(run)  # a cancel committed elsewhere must be seen
        return run

    async def project_settings(self, project_id: UUID) -> dict[str, Any] | None:
        """``projects.settings`` straight from the database (never an identity-map copy)."""
        stmt = select(Project.settings).where(Project.id == project_id)
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def current_suggestion(
        self, *, project_id: UUID, assignment_id: UUID
    ) -> tuple[ScreeningAiSuggestion, ScreeningAiRun] | None:
        """The assignment's current suggestion: its latest ``ok`` row across runs by
        ``(created_at, id)``, with its run. The assignment is scoped by ``project_id``."""
        stmt = (
            select(ScreeningAiSuggestion, ScreeningAiRun)
            .join(ScreeningAiRun, ScreeningAiRun.id == ScreeningAiSuggestion.run_id)
            .join(
                ScreeningAssignment, ScreeningAssignment.id == ScreeningAiSuggestion.assignment_id
            )
            .where(
                ScreeningAssignment.id == assignment_id,
                ScreeningAssignment.project_id == project_id,
                ScreeningAiRun.project_id == project_id,
                ScreeningAiSuggestion.outcome == "ok",
            )
            .order_by(ScreeningAiSuggestion.created_at.desc(), ScreeningAiSuggestion.id.desc())
            .limit(1)
        )
        row = (await self.db.execute(stmt)).first()
        return None if row is None else (row[0], row[1])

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

    async def add_run(
        self,
        *,
        project_id: UUID,
        created_by: UUID,
        engine: dict[str, Any],
        prompt: dict[str, Any],
        assignment_ids: list[UUID],
    ) -> ScreeningAiRun:
        run = ScreeningAiRun(
            project_id=project_id,
            created_by=created_by,
            engine=engine,
            prompt=prompt,
            assignment_ids=assignment_ids,
        )
        self.db.add(run)
        await self.db.flush()
        await self.db.refresh(run)  # the server-set created_at
        return run

    async def latest_run(self, project_id: UUID) -> ScreeningAiRun | None:
        stmt = (
            select(ScreeningAiRun)
            .where(ScreeningAiRun.project_id == project_id)
            .order_by(ScreeningAiRun.created_at.desc(), ScreeningAiRun.id.desc())
            .limit(1)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def active_run(self, project_id: UUID) -> ScreeningAiRun | None:
        """THE "the run is active" predicate. Only the LATEST run can be active: a start is
        refused while one is, and a run's unprocessed set only shrinks."""
        run = await self.latest_run(project_id)
        if run is None or not is_active(run, await self.counts(run)):
            return None
        return run

    async def counts(self, run: ScreeningAiRun) -> RunCounts:
        live = (
            live_assignments(run.project_id, TITLE_ABSTRACT)
            .where(ScreeningAssignment.id.in_(run.assignment_ids))
            .with_only_columns(ScreeningAssignment.id)
            .subquery()
        )
        total = (await self.db.execute(select(func.count()).select_from(live))).scalar_one()
        grouped = await self.db.execute(
            select(ScreeningAiSuggestion.outcome, func.count())
            .join(live, live.c.id == ScreeningAiSuggestion.assignment_id)
            .where(ScreeningAiSuggestion.run_id == run.id)
            .group_by(ScreeningAiSuggestion.outcome)
        )
        by_outcome = dict(grouped.tuples().all())
        return RunCounts(
            total=total,
            ok=by_outcome.get("ok", 0),
            failed=by_outcome.get("failed", 0),
            no_abstract=by_outcome.get("no_abstract", 0),
        )

    async def eligible_assignment_ids(self, project_id: UUID, key: RunKey) -> list[UUID]:
        """Live title/abstract assignments with no ``ok`` suggestion under ``key``, in queue
        order: a failed or ``no_abstract`` row is retried, and the queue's early records are
        suggested first."""
        done = (
            select(ScreeningAiSuggestion.assignment_id)
            .join(ScreeningAiRun, ScreeningAiRun.id == ScreeningAiSuggestion.run_id)
            .where(
                ScreeningAiRun.project_id == project_id,
                ScreeningAiSuggestion.outcome == "ok",
                ScreeningAiRun.engine["provider"].astext == key.provider,
                ScreeningAiRun.engine["model"].astext == key.model,
                ScreeningAiRun.prompt["version"].astext == key.prompt_version,
                ScreeningAiRun.prompt["protocol_revision"].astext.cast(Integer)
                == key.protocol_revision,
            )
        )
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id)
            .where(ScreeningAssignment.id.not_in(done))
            .order_by(*QUEUE_ORDER)
        )
        return list((await self.db.execute(stmt)).scalars())
