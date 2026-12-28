"""Persistence of AI pre-screen runs and their suggestions.

Every read is keyed by a run the caller already resolved (``get_run`` is the
worker's by-id read; the HTTP side resolves runs by ``project_id``) and selects
live assignments only: an article that left the project or became a removed
duplicate drops out of a run's counts.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, Integer, Text, cast, func, select, true, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.prompts.screening_match import MAX_ABSTRACT_CHARS, MAX_TITLE_CHARS, SEPARATOR
from app.models.article import Article
from app.models.project import Project
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.screening_ai import ScreeningAiConsent, ScreeningAiRun, ScreeningAiSuggestion
from app.repositories.row_lookup import rows_of
from app.repositories.screening_repository import (
    LIVE_ARTICLE,
    QUEUE_ORDER,
    answered,
    live_assignments,
    selected_elsewhere,
)
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import RunKey

ConsentEnd = Literal["turned_off", "not_manager", "key_lost", "replaced"]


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


@dataclass(frozen=True, slots=True)
class PhaseText:
    """One live record of a phase, and which text it has now."""

    assignment_id: UUID
    article_id: UUID
    has_abstract: bool
    input_hash: str
    answered: bool


@dataclass(frozen=True, slots=True)
class StoredReading:
    """What one row says of a record, without its result."""

    assignment_id: UUID
    identity: str
    input_hash: str | None
    outcome: str


@dataclass(frozen=True, slots=True)
class QueueEntry:
    assignment_id: UUID
    article_id: UUID
    title: str


@dataclass(frozen=True, slots=True)
class RunKeyRow:
    """A run key present in a project, with the span of its runs."""

    key: RunKey
    prompt_name: str
    first_run_at: datetime
    last_run_at: datetime


@dataclass(frozen=True, slots=True)
class KeyedSuggestion:
    """One suggestion row with the run key it belongs to."""

    key: RunKey
    assignment_id: UUID
    outcome: str
    suggestion: str | None
    reason: str | None
    created_at: datetime
    id: UUID


def _input_hash(article: type[Article]) -> ColumnElement[str]:
    """``screening_ai_checks.input_hash`` in SQL: the same parts, cuts and separator."""
    parts = (
        func.left(article.title, MAX_TITLE_CHARS),
        func.left(func.coalesce(article.abstract, ""), MAX_ABSTRACT_CHARS),
        func.coalesce(cast(article.publication_year, Text), ""),
        func.coalesce(article.language, ""),
        func.coalesce(article.article_type, ""),
    )
    joined: ColumnElement[str] = parts[0]
    for part in parts[1:]:
        joined = joined.op("||")(func.chr(ord(SEPARATOR))).op("||")(part)
    return func.encode(func.sha256(func.convert_to(joined, "UTF8")), "hex")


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

    async def newest_consent(
        self, project_id: UUID, phase: ScreeningPhase
    ) -> ScreeningAiConsent | None:
        """The newest consent of the phase, open or ended, as committed now. An open one is
        always the newest: a new consent ends the one before."""
        stmt = (
            select(ScreeningAiConsent)
            .where(ScreeningAiConsent.project_id == project_id, ScreeningAiConsent.phase == phase)
            .order_by(ScreeningAiConsent.created_at.desc(), ScreeningAiConsent.id.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def add_consent(self, **values: Any) -> ScreeningAiConsent:
        """Flush only. The phase must have no open consent: ``end_consent`` first."""
        consent = ScreeningAiConsent(**values)
        self.db.add(consent)
        await self.db.flush()
        return consent

    async def end_consent(
        self, *, project_id: UUID, phase: ScreeningPhase, why: ConsentEnd
    ) -> None:
        """End the open consent of the phase, if there is one, and stop its runs."""
        ended = await self.db.execute(
            update(ScreeningAiConsent)
            .where(
                ScreeningAiConsent.project_id == project_id,
                ScreeningAiConsent.phase == phase,
                ScreeningAiConsent.ended_at.is_(None),
            )
            .values(ended_at=func.clock_timestamp(), ended_why=why)
            .returning(ScreeningAiConsent.id)
        )
        consent_id = ended.scalar_one_or_none()
        if consent_id is not None:
            await self.db.execute(
                update(ScreeningAiRun)
                .where(
                    ScreeningAiRun.consent_id == consent_id, ScreeningAiRun.cancelled_at.is_(None)
                )
                .values(cancelled_at=func.now())
            )

    async def phase_texts(self, project_id: UUID, phase: ScreeningPhase) -> list[PhaseText]:
        """Every live record of the phase in queue order. It hashes each text: never for a
        request that is polled."""
        stmt = (
            live_assignments(project_id, phase)
            .with_only_columns(
                ScreeningAssignment.id,
                LIVE_ARTICLE.id,
                func.coalesce(LIVE_ARTICLE.abstract, "").op("~")("[^[:space:]]"),
                _input_hash(LIVE_ARTICLE),
                answered(),
            )
            .order_by(*QUEUE_ORDER)
        )
        return [PhaseText(*row) for row in (await self.db.execute(stmt)).all()]

    async def stored_readings(self, project_id: UUID, phase: ScreeningPhase) -> list[StoredReading]:
        """Every row of the AI match in the phase, under any identity; no old suggestion."""
        reading = rows_of(ScreeningAiSuggestion, "run_id", ScreeningAiRun.id)
        stmt = (
            select(
                reading.assignment_id, ScreeningAiRun.identity, reading.input_hash, reading.outcome
            )
            .select_from(ScreeningAiRun)
            .join(reading, true())
            .where(
                ScreeningAiRun.project_id == project_id,
                ScreeningAiRun.phase == phase,
                ScreeningAiRun.consent_id.is_not(None),
            )
        )
        return [StoredReading(*row) for row in (await self.db.execute(stmt)).all()]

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
        suggested first. A record selected outside prumo is in nobody's queue, so none is read."""
        suggested = rows_of(ScreeningAiSuggestion, "run_id", ScreeningAiRun.id)
        done = (
            select(suggested.assignment_id)
            .select_from(ScreeningAiRun)
            .join(suggested, true())
            .where(
                ScreeningAiRun.project_id == project_id,
                suggested.outcome == "ok",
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
            .where(ScreeningAssignment.id.not_in(done), ~selected_elsewhere(LIVE_ARTICLE))
            .order_by(*QUEUE_ORDER)
        )
        return list((await self.db.execute(stmt)).scalars())

    async def queue(self, project_id: UUID) -> list[QueueEntry]:
        """The live title/abstract assignments in queue order, with their article titles; not
        those selected outside prumo, whose missing answer would cut the blind prefix short."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(
                ScreeningAssignment.id,
                LIVE_ARTICLE.id,
                LIVE_ARTICLE.title,
            )
            .where(~selected_elsewhere(LIVE_ARTICLE))
            .order_by(*QUEUE_ORDER)
        )
        return [QueueEntry(*row) for row in (await self.db.execute(stmt)).all()]

    async def run_keys(self, project_id: UUID) -> list[RunKeyRow]:
        """Every run key of the project, oldest first."""
        provider = ScreeningAiRun.engine["provider"].astext
        model = ScreeningAiRun.engine["model"].astext
        version = ScreeningAiRun.prompt["version"].astext
        revision = ScreeningAiRun.prompt["protocol_revision"].astext.cast(Integer)
        name = ScreeningAiRun.prompt["name"].astext
        stmt = (
            select(
                provider,
                model,
                version,
                revision,
                name,
                func.min(ScreeningAiRun.created_at),
                func.max(ScreeningAiRun.created_at),
            )
            .where(ScreeningAiRun.project_id == project_id)
            .group_by(provider, model, version, revision, name)
            .order_by(func.min(ScreeningAiRun.created_at), provider, model, version, revision)
        )
        return [
            RunKeyRow(RunKey(provider=p, model=m, prompt_version=v, protocol_revision=r), n, a, b)
            for p, m, v, r, n, a, b in (await self.db.execute(stmt)).all()
        ]

    async def suggestions_by_key(
        self, project_id: UUID, assignment_ids: list[UUID]
    ) -> list[KeyedSuggestion]:
        """Every suggestion row of ``assignment_ids`` (project-scoped), newest first."""
        if not assignment_ids:
            return []
        stmt = (
            select(
                ScreeningAiRun.engine["provider"].astext,
                ScreeningAiRun.engine["model"].astext,
                ScreeningAiRun.prompt["version"].astext,
                ScreeningAiRun.prompt["protocol_revision"].astext.cast(Integer),
                ScreeningAiSuggestion.assignment_id,
                ScreeningAiSuggestion.outcome,
                ScreeningAiSuggestion.suggestion,
                ScreeningAiSuggestion.reason,
                ScreeningAiSuggestion.created_at,
                ScreeningAiSuggestion.id,
            )
            .join(ScreeningAiRun, ScreeningAiRun.id == ScreeningAiSuggestion.run_id)
            .join(
                ScreeningAssignment, ScreeningAssignment.id == ScreeningAiSuggestion.assignment_id
            )
            .where(
                ScreeningAiRun.project_id == project_id,
                ScreeningAssignment.project_id == project_id,
                ScreeningAiSuggestion.assignment_id.in_(assignment_ids),
            )
            .order_by(ScreeningAiSuggestion.created_at.desc(), ScreeningAiSuggestion.id.desc())
        )
        return [
            KeyedSuggestion(
                RunKey(provider=p, model=m, prompt_version=v, protocol_revision=r), *rest
            )
            for p, m, v, r, *rest in (await self.db.execute(stmt)).all()
        ]
