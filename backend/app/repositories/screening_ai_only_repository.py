"""Persistence of the random check: the checks of a project and the records each drew."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, case, func, insert, literal, or_, select, update
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, aliased

from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
)
from app.models.screening_ai import ScreeningAiCheck, ScreeningAiCheckRecord, ScreeningAiDecision
from app.repositories.duplicate_repository import extraction_work
from app.repositories.row_lookup import by_index, looked_up
from app.repositories.screening_ai_repository import shown_a_result
from app.repositories.screening_repository import (
    LIVE_ARTICLE,
    any_of,
    live_assignments,
    selected_elsewhere,
)

CheckEnd = Literal["finished", "given_up", "too_few"]
StopWhy = Literal["choice", "taken_back"]
#: Why the AI makes no decision about a record of an accepted check (the CHECK of
#: ``left_because``).
LeftBecause = Literal[
    "rule", "answered", "seen", "text", "selected", "duplicate", "work", "gone", "decided"
]


@dataclass(frozen=True, slots=True)
class DrawnRecord:
    """One record of a draw, and the reading the check judges it by (none: it failed)."""

    position: int
    assignment_id: UUID
    suggestion_id: UUID | None


@dataclass(frozen=True, slots=True)
class RecordFacts:
    """What speaks against a decision of the AI alone about one live record."""

    article_id: UUID
    decided: bool
    answered: bool
    seen: bool
    selected: bool
    work: bool


@dataclass(frozen=True, slots=True)
class Deciding:
    """An accepted check that was not stopped, with records the AI has not handled."""

    check_id: UUID
    identity: str
    to_go: int
    last_at: datetime


@dataclass(frozen=True, slots=True)
class NewDecision:
    """A decision of the AI alone, with its grounds when it excludes."""

    assignment_id: UUID
    suggestion_id: UUID
    decision: Literal["include", "exclude"]
    criterion: str | None = None
    quote: str | None = None


_ACCEPTED = ScreeningAiCheck.accepted_at.is_not(None)


def _of_checks(
    check_id: InstrumentedAttribute[UUID], *where: ColumnElement[bool]
) -> ColumnElement[bool]:
    """The row belongs to one of these checks. They are read once, as a list, so that no
    statistics can turn it into a join that reads one table whole for each row of the other."""
    ids = select(ScreeningAiCheck.id).where(*where).scalar_subquery()
    return check_id == func.any(func.array(ids))


def _ever_answered() -> ColumnElement[bool]:
    """Somebody ever answered the record, withdrawn or not, or ruled on it."""
    return or_(
        looked_up(ScreeningDecision.assignment_id == ScreeningAssignment.id),
        looked_up(ScreeningArbitration.assignment_id == ScreeningAssignment.id),
    )


def _touched() -> ColumnElement[bool]:
    """``_ever_answered``, or somebody was shown what the AI found in the record."""
    return or_(_ever_answered(), shown_a_result())


def _decided_alone() -> ColumnElement[bool]:
    """A decision of the AI alone about the record stands."""
    withdrawal = aliased(ScreeningAiDecision)
    return looked_up(
        ScreeningAiDecision.assignment_id == ScreeningAssignment.id,
        ScreeningAiDecision.decision != "withdrawn",
        ~looked_up(
            withdrawal.assignment_id == ScreeningAiDecision.assignment_id,
            withdrawal.withdraws_id == ScreeningAiDecision.id,
        ),
    )


class ScreeningAiOnlyRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def is_open(self, project_id: UUID) -> bool:
        stmt = select(ScreeningAiCheck.id).where(
            ScreeningAiCheck.project_id == project_id, ScreeningAiCheck.ended_at.is_(None)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def was_accepted(self, project_id: UUID) -> bool:
        """A check was, stopped since or not."""
        stmt = select(ScreeningAiCheck.id).where(
            ScreeningAiCheck.project_id == project_id, ScreeningAiCheck.accepted_at.is_not(None)
        )
        return (await self.db.execute(stmt.limit(1))).first() is not None

    async def checks(self, project_id: UUID) -> list[ScreeningAiCheck]:
        """Every check of the project as committed now, the newest first. An open one is always
        the newest."""
        stmt = (
            select(ScreeningAiCheck)
            .where(ScreeningAiCheck.project_id == project_id)
            .order_by(ScreeningAiCheck.number.desc())
            .execution_options(populate_existing=True)
        )
        return list((await self.db.execute(stmt)).scalars())

    async def decisions(
        self, project_id: UUID, *, assignment_ids: Sequence[UUID] | None = None
    ) -> list[ScreeningAiDecision]:
        """Every decision the AI made alone in the project, and every one taken back, oldest
        first; of these records only when they are given."""
        row = ScreeningAiDecision
        stmt = (
            select(row)
            .where(_of_checks(row.check_id, ScreeningAiCheck.project_id == project_id))
            .order_by(row.created_at, row.id)
        )
        if assignment_ids is not None:
            stmt = stmt.where(any_of(row.assignment_id, assignment_ids))
        return list((await self.db.execute(stmt)).scalars())

    async def keeps_any(self, project_id: UUID) -> bool:
        """An include of the AI alone that nobody took back, answered by a person since or not."""
        made, withdrawal = ScreeningAiDecision, aliased(ScreeningAiDecision)
        stmt = (
            select(made.id)
            .where(
                _of_checks(made.check_id, ScreeningAiCheck.project_id == project_id),
                made.decision == "include",
                ~looked_up(withdrawal.withdraws_id == made.id),
            )
            .limit(1)
        )
        return (await self.db.execute(stmt)).first() is not None

    async def by_id(self, project_id: UUID, check_id: UUID) -> ScreeningAiCheck | None:
        """The one predicate of ``screening_ai_only.owned_ai_check``."""
        stmt = (
            select(ScreeningAiCheck)
            .where(ScreeningAiCheck.id == check_id, ScreeningAiCheck.project_id == project_id)
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def barred(self, project_id: UUID, identity: str) -> set[UUID]:
        """The live title/abstract records a check may not draw: touched (``_touched``), with
        extraction or quality data, decided by the AI alone, or here already when an earlier check
        under ``identity`` started. That one drew every record it could, so one it left out makes
        no other draw."""
        why_not = [_touched(), extraction_work(LIVE_ARTICLE), _decided_alone()]
        started = await self.db.scalar(
            select(func.max(ScreeningAiCheck.started_at)).where(
                ScreeningAiCheck.project_id == project_id, ScreeningAiCheck.identity == identity
            )
        )
        if started is not None:
            why_not.append(ScreeningAssignment.enrolled_at <= started)
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id)
            .where(or_(*why_not))
        )
        async with by_index(self.db):
            return set((await self.db.execute(stmt)).scalars())

    async def touched_among(
        self, project_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, Literal["answered", "seen"]]:
        """Those of the articles, removed ones too, whose title/abstract record was touched, and
        how."""
        how = case((_ever_answered(), "answered"), else_="seen")
        stmt = select(ScreeningAssignment.article_id, how).where(
            ScreeningAssignment.project_id == project_id,
            ScreeningAssignment.phase == TITLE_ABSTRACT,
            any_of(ScreeningAssignment.article_id, article_ids),
            _touched(),
        )
        async with by_index(self.db, among=article_ids):
            return dict((await self.db.execute(stmt)).tuples().all())

    async def add_check(self, *, drawn: Sequence[tuple[UUID, UUID | None]], **values: Any) -> UUID:
        """The next check of the project with its records in their order; flush only. The caller
        holds the project row."""
        last = select(func.max(ScreeningAiCheck.number)).where(
            ScreeningAiCheck.project_id == values["project_id"]
        )
        number = ((await self.db.execute(last)).scalar_one() or 0) + 1
        check = ScreeningAiCheck(number=number, drawn=len(drawn), **values)
        self.db.add(check)
        await self.db.flush()
        await self.db.execute(
            insert(ScreeningAiCheckRecord),
            [
                {
                    "check_id": check.id,
                    "position": position,
                    "assignment_id": assignment_id,
                    "suggestion_id": suggestion_id,
                }
                for position, (assignment_id, suggestion_id) in enumerate(drawn, start=1)
            ],
        )
        return check.id

    async def records(self, check_id: UUID) -> list[DrawnRecord]:
        """The drawn records that still exist, in the order of the draw."""
        row = ScreeningAiCheckRecord
        stmt = (
            select(row.position, row.assignment_id, row.suggestion_id)
            .where(row.check_id == check_id)
            .order_by(row.position)
        )
        return [DrawnRecord(*found) for found in (await self.db.execute(stmt)).all()]

    async def end(
        self,
        check_id: UUID,
        *,
        by: UUID,
        how: CheckEnd,
        judged: Sequence[tuple[UUID, str, bool]] = (),
        **figures: int,
    ) -> None:
        """End the open check with its figures. ``judged``: each counted record, what people
        decided and whether the AI alone would have dropped it."""
        await self.db.execute(
            update(ScreeningAiCheck)
            .where(ScreeningAiCheck.id == check_id, ScreeningAiCheck.ended_at.is_(None))
            .values(ended_at=func.clock_timestamp(), ended_by=by, ended_how=how, **figures)
        )
        for assignment_id, outcome, would_drop in judged:
            await self.db.execute(
                update(ScreeningAiCheckRecord)
                .where(
                    ScreeningAiCheckRecord.check_id == check_id,
                    ScreeningAiCheckRecord.assignment_id == assignment_id,
                )
                .values(person_outcome=outcome, would_drop=would_drop)
            )

    async def missed(self, check_id: UUID) -> list[tuple[UUID, UUID]]:
        """(assignment, reading) of the records people kept and the AI would have dropped, in the
        order of the draw."""
        row = ScreeningAiCheckRecord
        stmt = (
            select(row.assignment_id, row.suggestion_id)
            .where(
                row.check_id == check_id,
                row.would_drop.is_(True),
                row.person_outcome.in_(("include", "maybe")),
            )
            .order_by(row.position)
        )
        found = (await self.db.execute(stmt)).tuples()
        # ``finish`` marks none without a reading; the column alone does not say so.
        return [(i, reading_id) for i, reading_id in found if reading_id is not None]

    async def titles(self, project_id: UUID, assignment_ids: Sequence[UUID]) -> dict[UUID, str]:
        """The titles of these records, of the live ones only."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id, LIVE_ARTICLE.title)
            .where(any_of(ScreeningAssignment.id, assignment_ids))
        )
        async with by_index(self.db, among=assignment_ids):
            return dict((await self.db.execute(stmt)).tuples().all())

    # --- after an acceptance ------------------------------------------------------------

    async def accept(self, check_id: UUID, *, by: UUID) -> None:
        """A person lets the AI decide on the strength of the result."""
        await self.db.execute(
            update(ScreeningAiCheck)
            .where(ScreeningAiCheck.id == check_id, ScreeningAiCheck.accepted_at.is_(None))
            .values(accepted_at=func.clock_timestamp(), accepted_by=by)
        )

    async def stop(self, project_id: UUID, *, why: StopWhy) -> None:
        """The AI decides nothing more on the strength of any check accepted so far."""
        check = ScreeningAiCheck
        await self.db.execute(
            update(check)
            .where(
                check.project_id == project_id,
                check.accepted_at.is_not(None),
                check.stopped_at.is_(None),
            )
            .values(stopped_at=func.clock_timestamp(), stopped_why=why)
        )

    async def deciding(self, project_id: UUID) -> list[Deciding]:
        """The checks whose decisions are still to be made, the oldest first."""
        check, row = ScreeningAiCheck, ScreeningAiCheckRecord
        live = (check.project_id == project_id, _ACCEPTED, check.stopped_at.is_(None))
        to_go = func.count().filter(row.handled_at.is_(None))
        stmt = (
            select(row.check_id, to_go, func.max(row.handled_at))
            .where(_of_checks(row.check_id, *live))
            .group_by(row.check_id)
            .having(to_go > 0)
        )
        counted = {i: rest for i, *rest in (await self.db.execute(stmt)).all()}
        checks = select(check.id, check.identity, check.accepted_at).where(*live)
        return [
            Deciding(i, identity, counted[i][0], max(filter(None, (accepted_at, counted[i][1]))))
            for i, identity, accepted_at in await self.db.execute(checks.order_by(check.number))
            if i in counted
        ]

    async def to_go(self, project_id: UUID) -> set[UUID]:
        """The records the checks that may still decide have left. The newest accepted check that
        drew a record speaks for it, so that an older one says nothing after that one is done."""
        check, row = ScreeningAiCheck, ScreeningAiCheckRecord
        accepted = (check.project_id == project_id, _ACCEPTED)
        in_order = select(check.id).where(*accepted).order_by(check.number).scalar_subquery()
        newest = (
            select(row.assignment_id, row.check_id, row.handled_at)
            .where(_of_checks(row.check_id, *accepted))
            .distinct(row.assignment_id)
            .order_by(
                row.assignment_id,
                func.array_position(func.array(in_order), row.check_id).desc(),
            )
            .subquery()
        )
        live = select(check.id).where(*accepted, check.stopped_at.is_(None)).scalar_subquery()
        stmt = select(newest.c.assignment_id).where(
            newest.c.handled_at.is_(None), newest.c.check_id == func.any(func.array(live))
        )
        return set((await self.db.execute(stmt)).scalars())

    async def unhandled(
        self,
        check_id: UUID,
        *,
        among: Sequence[UUID] | None = None,
        limit: int | None = None,
    ) -> list[DrawnRecord]:
        """The drawn records the AI has not handled yet, in the order of the draw."""
        row = ScreeningAiCheckRecord
        stmt = (
            select(row.position, row.assignment_id, row.suggestion_id)
            .where(row.check_id == check_id, row.handled_at.is_(None))
            .order_by(row.position)
            .limit(limit)
        )
        if among is not None:
            stmt = stmt.where(any_of(row.assignment_id, among))
        return [DrawnRecord(*found) for found in (await self.db.execute(stmt)).all()]

    async def record_facts(
        self, project_id: UUID, assignment_ids: Sequence[UUID]
    ) -> dict[UUID, RecordFacts]:
        """Of the live ones of these title/abstract records."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(
                ScreeningAssignment.id,
                ScreeningAssignment.article_id,
                _decided_alone(),
                _ever_answered(),
                shown_a_result(),
                selected_elsewhere(LIVE_ARTICLE),
                extraction_work(LIVE_ARTICLE),
            )
            .where(any_of(ScreeningAssignment.id, assignment_ids))
        )
        async with by_index(self.db, among=assignment_ids):
            return {i: RecordFacts(*rest) for i, *rest in (await self.db.execute(stmt)).all()}

    async def store_decisions(self, check_id: UUID, made: Sequence[NewDecision]) -> None:
        """One row for each record the AI decides. An include enrols the report at full text."""
        if made:
            await self.db.execute(
                insert(ScreeningAiDecision), [{"check_id": check_id, **asdict(row)} for row in made]
            )

    async def handled(
        self, check_id: UUID, assignment_ids: Sequence[UUID], why: LeftBecause | None
    ) -> None:
        """The AI is done with these records; ``why`` it decided nothing about them."""
        row = ScreeningAiCheckRecord
        await self.db.execute(
            update(row)
            .where(
                row.check_id == check_id,
                row.handled_at.is_(None),
                any_of(row.assignment_id, assignment_ids),
            )
            .values(handled_at=func.clock_timestamp(), left_because=why)
        )

    async def left(self, project_id: UUID) -> dict[LeftBecause, int]:
        """How many records the AI handled without a decision, by why. Of one that several checks
        drew, only the last time it was handled counts."""
        row = ScreeningAiCheckRecord
        last = (
            select(row.assignment_id, row.left_because)
            .distinct(row.assignment_id)
            .where(_of_checks(row.check_id, ScreeningAiCheck.project_id == project_id, _ACCEPTED))
            .where(row.handled_at.is_not(None))
            .order_by(row.assignment_id, row.handled_at.desc())
            .subquery()
        )
        stmt = (
            select(last.c.left_because, func.count())
            .where(last.c.left_because.is_not(None))
            .group_by(last.c.left_because)
        )
        return dict((await self.db.execute(stmt)).tuples().all())

    async def covered(self, project_id: UUID) -> set[UUID]:
        """The records that an accepted check drew."""
        row = ScreeningAiCheckRecord
        stmt = select(row.assignment_id).where(
            _of_checks(row.check_id, ScreeningAiCheck.project_id == project_id, _ACCEPTED)
        )
        return set((await self.db.execute(stmt)).scalars())

    async def judged(self, check_ids: Sequence[UUID]) -> list[tuple[UUID, UUID, str]]:
        """(check, assignment, what people had decided) of every record these checks counted."""
        row = ScreeningAiCheckRecord
        stmt = select(row.check_id, row.assignment_id, row.person_outcome).where(
            any_of(row.check_id, check_ids), row.person_outcome.is_not(None)
        )
        found = (await self.db.execute(stmt)).tuples()
        return [(check, record, said) for check, record, said in found if said is not None]

    async def take_back(self, decision_ids: Sequence[UUID], *, by: UUID) -> None:
        """A withdrawal of each of these decisions, in the name of ``by``."""
        made = ScreeningAiDecision
        rows = select(
            func.gen_random_uuid(),  # the default of the model would be one id for all
            made.check_id,
            made.assignment_id,
            made.suggestion_id,
            literal("withdrawn"),
            made.id,
            literal(by, PG_UUID(as_uuid=True)),
        ).where(any_of(made.id, decision_ids))
        columns = (
            "id",
            "check_id",
            "assignment_id",
            "suggestion_id",
            "decision",
            "withdraws_id",
            "withdrawn_by",
        )
        await self.db.execute(insert(made).from_select(columns, rows))
