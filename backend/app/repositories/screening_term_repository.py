"""Key terms: what people did with them, and the runs that suggest some. Flushes only.

Rows of ``screening_terms`` are only read and added. Which of them a person may see is
decided by ``screening_term_service``, never here.

Every time is the database's ``clock_timestamp()``. Only the worker's ``claim`` goes by the
id of a run alone, which its own start queued; every other read or write of one run goes
through ``_by_id``, which names the asker too.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal, TypeVar, cast
from uuid import UUID

from sqlalchemy import ColumnElement, Result, Select, Update, and_, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.base import Executable

from app.models.screening_term import ScreeningTerm, ScreeningTermRun
from app.repositories.search_suggestion_repository import (
    CLAIM_MARGIN_SECONDS,
    SuggestionWriteError,
)


class ScreeningTermRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def rows(self, project_id: UUID) -> list[ScreeningTerm]:
        """Everything done with the key terms of the project, by anybody, the oldest first."""
        return await self._read(project_id)

    async def own_rows(
        self, project_id: UUID, person_id: UUID, *, term_id: UUID | None = None
    ) -> list[ScreeningTerm]:
        """What the person did in the project, or with that one term of theirs, the oldest first."""
        only = [ScreeningTerm.person_id == person_id]
        if term_id is not None:
            only.append(ScreeningTerm.term_id == term_id)
        return await self._read(project_id, *only)

    async def _read(self, project_id: UUID, *only: ColumnElement[bool]) -> list[ScreeningTerm]:
        statement = (
            select(ScreeningTerm)
            .where(ScreeningTerm.project_id == project_id, *only)
            .order_by(ScreeningTerm.created_at, ScreeningTerm.id)
            # A row's record or person can be emptied by a delete.
            .execution_options(populate_existing=True)
        )
        return list((await self.db.execute(statement)).scalars().all())

    async def add(self, *, project_id: UUID, person_id: UUID, kind: str, **names: Any) -> None:
        """Append one thing the person did; ``names`` are the columns its ``kind`` takes."""
        self.db.add(ScreeningTerm(project_id=project_id, person_id=person_id, kind=kind, **names))
        await self.db.flush()


@dataclass(frozen=True, slots=True)
class FoundTermRun:
    run: ScreeningTermRun
    expired: bool  # still open, past its deadline


_S = TypeVar("_S", bound=Select[Any] | Update)


def _of(project_id: UUID, person_id: UUID | None) -> ColumnElement[bool]:
    """The runs one person asked for in the project; ``None``: of deleted accounts."""
    return and_(ScreeningTermRun.project_id == project_id, ScreeningTermRun.created_by == person_id)


def _by_id(statement: _S, project_id: UUID, person_id: UUID | None, run_id: UUID) -> _S:
    """``statement`` for that run of that person in that project: the one copy of the predicate."""
    scoped = statement.where(ScreeningTermRun.id == run_id, _of(project_id, person_id))
    return cast(_S, scoped)  # mypy widens ``where`` of a bound union to the union


def _open() -> ColumnElement[bool]:
    return ScreeningTermRun.finished_at.is_(None)


def _in_time() -> ColumnElement[bool]:
    return ScreeningTermRun.deadline > func.clock_timestamp()


def _found() -> Select[Any]:
    return select(ScreeningTermRun, and_(_open(), ~_in_time())).execution_options(
        populate_existing=True
    )


class ScreeningTermRunRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def _write(self, statement: Executable) -> Result[Any]:
        """Run one write; a database error is raised as :class:`SuggestionWriteError`."""
        try:
            return await self.db.execute(
                statement, execution_options={"synchronize_session": False}
            )
        except DBAPIError as error:
            refused = type(error).__name__
        # Raised out here, so the original is not even its context.
        raise SuggestionWriteError(refused)

    async def close_expired(self, project_id: UUID, person_id: UUID) -> None:
        """End the person's open run when its deadline has passed, so another can start."""
        await self._write(
            update(ScreeningTermRun)
            .where(_of(project_id, person_id), _open(), ~_in_time())
            .values(finished_at=func.clock_timestamp(), outcome="failed", error_code="STOPPED")
        )

    async def add(
        self,
        *,
        project_id: UUID,
        created_by: UUID,
        request_id: UUID,
        criteria_hash: str,
        engine: dict[str, Any],
        prompt: dict[str, Any],
        queue_seconds: int,
    ) -> UUID | None:
        """A new open run; ``None`` when the request has one or the person has an open one."""
        added = await self._write(
            insert(ScreeningTermRun)
            .values(
                project_id=project_id,
                created_by=created_by,
                request_id=request_id,
                criteria_hash=criteria_hash,
                engine=engine,
                prompt=prompt,
                deadline=func.clock_timestamp() + timedelta(seconds=queue_seconds),
            )
            .on_conflict_do_nothing()
            .returning(ScreeningTermRun.id)
        )
        return added.scalar_one_or_none()

    async def find(
        self, project_id: UUID, person_id: UUID, *, request_id: UUID
    ) -> ScreeningTermRun | None:
        """The run that request made, else the person's open one that is still in time."""
        of_request = ScreeningTermRun.request_id == request_id
        statement = (
            select(ScreeningTermRun)
            .where(_of(project_id, person_id), or_(of_request, and_(_open(), _in_time())))
            .order_by(of_request.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(statement)).scalar_one_or_none()

    async def newest(self, project_id: UUID, person_id: UUID) -> FoundTermRun | None:
        """The person's newest run in the project."""
        statement = (
            _found()
            .where(_of(project_id, person_id))
            .order_by(ScreeningTermRun.created_at.desc(), ScreeningTermRun.id.desc())
            .limit(1)
        )
        row = (await self.db.execute(statement)).first()
        return None if row is None else FoundTermRun(*row)

    async def one(
        self, project_id: UUID, person_id: UUID | None, run_id: UUID
    ) -> FoundTermRun | None:
        row = (await self.db.execute(_by_id(_found(), project_id, person_id, run_id))).first()
        return None if row is None else FoundTermRun(*row)

    async def counted(self, project_id: UUID) -> tuple[int, int]:
        """The candidates of the project's finished runs, by anybody, and how many of them
        somebody put in use; one used twice counts once."""
        suggested = (
            select(func.coalesce(func.sum(func.jsonb_array_length(ScreeningTermRun.candidates)), 0))
            .where(ScreeningTermRun.project_id == project_id, ScreeningTermRun.outcome == "done")
            .scalar_subquery()
        )
        chosen = (
            select(ScreeningTerm.run_id, ScreeningTerm.candidate)
            .where(ScreeningTerm.project_id == project_id, ScreeningTerm.kind == "used")
            .distinct()
            .subquery()
        )
        used = select(func.count()).select_from(chosen).scalar_subquery()
        found = (await self.db.execute(select(suggested, used))).one()
        return int(found[0]), int(found[1])

    async def claim(self, run_id: UUID, run_seconds: float) -> ScreeningTermRun | None:
        """Take a waiting run, once, and give it its one deadline; ``None`` for any other."""
        claimed = await self._write(
            update(ScreeningTermRun)
            .where(
                ScreeningTermRun.id == run_id,
                ScreeningTermRun.claimed_at.is_(None),
                _open(),
                _in_time(),
            )
            .values(
                claimed_at=func.clock_timestamp(),
                deadline=func.clock_timestamp()
                + timedelta(seconds=run_seconds + CLAIM_MARGIN_SECONDS),
            )
            .returning(ScreeningTermRun)
            .execution_options(populate_existing=True)
        )
        return claimed.scalar_one_or_none()

    async def keep_snapshot(
        self, project_id: UUID, person_id: UUID | None, run_id: UUID, snapshot: dict[str, Any]
    ) -> bool:
        """Store what is about to be sent; ``False`` when the run is closed or late."""
        return await self._write_open(
            project_id, person_id, run_id, {"generation_snapshot": snapshot}
        )

    async def finish(
        self,
        project_id: UUID,
        person_id: UUID | None,
        run_id: UUID,
        *,
        outcome: Literal["done", "nothing", "failed"],
        error_code: str | None = None,
        candidates: Sequence[dict[str, Any]] = (),
        snapshot: dict[str, Any] | None = None,
        unclaimed: bool = False,
    ) -> bool:
        """Close an open run; ``False`` when it is closed or late.

        Without ``snapshot`` the stored one stays. ``unclaimed`` closes it only while no
        worker has taken it.
        """
        changes: dict[str, Any] = {
            "finished_at": func.clock_timestamp(),
            "outcome": outcome,
            "error_code": error_code,
            "candidates": list(candidates),
        }
        if snapshot is not None:
            changes["generation_snapshot"] = snapshot
        only_if = [ScreeningTermRun.claimed_at.is_(None)] if unclaimed else []
        return await self._write_open(project_id, person_id, run_id, changes, *only_if)

    async def _write_open(
        self,
        project_id: UUID,
        person_id: UUID | None,
        run_id: UUID,
        changes: dict[str, Any],
        *only_if: ColumnElement[bool],
    ) -> bool:
        written = await self._write(
            _by_id(update(ScreeningTermRun), project_id, person_id, run_id)
            .where(_open(), _in_time(), *only_if)
            .values(changes)
            .returning(ScreeningTermRun.id)
        )
        return written.first() is not None
