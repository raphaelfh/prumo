"""Persistence of the AI in screening: consents, runs and what each record got.

Every read is keyed by a run the caller already resolved (``get_run`` is the
worker's by-id read; the HTTP side resolves runs by ``project_id``) and selects
live assignments only: an article that left the project or became a removed
duplicate drops out.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, Integer, Text, cast, func, or_, select, text, true, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.llm.prompts.screening_match import (
    MAX_ABSTRACT_CHARS,
    MAX_LINE_CHARS,
    MAX_TITLE_CHARS,
    SEPARATOR,
)
from app.models.article import Article
from app.models.project import Project
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.screening_ai import ScreeningAiConsent, ScreeningAiRun, ScreeningAiSuggestion
from app.repositories.row_lookup import looked_up, rows_of
from app.repositories.screening_repository import (
    LIVE_ARTICLE,
    QUEUE_ORDER,
    answered,
    any_of,
    live_assignments,
    selected_elsewhere,
)
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import RunKey
from app.schemas.screening_match import MatchRecord

ConsentEnd = Literal["turned_off", "not_manager", "key_lost", "replaced"]


@dataclass(frozen=True, slots=True)
class PhaseProgress:
    """How far the AI is in a phase under one identity, by each record's newest row."""

    total: int
    read: int
    no_abstract: int
    failed: int
    last_read_at: datetime | None


@dataclass(frozen=True, slots=True)
class PhaseText:
    """One live record of a phase, and which text it has now."""

    assignment_id: UUID
    article_id: UUID
    has_abstract: bool
    input_hash: str
    answered: bool
    added_at: datetime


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
        func.left(func.coalesce(article.language, ""), MAX_LINE_CHARS),
        func.left(func.coalesce(article.article_type, ""), MAX_LINE_CHARS),
    )
    joined: ColumnElement[str] = parts[0]
    for part in parts[1:]:
        joined = joined.op("||")(func.chr(ord(SEPARATOR))).op("||")(part)
    return func.encode(func.sha256(func.convert_to(joined, "UTF8")), "hex")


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

    async def get_consent(self, consent_id: UUID) -> ScreeningAiConsent | None:
        """The worker's by-id read of its run's consent, as committed now."""
        return await self.db.get(ScreeningAiConsent, consent_id, populate_existing=True)

    async def end_consent(self, consent_id: UUID, why: ConsentEnd) -> None:
        """End the consent if it is open, and stop its runs."""
        await self.db.execute(
            update(ScreeningAiConsent)
            .where(ScreeningAiConsent.id == consent_id, ScreeningAiConsent.ended_at.is_(None))
            .values(ended_at=func.clock_timestamp(), ended_why=why)
        )
        await self.db.execute(
            update(ScreeningAiRun)
            .where(ScreeningAiRun.consent_id == consent_id, ScreeningAiRun.cancelled_at.is_(None))
            .values(cancelled_at=func.now())
        )

    async def calls_made(self, consent_id: UUID) -> int:
        """The records sent under the consent, failed ones too."""
        row = rows_of(ScreeningAiSuggestion, "run_id", ScreeningAiRun.id)
        stmt = (
            select(func.count())
            .select_from(ScreeningAiRun)
            .join(row, true())
            .where(ScreeningAiRun.consent_id == consent_id, row.outcome.in_(("read", "failed")))
        )
        return (await self.db.execute(stmt)).scalar_one()

    async def active_run(self, consent_id: UUID) -> ScreeningAiRun | None:
        """THE run being read under a consent: its newest, when it is not cancelled and has a
        record left."""
        stmt = (
            select(ScreeningAiRun)
            .where(ScreeningAiRun.consent_id == consent_id)
            .order_by(ScreeningAiRun.created_at.desc(), ScreeningAiRun.id.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        run = (await self.db.execute(stmt)).scalar_one_or_none()
        if run is None or run.cancelled_at is not None or await self.next_unread(run) is None:
            return None
        return run

    async def last_active_at(self, run: ScreeningAiRun) -> datetime:
        """When the run last stored a row, or was made."""
        stmt = select(func.max(ScreeningAiSuggestion.created_at)).where(
            ScreeningAiSuggestion.run_id == run.id
        )
        newest = (await self.db.execute(stmt)).scalar_one()
        return max(run.created_at, newest) if newest is not None else run.created_at

    async def failures_in_a_row(self, run_id: UUID) -> int:
        """How many of the run's newest rows, one after the other, are failed calls."""
        other = aliased(ScreeningAiSuggestion)
        last_good = (
            select(func.max(other.created_at))
            .where(other.run_id == run_id, other.outcome != "failed")
            .scalar_subquery()
        )
        stmt = select(func.count()).where(
            ScreeningAiSuggestion.run_id == run_id,
            ScreeningAiSuggestion.created_at > func.coalesce(last_good, text("'-infinity'")),
        )
        return (await self.db.execute(stmt)).scalar_one()

    async def progress(
        self, project_id: UUID, phase: ScreeningPhase, identity: str | None
    ) -> PhaseProgress:
        """Over the live records of the phase. It compares no text, so it is cheap enough to be
        polled. A record selected elsewhere counts only when the AI read it."""
        row = rows_of(ScreeningAiSuggestion, "run_id", ScreeningAiRun.id)
        newest = (
            select(row.assignment_id, row.outcome, row.created_at)
            .select_from(ScreeningAiRun)
            .join(row, true())
            .where(
                ScreeningAiRun.project_id == project_id,
                ScreeningAiRun.phase == phase,
                ScreeningAiRun.consent_id.is_not(None),
                ScreeningAiRun.identity == identity,
            )
            .distinct(row.assignment_id)
            .order_by(row.assignment_id, row.created_at.desc(), row.id.desc())
            .cte("newest")
            .prefix_with("MATERIALIZED", dialect="postgresql")
        )
        live = (
            live_assignments(project_id, phase)
            .with_only_columns(
                ScreeningAssignment.id, selected_elsewhere(LIVE_ARTICLE).label("elsewhere")
            )
            .cte("live")
            .prefix_with("MATERIALIZED", dialect="postgresql")
        )
        outcome = newest.c.outcome
        stmt = (
            select(
                func.count().filter(or_(outcome.is_not(None), ~live.c.elsewhere)),
                func.count().filter(outcome == "read"),
                func.count().filter(outcome == "no_abstract"),
                func.count().filter(outcome == "failed"),
                func.max(newest.c.created_at).filter(outcome == "read"),
            )
            .select_from(live)
            .outerjoin(newest, newest.c.assignment_id == live.c.id)
        )
        return PhaseProgress(*(await self.db.execute(stmt)).one())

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
                LIVE_ARTICLE.created_at,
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

    async def next_unread(self, run: ScreeningAiRun) -> UUID | None:
        """The run's first record, in its own order, that is still live (article in the
        project, not a removed duplicate) and has no row in it."""
        done = looked_up(
            ScreeningAiSuggestion.run_id == run.id,
            ScreeningAiSuggestion.assignment_id == ScreeningAssignment.id,
        )
        stmt = (
            live_assignments(run.project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id)
            .where(any_of(ScreeningAssignment.id, run.assignment_ids), ~done)
        )
        left = set((await self.db.execute(stmt)).scalars())
        return next((i for i in run.assignment_ids if i in left), None)

    async def record(self, *, project_id: UUID, assignment_id: UUID) -> MatchRecord | None:
        """What may be sent of the assignment's article, ``None`` when it is gone."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(
                LIVE_ARTICLE.title,
                LIVE_ARTICLE.abstract,
                LIVE_ARTICLE.publication_year,
                LIVE_ARTICLE.language,
                LIVE_ARTICLE.article_type,
            )
            .where(ScreeningAssignment.id == assignment_id)
        )
        row = (await self.db.execute(stmt)).first()
        return None if row is None else MatchRecord(**row._mapping)

    async def insert_suggestion(self, **values: Any) -> bool:
        """``INSERT ... ON CONFLICT (run_id, assignment_id) DO NOTHING``; True when a row landed."""
        stmt = (
            pg_insert(ScreeningAiSuggestion)
            .values(**values)
            .on_conflict_do_nothing(index_elements=["run_id", "assignment_id"])
            .returning(ScreeningAiSuggestion.id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def cancel(self, run_id: UUID) -> None:
        """Stop a run: ``cancelled_at`` is the only column a run ever changes."""
        await self.db.execute(
            update(ScreeningAiRun)
            .where(ScreeningAiRun.id == run_id, ScreeningAiRun.cancelled_at.is_(None))
            .values(cancelled_at=func.now())
        )

    async def add_run(self, **values: Any) -> ScreeningAiRun:
        """Flush only. Dated when it is made, not when its transaction began: that one may have
        waited for the run lock, and the newest run is the one being read."""
        run = ScreeningAiRun(**values, created_at=func.clock_timestamp())
        self.db.add(run)
        await self.db.flush()
        return run

    async def latest_run(self, project_id: UUID) -> ScreeningAiRun | None:
        stmt = (
            select(ScreeningAiRun)
            .where(ScreeningAiRun.project_id == project_id)
            .order_by(ScreeningAiRun.created_at.desc(), ScreeningAiRun.id.desc())
            .limit(1)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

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
        """Every run key of the old pre-screen, oldest first; none of the AI match."""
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
            .where(ScreeningAiRun.project_id == project_id, ScreeningAiRun.consent_id.is_(None))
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
        """Every row of the old pre-screen for ``assignment_ids`` (project-scoped), newest first."""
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
                ScreeningAiRun.consent_id.is_(None),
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
