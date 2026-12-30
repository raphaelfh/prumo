"""Persistence of the AI in screening: consents, runs and what each record got.

Every read is keyed by a run the caller already resolved (``get_run`` is the
worker's by-id read; the HTTP side resolves runs by ``project_id``) and selects
live assignments only: an article that left the project or became a removed
duplicate drops out.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Text,
    cast,
    func,
    literal,
    or_,
    select,
    text,
    true,
    update,
)
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.selectable import LateralFromClause

from app.llm.prompts.screening_match import (
    MAX_ABSTRACT_CHARS,
    MAX_LINE_CHARS,
    MAX_TITLE_CHARS,
    SEPARATOR,
)
from app.models.article import Article
from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
)
from app.models.screening_ai import (
    ScreeningAiConsent,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.repositories.row_lookup import by_index, looked_up, rows_of
from app.repositories.screening_repository import (
    ANSWER,
    LIVE_ARTICLE,
    QUEUE_ORDER,
    answered,
    any_of,
    counted_answer,
    live_assignments,
    selected_elsewhere,
)
from app.schemas.screening import ScreeningPhase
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
class ResultRow:
    """One row of the AI match for a record. Of its findings only the verdicts, in the order of
    the run's criteria: ``said`` is what a verdict was before its quotes were lost."""

    id: UUID
    assignment_id: UUID
    run_id: UUID
    created_at: datetime
    outcome: str
    input_hash: str
    match: int | None
    side: str | None
    verdicts: list[str] | None
    said: list[str | None] | None


@dataclass(frozen=True, slots=True)
class RunRow:
    """What a run asked, and of which model."""

    id: UUID
    identity: str
    provider: str
    model: str
    prompt_version: str
    criteria: list[dict[str, Any]]
    created_at: datetime


@dataclass(frozen=True, slots=True)
class ViewRow:
    """That a person was shown a result of a record, or its place by it, and when first."""

    assignment_id: UUID
    suggestion_id: UUID
    person_id: UUID
    what: str
    show_now: bool
    first_seen_at: datetime


@dataclass(frozen=True, slots=True)
class GivenAnswer:
    """An answer or a ruling, whether or not it still counts."""

    assignment_id: UUID
    person_id: UUID
    decision: str
    at: datetime
    withdrawn: bool = False
    ruling: bool = False


@dataclass(frozen=True, slots=True)
class EarlierRun:
    """A run of the old pre-screen that gave suggestions."""

    created_at: datetime
    provider: str
    model: str
    records: int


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


def shown_a_result() -> ColumnElement[bool]:
    """Anybody was ever shown what the AI found in the assignment. A place in the order of AI
    first shows none."""
    return looked_up(
        ScreeningAiView.assignment_id == ScreeningAssignment.id, ScreeningAiView.what != "order"
    )


class ScreeningAiRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def _newest(
        self, project_id: UUID, phase: ScreeningPhase, identity: str | None
    ) -> LateralFromClause:
        """The newest row under one identity of the assignment it is joined to, one lookup for
        each: ``.join(newest, true())``. It compares no text."""
        row, run = ScreeningAiSuggestion, ScreeningAiRun
        runs = await self.db.scalars(
            select(run.id).where(
                run.project_id == project_id,
                run.phase == phase,
                run.consent_id.is_not(None),
                run.identity == identity,
            )
        )
        return (
            select(row.outcome, row.match, row.created_at)
            .where(row.assignment_id == ScreeningAssignment.id, any_of(row.run_id, runs.all()))
            .order_by(row.created_at.desc(), row.id.desc())
            .limit(1)
            .lateral("newest")
        )

    async def get_run(self, run_id: UUID) -> ScreeningAiRun | None:
        """The worker's by-id read: the Celery step carries nothing but the run id."""
        run = await self.db.get(ScreeningAiRun, run_id)
        if run is not None:
            await self.db.refresh(run)  # a cancel committed elsewhere must be seen
        return run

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

    async def identity_at(
        self, project_id: UUID, phase: ScreeningPhase, at: datetime
    ) -> str | None:
        """What the newest consent of that moment let the AI be asked."""
        consent = ScreeningAiConsent
        stmt = (
            select(consent.identity)
            .where(
                consent.project_id == project_id, consent.phase == phase, consent.created_at <= at
            )
            .order_by(consent.created_at.desc(), consent.id.desc())
            .limit(1)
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
        newest = await self._newest(project_id, phase, identity)
        outcome = newest.c.outcome
        stmt = (
            live_assignments(project_id, phase)
            .outerjoin(newest, true())
            .with_only_columns(
                func.count().filter(or_(outcome.is_not(None), ~selected_elsewhere(LIVE_ARTICLE))),
                func.count().filter(outcome == "read"),
                func.count().filter(outcome == "no_abstract"),
                func.count().filter(outcome == "failed"),
                func.max(newest.c.created_at).filter(outcome == "read"),
            )
        )
        async with by_index(self.db):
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
        async with by_index(self.db):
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

    async def results(
        self, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
    ) -> list[ResultRow]:
        """THE read of result rows by record, oldest first; no old suggestion. Asked only through
        ``screening_ai_results.readings_of``."""
        row = rows_of(ScreeningAiSuggestion, "assignment_id", ScreeningAssignment.id)
        stmt = (
            live_assignments(project_id, phase)
            .join(row, true())
            .with_only_columns(
                row.id,
                row.assignment_id,
                row.run_id,
                row.created_at,
                row.outcome,
                row.input_hash,
                row.match,
                row.side,
                func.jsonb_path_query_array(row.criteria, cast("$[*].verdict", JSONPATH)),
                func.jsonb_path_query_array(row.criteria, cast("$[*].said", JSONPATH)),
            )
            .where(
                any_of(ScreeningAssignment.id, assignment_ids),
                row.input_hash.is_not(None),  # no row of the old pre-screen has one
            )
            .order_by(row.created_at, row.id)
        )
        async with by_index(self.db, among=assignment_ids):
            return [ResultRow(*found) for found in (await self.db.execute(stmt)).all()]

    async def runs_of_phase(self, project_id: UUID, phase: ScreeningPhase) -> list[RunRow]:
        """Every run of the AI match in the phase, oldest first."""
        run = ScreeningAiRun
        stmt = (
            select(
                run.id,
                run.identity,
                run.engine["provider"].astext,
                run.engine["model"].astext,
                run.prompt["version"].astext,
                run.prompt["criteria"],
                run.created_at,
            )
            .where(run.project_id == project_id, run.phase == phase, run.consent_id.is_not(None))
            .order_by(run.created_at, run.id)
        )
        return [RunRow(*found) for found in (await self.db.execute(stmt)).all()]

    async def words(
        self, suggestion_ids: Sequence[UUID]
    ) -> dict[UUID, tuple[list[dict[str, Any]], str]]:
        """The findings with their quotes, and the sentence, of ``read`` rows that ``readings_of``
        gave: for records their reader may see, or that the AI alone decides."""
        row = ScreeningAiSuggestion
        stmt = select(row.id, row.criteria, row.reason).where(any_of(row.id, suggestion_ids))
        return {i: (criteria, reason) for i, criteria, reason in await self.db.execute(stmt)}

    async def input_hashes(
        self, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
    ) -> dict[UUID, str]:
        """The text of today of these records only, hashed."""
        stmt = (
            live_assignments(project_id, phase)
            .with_only_columns(ScreeningAssignment.id, _input_hash(LIVE_ARTICLE))
            .where(any_of(ScreeningAssignment.id, assignment_ids))
        )
        async with by_index(self.db, among=assignment_ids):
            return dict((await self.db.execute(stmt)).tuples().all())

    async def place(
        self, project_id: UUID, phase: ScreeningPhase, identity: str | None, match: int
    ) -> tuple[int, int]:
        """How many live records were read under ``identity``, and how many of them match
        lower."""
        newest = await self._newest(project_id, phase, identity)
        stmt = (
            live_assignments(project_id, phase)
            .join(newest, true())
            .where(newest.c.outcome == "read")
            .with_only_columns(func.count(), func.count().filter(newest.c.match < match))
        )
        async with by_index(self.db):
            read, lower = (await self.db.execute(stmt)).one()
        return read, lower

    async def kept_candidates(
        self, project_id: UUID, phase: ScreeningPhase, identity: str | None
    ) -> dict[UUID, int]:
        """The match under ``identity`` of each live record that somebody kept or ruled on.
        Whether it is kept today is for ``screening_outcome.is_kept``."""
        newest = await self._newest(project_id, phase, identity)
        stmt = (
            live_assignments(project_id, phase)
            .join(newest, true())
            .where(
                newest.c.outcome == "read",
                or_(
                    looked_up(
                        ScreeningDecision.assignment_id == ScreeningAssignment.id,
                        ScreeningDecision.decision.in_(("include", "maybe")),
                        counted_answer(),
                    ),
                    looked_up(ScreeningArbitration.assignment_id == ScreeningAssignment.id),
                ),
            )
            .with_only_columns(ScreeningAssignment.id, newest.c.match)
        )
        async with by_index(self.db):
            return dict((await self.db.execute(stmt)).tuples().all())

    async def store_views(
        self,
        *,
        person_id: UUID,
        what: Literal["match", "findings", "second_look", "order", "suggestion"],
        shown: Sequence[tuple[UUID, UUID]],
        show_now: bool = False,
    ) -> None:
        """Mark each ``(assignment, suggestion)`` as shown to the person, or for ``order`` as
        placed in their list; the first time stands. A record deleted since it was read takes
        no mark. The caller commits before it replies."""
        if not shown:
            return
        still_there = (
            select(
                func.gen_random_uuid(),
                ScreeningAssignment.id,
                literal(person_id, PG_UUID(as_uuid=True)),
                ScreeningAiSuggestion.id,
                literal(what, Text),
                literal(show_now),
            )
            .join(
                ScreeningAssignment, ScreeningAssignment.id == ScreeningAiSuggestion.assignment_id
            )
            .where(any_of(ScreeningAiSuggestion.id, [reading for _, reading in shown]))
            .order_by(ScreeningAssignment.id, ScreeningAiSuggestion.id)  # one order: no deadlock
            .with_for_update(read=True, key_share=True, of=ScreeningAssignment)
        )
        columns = ["id", "assignment_id", "person_id", "suggestion_id", "what", "show_now"]
        await self.db.execute(
            pg_insert(ScreeningAiView)
            .from_select(columns, still_there, include_defaults=False)
            .on_conflict_do_nothing(constraint="uq_screening_ai_views_person_result_what")
        )

    async def views(
        self, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
    ) -> list[ViewRow]:
        """What was shown of these records, to anybody."""
        view = rows_of(ScreeningAiView, "assignment_id", ScreeningAssignment.id)
        stmt = (
            live_assignments(project_id, phase)
            .join(view, true())
            .with_only_columns(
                view.assignment_id,
                view.suggestion_id,
                view.person_id,
                view.what,
                view.show_now,
                view.first_seen_at,
            )
            .where(any_of(ScreeningAssignment.id, assignment_ids))
        )
        async with by_index(self.db, among=assignment_ids):
            return [ViewRow(*found) for found in (await self.db.execute(stmt)).all()]

    async def given_answers(
        self, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
    ) -> list[GivenAnswer]:
        """Every answer and ruling ever given on these records, oldest first."""
        ruling = rows_of(ScreeningArbitration, "assignment_id", ScreeningAssignment.id)
        records = live_assignments(project_id, phase).where(
            any_of(ScreeningAssignment.id, assignment_ids)
        )
        answers = records.join(ANSWER, true()).with_only_columns(
            ANSWER.assignment_id,
            ANSWER.reviewer_id,
            ANSWER.decision,
            ANSWER.created_at,
            ~counted_answer(ANSWER),
        )
        rulings = records.join(ruling, true()).with_only_columns(
            ruling.assignment_id, ruling.decided_by, ruling.decision, ruling.created_at
        )
        async with by_index(self.db, among=assignment_ids):
            answered = await self.db.execute(answers.where(ANSWER.decision != "withdrawn"))
            ruled = await self.db.execute(rulings)
        given = [
            GivenAnswer(record, person, decision, at, withdrawn=withdrawn)
            for record, person, decision, at, withdrawn in answered.tuples()
        ]
        given += [
            GivenAnswer(record, person, decision, at, ruling=True)
            for record, person, decision, at in ruled.tuples()
        ]
        return sorted(given, key=lambda g: g.at)

    async def earlier_runs(self, project_id: UUID) -> list[EarlierRun]:
        """The runs of the old pre-screen with the records each gave a suggestion for, oldest
        first."""
        run = ScreeningAiRun
        given = rows_of(ScreeningAiSuggestion, "run_id", run.id)
        stmt = (
            select(
                run.created_at,
                run.engine["provider"].astext,
                run.engine["model"].astext,
                func.count(),
            )
            .join(given, true())
            .where(
                run.project_id == project_id,
                run.consent_id.is_(None),
                given.outcome == "ok",
            )
            .group_by(run.id)
            .order_by(run.created_at, run.id)
        )
        return [EarlierRun(*row) for row in (await self.db.execute(stmt)).all()]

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
        async with by_index(self.db, among=run.assignment_ids):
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
