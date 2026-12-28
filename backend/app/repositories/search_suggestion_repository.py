"""Suggested search terms: runs and decisions. Flushes only; the caller commits.

Every time is the database's ``clock_timestamp()``. Only the worker's ``claim`` goes by the
id alone, which its own start queued; every other read or write of one run goes through
``_by_id``.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal, TypeVar, cast
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Result,
    Select,
    SmallInteger,
    Text,
    Update,
    and_,
    column,
    func,
    literal,
    or_,
    select,
    true,
    update,
    values,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.base import Executable

from app.models.search_suggestion import SearchSuggestionDecision, SearchSuggestionRun
from app.schemas.search_suggestion import SuggestionDecision, SuggestionErrorCode, Verdict

#: How long a claimed run stays open past its work: time to write or to record the failure.
CLAIM_MARGIN_SECONDS = 30


class SuggestionWriteError(Exception):
    """The database refused a write. Carries no cause: its error quotes the row."""


@dataclass(frozen=True, slots=True)
class FoundRun:
    run: SearchSuggestionRun
    expired: bool  # still open, past its deadline


@dataclass(frozen=True, slots=True)
class ModelUse:
    """What one model offered over its runs, and what became of it."""

    provider: str
    model: str
    question_sent: bool
    offered: int
    accepted: int
    dismissed: int


_S = TypeVar("_S", bound=Select[Any] | Update)


def _by_id(statement: _S, project_id: UUID, run_id: UUID) -> _S:
    """``statement`` for that run in that project: the one copy of the predicate."""
    scoped = statement.where(
        SearchSuggestionRun.id == run_id, SearchSuggestionRun.project_id == project_id
    )
    return cast(_S, scoped)  # mypy widens ``where`` of a bound union to the union


def _open() -> ColumnElement[bool]:
    return SearchSuggestionRun.finished_at.is_(None)


def _in_time() -> ColumnElement[bool]:
    return SearchSuggestionRun.deadline > func.clock_timestamp()


def _found() -> Select[Any]:
    return select(SearchSuggestionRun, and_(_open(), ~_in_time())).execution_options(
        populate_existing=True
    )


class SearchSuggestionRepository:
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

    async def close_expired(self, project_id: UUID, concept_id: str) -> None:
        """End the concept's open run when its deadline has passed, so another can start."""
        await self._write(
            update(SearchSuggestionRun)
            .where(
                SearchSuggestionRun.project_id == project_id,
                SearchSuggestionRun.concept_id == concept_id,
                _open(),
                ~_in_time(),
            )
            .values(finished_at=func.clock_timestamp(), outcome="failed", error_code="STOPPED")
        )

    async def add(
        self,
        *,
        project_id: UUID,
        created_by: UUID,
        request_id: UUID,
        concept_id: str,
        strategy_version: int,
        sends_question: bool,
        engine: dict[str, Any],
        prompt: dict[str, Any],
        queue_seconds: int,
    ) -> UUID | None:
        """A new open run; ``None`` when the request has one or the concept has an open one."""
        added = await self._write(
            insert(SearchSuggestionRun)
            .values(
                project_id=project_id,
                created_by=created_by,
                request_id=request_id,
                concept_id=concept_id,
                strategy_version=strategy_version,
                sends_question=sends_question,
                engine=engine,
                prompt=prompt,
                deadline=func.clock_timestamp() + timedelta(seconds=queue_seconds),
            )
            .on_conflict_do_nothing()
            .returning(SearchSuggestionRun.id)
        )
        return added.scalar_one_or_none()

    async def find(
        self, project_id: UUID, *, request_id: UUID, concept_id: str
    ) -> SearchSuggestionRun | None:
        """The run that request made, else the concept's open one that is still in time."""
        of_request = SearchSuggestionRun.request_id == request_id
        under_way = and_(SearchSuggestionRun.concept_id == concept_id, _open(), _in_time())
        statement = (
            select(SearchSuggestionRun)
            .where(SearchSuggestionRun.project_id == project_id, or_(of_request, under_way))
            .order_by(of_request.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(statement)).scalar_one_or_none()

    async def newest(self, project_id: UUID, limit: int = 50) -> list[FoundRun]:
        """The newest run of each concept, the newest first."""
        newest_ids = (
            select(SearchSuggestionRun.id)
            .where(SearchSuggestionRun.project_id == project_id)
            .distinct(SearchSuggestionRun.concept_id)
            .order_by(SearchSuggestionRun.concept_id, SearchSuggestionRun.created_at.desc())
        )
        statement = (
            _found()
            .where(SearchSuggestionRun.id.in_(newest_ids))
            .order_by(SearchSuggestionRun.created_at.desc())
            .limit(limit)
        )
        return [FoundRun(*row) for row in await self.db.execute(statement)]

    async def one(self, project_id: UUID, run_id: UUID) -> FoundRun | None:
        row = (await self.db.execute(_by_id(_found(), project_id, run_id))).first()
        return None if row is None else FoundRun(*row)

    async def claim(self, run_id: UUID, run_seconds: float) -> SearchSuggestionRun | None:
        """Take a waiting run, once, and give it its one deadline; ``None`` for any other."""
        claimed = await self._write(
            update(SearchSuggestionRun)
            .where(
                SearchSuggestionRun.id == run_id,
                SearchSuggestionRun.claimed_at.is_(None),
                _open(),
                _in_time(),
            )
            .values(
                claimed_at=func.clock_timestamp(),
                deadline=func.clock_timestamp()
                + timedelta(seconds=run_seconds + CLAIM_MARGIN_SECONDS),
            )
            .returning(SearchSuggestionRun)
            .execution_options(populate_existing=True)
        )
        return claimed.scalar_one_or_none()

    async def keep_snapshot(self, project_id: UUID, run_id: UUID, snapshot: dict[str, Any]) -> bool:
        """Store what is about to be sent; ``False`` when the run is closed or late."""
        return await self._write_open(project_id, run_id, {"generation_snapshot": snapshot})

    async def finish(
        self,
        project_id: UUID,
        run_id: UUID,
        *,
        outcome: Literal["done", "nothing", "failed"],
        error_code: SuggestionErrorCode | None = None,
        candidates: Sequence[dict[str, Any]] = (),
        unknown_headings: int = 0,
        unchecked_headings: int = 0,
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
            "unknown_headings": unknown_headings,
            "unchecked_headings": unchecked_headings,
        }
        if snapshot is not None:
            changes["generation_snapshot"] = snapshot
        only_if = [SearchSuggestionRun.claimed_at.is_(None)] if unclaimed else []
        return await self._write_open(project_id, run_id, changes, *only_if)

    async def _write_open(
        self,
        project_id: UUID,
        run_id: UUID,
        changes: dict[str, Any],
        *only_if: ColumnElement[bool],
    ) -> bool:
        written = await self._write(
            _by_id(update(SearchSuggestionRun), project_id, run_id)
            .where(_open(), _in_time(), *only_if)
            .values(changes)
            .returning(SearchSuggestionRun.id)
        )
        return written.first() is not None

    async def decide(
        self,
        project_id: UUID,
        run_id: UUID,
        *,
        decided_by: UUID,
        decisions: Sequence[SuggestionDecision],
    ) -> None:
        """Record verdicts on candidates of a run of the project; one already there stays."""
        given = values(
            column("candidate", SmallInteger), column("verdict", Text), name="given"
        ).data([(decision.candidate, decision.verdict) for decision in decisions])
        rows = _by_id(
            select(
                # Named here: a default of the model would be one id for all the rows.
                func.gen_random_uuid(),
                SearchSuggestionRun.project_id,
                SearchSuggestionRun.id,
                literal(decided_by, PG_UUID(as_uuid=True)),
                given.c.candidate,
                given.c.verdict,
            ).join(given, true()),
            project_id,
            run_id,
        )
        await self._write(
            insert(SearchSuggestionDecision)
            .from_select(["id", "project_id", "run_id", "decided_by", "candidate", "verdict"], rows)
            .on_conflict_do_nothing()
        )

    async def verdicts(self, run_ids: Collection[UUID]) -> dict[tuple[UUID, int], Verdict]:
        """Each decided candidate of those runs; accepted when anybody accepted it."""
        decision = SearchSuggestionDecision
        statement = (
            select(
                decision.run_id,
                decision.candidate,
                func.bool_or(decision.verdict == "accepted"),
            )
            .where(decision.run_id.in_(run_ids))
            .group_by(decision.run_id, decision.candidate)
        )
        return {
            (run_id, candidate): "accepted" if accepted else "dismissed"
            for run_id, candidate, accepted in await self.db.execute(statement)
        }

    async def use_by_model(self, project_id: UUID) -> list[ModelUse]:
        """What each model offered, over the runs whose text may have been sent to it.

        A failed or stopped run counts too; one still in time does not: it has no result yet.
        A candidate counts once, as accepted when anybody accepted it (``verdicts``).
        """
        run, decision = SearchSuggestionRun, SearchSuggestionDecision
        decided = (
            select(
                decision.run_id,
                decision.candidate,
                func.bool_or(decision.verdict == "accepted").label("accepted"),
            )
            .where(decision.project_id == project_id)
            .group_by(decision.run_id, decision.candidate)
            .subquery()
        )
        by_run = (
            select(
                decided.c.run_id,
                func.count().filter(decided.c.accepted).label("accepted"),
                func.count().filter(~decided.c.accepted).label("dismissed"),
            )
            .group_by(decided.c.run_id)
            .subquery()
        )
        sent = (
            run.generation_snapshot["engine"]["provider"].astext,
            run.generation_snapshot["engine"]["model"].astext,
            run.generation_snapshot["question_sent"].as_boolean(),
        )
        statement = (
            select(
                *sent,
                func.sum(func.jsonb_array_length(run.candidates)),
                func.coalesce(func.sum(by_run.c.accepted), 0),
                func.coalesce(func.sum(by_run.c.dismissed), 0),
            )
            .outerjoin(by_run, by_run.c.run_id == run.id)
            .where(
                run.project_id == project_id,
                run.generation_snapshot.is_not(None),
                ~and_(_open(), _in_time()),
            )
            .group_by(*sent)
            .order_by(*sent)
        )
        return [
            ModelUse(provider, model, question_sent, int(offered), int(accepted), int(dismissed))
            for provider, model, question_sent, offered, accepted, dismissed in (
                await self.db.execute(statement)
            )
        ]
