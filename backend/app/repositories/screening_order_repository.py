"""One person's own order of a project's title/abstract records, and the answers it is
learned from.

Every call takes the project and the person, and touches that person's rows only.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningOrder,
)
from app.repositories.row_lookup import by_index
from app.repositories.screening_repository import (
    LIVE_ARTICLE,
    QUEUE_ORDER,
    any_of,
    counted_answer,
    live_assignments,
)

# Past this a request that has not ended is taken for lost, and an answer asks again.
_LOST_AFTER = timedelta(minutes=5)
# Rows read at a time: the texts of a project are never all in memory.
_CHUNK = 1000


@dataclass(frozen=True, slots=True)
class OrderState:
    """Where a person's order stands, without the list."""

    is_on: bool
    learned_at: datetime | None
    learned_through: datetime | None
    learned_from: int | None
    version: int | None


@dataclass(frozen=True, slots=True)
class MyAnswer:
    assignment_id: UUID
    kept: bool
    created_at: datetime


@dataclass(frozen=True, slots=True)
class RecordText:
    assignment_id: UUID
    title: str
    abstract: str | None
    keywords: list[str] | None
    mesh_terms: list[str] | None


def _counted_answers(person_id: UUID) -> Select[tuple[UUID, bool, datetime]]:
    """The person's newest counted answer on each record, of any project and phase."""
    return (
        select(
            ScreeningDecision.assignment_id,
            (ScreeningDecision.decision != "exclude").label("kept"),
            ScreeningDecision.created_at,
        )
        .where(ScreeningDecision.reviewer_id == person_id, counted_answer())
        .distinct(ScreeningDecision.assignment_id)
        .order_by(
            ScreeningDecision.assignment_id,
            ScreeningDecision.created_at.desc(),
            ScreeningDecision.id.desc(),
        )
    )


def _own(project_id: UUID, person_id: UUID) -> ColumnElement[bool]:
    return and_(ScreeningOrder.project_id == project_id, ScreeningOrder.person_id == person_id)


class ScreeningOrderRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def state(self, *, project_id: UUID, person_id: UUID) -> OrderState | None:
        stmt = select(
            ScreeningOrder.is_on,
            ScreeningOrder.learned_at,
            ScreeningOrder.learned_through,
            ScreeningOrder.learned_from,
            ScreeningOrder.version,
        ).where(_own(project_id, person_id))
        row = (await self.db.execute(stmt)).one_or_none()
        return None if row is None else OrderState(*row)

    async def learned_list(
        self, *, project_id: UUID, person_id: UUID
    ) -> tuple[datetime, list[UUID]] | None:
        """When the person's order was learned, and the order; ``None`` while sorting is off or
        nothing was learned."""
        stmt = select(ScreeningOrder.learned_at, ScreeningOrder.assignment_ids).where(
            _own(project_id, person_id), ScreeningOrder.is_on
        )
        row = (await self.db.execute(stmt)).one_or_none()
        if row is None or row.learned_at is None or row.assignment_ids is None:
            return None
        return row.learned_at, row.assignment_ids

    async def set_on(self, *, project_id: UUID, person_id: UUID, is_on: bool) -> None:
        """Turn the person's sorting on or off; what was learned stays."""
        stmt = insert(ScreeningOrder).values(
            project_id=project_id, person_id=person_id, is_on=is_on
        )
        await self.db.execute(
            stmt.on_conflict_do_update(
                index_elements=["project_id", "person_id"], set_={"is_on": is_on}
            )
        )

    async def count_rows_since(self, *, person_id: UUID, since: datetime) -> int:
        """The person's rows after ``since``, of any project and withdrawn or not: never fewer
        than the newer ones of ``my_answers``, and cheap to ask after every answer."""
        stmt = select(func.count()).where(
            ScreeningDecision.reviewer_id == person_id, ScreeningDecision.created_at > since
        )
        return (await self.db.execute(stmt)).scalar_one()

    async def my_answers(self, *, project_id: UUID, person_id: UUID) -> list[MyAnswer]:
        """THE set an order is learned from, and every count of it: the person's newest counted
        answer on each live title/abstract record. Kept is Include or Maybe, the rest Exclude.

        Two reads on purpose: joined in one, and with statistics that expect a few rows, Postgres
        compares every record of the project with every answer.
        """
        async with by_index(self.db):
            rows = (await self.db.execute(_counted_answers(person_id))).all()
            here = (
                live_assignments(project_id, TITLE_ABSTRACT)
                .with_only_columns(ScreeningAssignment.id)
                .where(any_of(ScreeningAssignment.id, [row.assignment_id for row in rows]))
            )
            live = set((await self.db.execute(here)).scalars())
        return [MyAnswer(*row) for row in rows if row.assignment_id in live]

    async def request(self, *, project_id: UUID, person_id: UUID) -> bool:
        """Mark a learning as asked for, unless one is on its way or sorting is off.

        One statement, so that of two callers at once only one gets True.
        """
        now = func.clock_timestamp()
        stmt = (
            insert(ScreeningOrder)
            .values(project_id=project_id, person_id=person_id, requested_at=now)
            .on_conflict_do_update(
                index_elements=["project_id", "person_id"],
                set_={"requested_at": now},
                where=and_(
                    ScreeningOrder.is_on,
                    or_(
                        ScreeningOrder.requested_at.is_(None),
                        ScreeningOrder.requested_at < now - _LOST_AFTER,
                    ),
                ),
            )
            .returning(ScreeningOrder.project_id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def end_request(self, *, project_id: UUID, person_id: UUID) -> None:
        await self._update(_own(project_id, person_id), requested_at=None)

    async def save(
        self,
        *,
        project_id: UUID,
        person_id: UUID,
        assignment_ids: Sequence[UUID],
        learned_through: datetime,
        learned_from: int,
        version: int,
    ) -> bool:
        """Store the order and end its request; False when the stored one is as new or newer."""
        return await self._update(
            _own(project_id, person_id),
            or_(
                ScreeningOrder.learned_through.is_(None),
                ScreeningOrder.learned_through < learned_through,
            ),
            assignment_ids=list(assignment_ids),
            learned_at=func.clock_timestamp(),
            learned_through=learned_through,
            learned_from=learned_from,
            version=version,
            requested_at=None,
        )

    async def _update(self, *where: ColumnElement[bool], **values: Any) -> bool:
        """Whether the row was there to change."""
        stmt = (
            update(ScreeningOrder)
            .where(*where)
            .values(**values)
            .returning(ScreeningOrder.project_id)
            .execution_options(synchronize_session=False)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def live_ids(self, *, project_id: UUID) -> list[UUID]:
        """The live title/abstract records, in ``QUEUE_ORDER``."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id)
            .order_by(*QUEUE_ORDER)
        )
        async with by_index(self.db):
            return list((await self.db.execute(stmt)).scalars())

    async def texts(
        self, *, project_id: UUID, assignment_ids: Sequence[UUID]
    ) -> AsyncIterator[RecordText]:
        """The given records that are live. Ids in ``QUEUE_ORDER`` give texts in that order.

        Plain reads of ``_CHUNK`` ids, not a server-side cursor: asyncpg cannot open one with
        the statement cache off, as the worker's engine has it.
        """
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(
                ScreeningAssignment.id,
                LIVE_ARTICLE.title,
                LIVE_ARTICLE.abstract,
                LIVE_ARTICLE.keywords,
                LIVE_ARTICLE.mesh_terms,
            )
            .order_by(*QUEUE_ORDER)
        )
        for start in range(0, len(assignment_ids), _CHUNK):
            chunk = assignment_ids[start : start + _CHUNK]
            async with by_index(self.db):
                rows = await self.db.execute(stmt.where(any_of(ScreeningAssignment.id, chunk)))
            for row in rows:
                yield RecordText(*row)
