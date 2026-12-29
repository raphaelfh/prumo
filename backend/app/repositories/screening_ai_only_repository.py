"""Persistence of the random check: the checks of a project and the records each drew."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, func, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
)
from app.models.screening_ai import ScreeningAiCheck, ScreeningAiCheckRecord, ScreeningAiRun
from app.repositories.duplicate_repository import extraction_work
from app.repositories.row_lookup import by_index, looked_up
from app.repositories.screening_ai_repository import shown_a_result
from app.repositories.screening_repository import LIVE_ARTICLE, any_of, live_assignments

CheckEnd = Literal["finished", "given_up", "too_few"]


@dataclass(frozen=True, slots=True)
class DrawnRecord:
    """One record of a draw, and the reading the check judges it by (none: it failed)."""

    position: int
    assignment_id: UUID
    suggestion_id: UUID | None


def _touched() -> ColumnElement[bool]:
    """Somebody ever answered the record, withdrawn or not, ruled on it, or was shown what the AI
    found in it."""
    return or_(
        looked_up(ScreeningDecision.assignment_id == ScreeningAssignment.id),
        looked_up(ScreeningArbitration.assignment_id == ScreeningAssignment.id),
        shown_a_result(),
    )


class ScreeningAiOnlyRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def is_open(self, project_id: UUID) -> bool:
        stmt = select(ScreeningAiCheck.id).where(
            ScreeningAiCheck.project_id == project_id, ScreeningAiCheck.ended_at.is_(None)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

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
        extraction or quality data, or here already when an earlier check under ``identity``
        started. That one drew every record it could, so one it left out makes no other draw."""
        why_not = [_touched(), extraction_work(LIVE_ARTICLE)]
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

    async def touched_among(self, project_id: UUID, article_ids: Sequence[UUID]) -> set[UUID]:
        """Those of the articles, removed ones too, whose title/abstract record was touched."""
        stmt = select(ScreeningAssignment.article_id).where(
            ScreeningAssignment.project_id == project_id,
            ScreeningAssignment.phase == TITLE_ABSTRACT,
            any_of(ScreeningAssignment.article_id, article_ids),
            _touched(),
        )
        async with by_index(self.db, among=article_ids):
            return set((await self.db.execute(stmt)).scalars())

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

    async def judged(self, project_id: UUID) -> list[tuple[UUID, UUID, str]]:
        """(check, assignment, what people had decided) of every record an ended check of the
        project counted."""
        row = ScreeningAiCheckRecord
        stmt = (
            select(row.check_id, row.assignment_id, row.person_outcome)
            .join(ScreeningAiCheck, ScreeningAiCheck.id == row.check_id)
            .where(ScreeningAiCheck.project_id == project_id, row.person_outcome.is_not(None))
        )
        found = (await self.db.execute(stmt)).tuples()
        return [(check, record, said) for check, record, said in found if said is not None]

    async def asked_with(
        self, project_id: UUID, identities: Sequence[str]
    ) -> dict[str, tuple[str, str, str]]:
        """(provider, model, prompt version) behind each identity: it covers all three."""
        run = ScreeningAiRun
        stmt = (
            select(
                run.identity,
                run.engine["provider"].astext,
                run.engine["model"].astext,
                run.prompt["version"].astext,
            )
            .where(run.project_id == project_id, run.identity.in_(identities))
            .distinct()
        )
        found = (await self.db.execute(stmt)).tuples()
        return {
            identity: (provider, model, version)
            for identity, provider, model, version in found
            if identity is not None
        }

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
