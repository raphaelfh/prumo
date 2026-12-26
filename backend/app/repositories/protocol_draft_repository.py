"""Protocol drafts: reads and writes. Flushes only; the caller commits.

Every time is the database's ``clock_timestamp()``. A client sends a draft id only to
choose one of its questions (``asked``). Only the worker's two reads (``claim``,
``lock_open``) go by the id alone, which its own start queued; every other read or write
of one draft goes through ``_by_id``.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, TypeVar, cast
from uuid import UUID

from sqlalchemy import Select, Update, func, or_, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.protocol_draft import ProtocolDraft
from app.schemas.protocol_draft import (
    DraftErrorCode,
    DraftKind,
    DraftOutcome,
    ProtocolDraftAsk,
    ProtocolDraftCandidate,
)

#: How long a claimed draft stays open past its run: time to write or to record the failure.
CLAIM_MARGIN_SECONDS = 30
#: How long after its deadline an ended draft still counts as recent: its author gets the
#: text of one that gave back nothing until then.
TEXT_KEPT_FOR = timedelta(days=7)


class ProtocolDraftWriteError(Exception):
    """The database refused to write a draft. Carries no cause: its error quotes the row."""


@dataclass(frozen=True, slots=True)
class LatestDraft:
    """A draft without its large columns, and what the database's clock says of it."""

    draft: ProtocolDraft
    expired: bool  # its deadline has passed
    recent: bool  # by less than TEXT_KEPT_FOR, or not at all
    skipped: list[dict[str, str]]
    unasked: bool  # the question step has stored nothing
    chosen_from: UUID | None  # the asked draft it was chosen from
    kept: list[str]  # the fields a redraw left because a person wrote them


@dataclass(frozen=True, slots=True)
class AskedDraft:
    """A draft that ended with questions, as a choice from it needs it."""

    id: UUID
    input_text: str
    seen_version: int
    candidates: list[ProtocolDraftCandidate]
    kind: DraftKind  # ``suggest``: suggestions; else the questions a vague idea was asked


@dataclass(frozen=True, slots=True)
class IdeaDraft:
    """A draft of an idea that wrote a version."""

    id: UUID
    created_by: UUID
    created_at: datetime
    version: int  # seen_version: the version it wrote
    question: str | None  # the review question it proposed


@dataclass(frozen=True, slots=True)
class WrittenBy:
    """What wrote a version: the model of a draft, and what it drafted from."""

    version: int
    model: str
    source: str  # 'idea' | 'protocol' (pasted)


_S = TypeVar("_S", bound=Select[Any] | Update)


def _by_id(statement: _S, project_id: UUID, draft_id: UUID) -> _S:
    """``statement`` for that draft in that project: the one copy of the predicate."""
    scoped = statement.where(ProtocolDraft.id == draft_id, ProtocolDraft.project_id == project_id)
    return cast(_S, scoped)  # mypy widens ``where`` of a bound union to the union


class ProtocolDraftRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def latest(
        self,
        project_id: UUID,
        *,
        created_by: UUID | None = None,
        request_id: UUID | None = None,
    ) -> LatestDraft | None:
        """The project's newest draft, or ``created_by``'s, or the one their request made.

        An open one is the newest.

        The large columns stay in the database: a page polls this. Of ``question`` it reads
        only whether it is null, of ``choice`` only the draft it names.
        """
        statement = (
            select(
                ProtocolDraft,
                ProtocolDraft.deadline <= func.clock_timestamp(),
                ProtocolDraft.deadline > func.clock_timestamp() - TEXT_KEPT_FOR,
                ProtocolDraft.result["skipped"],
                ProtocolDraft.question.is_(None),
                ProtocolDraft.choice["draft_id"].astext,
                ProtocolDraft.result["kept"],
            )
            .options(
                *(
                    defer(column, raiseload=True)
                    for column in (
                        ProtocolDraft.input_text,
                        ProtocolDraft.engine,
                        ProtocolDraft.prompt,
                        ProtocolDraft.result,
                        ProtocolDraft.generation_snapshot,
                        ProtocolDraft.question,
                        ProtocolDraft.choice,
                    )
                )
            )
            .where(ProtocolDraft.project_id == project_id)
            .order_by(ProtocolDraft.created_at.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        if created_by is not None:
            statement = statement.where(ProtocolDraft.created_by == created_by)
        if request_id is not None:
            statement = statement.where(ProtocolDraft.request_id == request_id)
        row = (await self.db.execute(statement)).first()
        if row is None:
            return None
        return LatestDraft(
            draft=row[0],
            expired=row[1],
            recent=row[2],
            skipped=row[3] or [],
            unasked=row[4],
            chosen_from=None if row[5] is None else UUID(row[5]),
            kept=row[6] or [],
        )

    async def input_text(self, project_id: UUID, draft_id: UUID) -> str:
        statement = _by_id(select(ProtocolDraft.input_text), project_id, draft_id)
        return (await self.db.execute(statement)).scalar_one()

    async def asked(
        self, project_id: UUID, draft_id: UUID, *, created_by: UUID
    ) -> AskedDraft | None:
        """``created_by``'s draft of the project that ended ``asked``; ``None`` for any other."""
        statement = _by_id(
            select(
                ProtocolDraft.input_text,
                ProtocolDraft.seen_version,
                ProtocolDraft.question["candidates"],
                ProtocolDraft.kind,
            ),
            project_id,
            draft_id,
        ).where(ProtocolDraft.created_by == created_by, ProtocolDraft.outcome == "asked")
        row = (await self.db.execute(statement)).first()
        if row is None:
            return None
        return AskedDraft(
            id=draft_id,
            input_text=row[0],
            seen_version=row[1],
            candidates=[ProtocolDraftCandidate.model_validate(item) for item in row[2]],
            kind=cast("DraftKind", row[3]),
        )

    async def suggested(
        self, project_id: UUID, *, created_by: UUID, after: datetime
    ) -> ProtocolDraftAsk | None:
        """``created_by``'s newest suggestion of the project made after ``after``."""
        statement = (
            select(
                ProtocolDraft.id,
                ProtocolDraft.seen_version,
                ProtocolDraft.question["candidates"],
            )
            .where(
                ProtocolDraft.project_id == project_id,
                ProtocolDraft.created_by == created_by,
                ProtocolDraft.kind == "suggest",
                ProtocolDraft.outcome == "asked",
                ProtocolDraft.created_at > after,
            )
            .order_by(ProtocolDraft.created_at.desc())
            .limit(1)
        )
        row = (await self.db.execute(statement)).first()
        if row is None:
            return None
        return ProtocolDraftAsk(
            draft_id=row[0],
            version=row[1],
            candidates=[ProtocolDraftCandidate.model_validate(item) for item in row[2]],
        )

    async def idea_again(self, project_id: UUID, *, created_by: UUID, basis: IdeaDraft) -> str:
        """The idea ``created_by`` last used on ``basis``, their own draft: the text of their
        newest suggestion or redraw since, else of ``basis`` itself."""
        statement = (
            select(ProtocolDraft.input_text)
            .where(
                ProtocolDraft.project_id == project_id,
                ProtocolDraft.created_by == created_by,
                ProtocolDraft.created_at >= basis.created_at,
                # A suggestion's row may replace too (``start_draft``).
                or_(ProtocolDraft.id == basis.id, ProtocolDraft.may_replace),
            )
            .order_by(ProtocolDraft.created_at.desc())
            .limit(1)
        )
        return (await self.db.execute(statement)).scalar_one()

    async def idea_drafts(self, project_id: UUID) -> list[IdeaDraft]:
        """The project's drafts of an idea that ended ``done``, newest first."""
        statement = (
            select(
                ProtocolDraft.id,
                ProtocolDraft.created_by,
                ProtocolDraft.created_at,
                ProtocolDraft.seen_version,
                ProtocolDraft.result["values"]["protocol_metadata.review_question"].astext,
            )
            .where(
                ProtocolDraft.project_id == project_id,
                ProtocolDraft.source == "idea",
                ProtocolDraft.outcome == "done",
            )
            .order_by(ProtocolDraft.created_at.desc())
        )
        return [IdeaDraft(*row) for row in await self.db.execute(statement)]

    async def written_by(self, project_id: UUID) -> list[WrittenBy]:
        """The versions the project's drafts wrote. Reads no text of a draft: only one that
        ended ``done`` wrote, and its ``seen_version`` is then the version it wrote."""
        statement = select(
            ProtocolDraft.seen_version,
            ProtocolDraft.engine["model"].astext,
            ProtocolDraft.source,
        ).where(ProtocolDraft.project_id == project_id, ProtocolDraft.outcome == "done")
        return [WrittenBy(*row) for row in await self.db.execute(statement)]

    async def add(
        self,
        *,
        project_id: UUID,
        created_by: UUID,
        request_id: UUID,
        source: str,
        input_text: str,
        engine: dict[str, Any],
        prompt: dict[str, Any],
        deployment_key: bool,
        seen_version: int,
        queue_seconds: int,
        kind: DraftKind,
        choice: dict[str, Any] | None,
        may_replace: bool,
    ) -> ProtocolDraft:
        draft = ProtocolDraft(
            project_id=project_id,
            created_by=created_by,
            request_id=request_id,
            source=source,
            input_text=input_text,
            engine=engine,
            prompt=prompt,
            deployment_key=deployment_key,
            seen_version=seen_version,
            kind=kind,
            choice=choice,
            may_replace=may_replace,
            deadline=func.clock_timestamp() + timedelta(seconds=queue_seconds),
        )
        self.db.add(draft)
        await self.db.flush()
        return draft

    async def keep_question(
        self, project_id: UUID, draft_id: UUID, question: dict[str, Any]
    ) -> bool:
        """Store what the question step did on an open draft; ``False`` when it was over:
        closed, or past its deadline."""
        statement = _by_id(update(ProtocolDraft), project_id, draft_id).where(
            ProtocolDraft.finished_at.is_(None),
            ProtocolDraft.deadline > func.clock_timestamp(),
        )
        return await self._write_open(statement.values(question=question))

    async def _write_open(self, statement: Update) -> bool:
        """Run one update of a draft; ``False`` when its conditions match no row.

        A database error is raised as :class:`ProtocolDraftWriteError`, without the
        original: it quotes the row.
        """
        try:
            found = await self.db.execute(
                statement.returning(ProtocolDraft.id).execution_options(synchronize_session=False)
            )
            return found.first() is not None
        except DBAPIError as error:
            refused = type(error).__name__
        # Raised out here, so the original is not even its context.
        raise ProtocolDraftWriteError(refused)

    async def claim(self, draft_id: UUID, run_seconds: float) -> ProtocolDraft | None:
        """Take a waiting draft, once, and give it its one deadline; ``None`` for any other."""
        return (
            await self.db.execute(
                update(ProtocolDraft)
                .where(
                    ProtocolDraft.id == draft_id,
                    ProtocolDraft.claimed_at.is_(None),
                    ProtocolDraft.finished_at.is_(None),
                    ProtocolDraft.deadline > func.clock_timestamp(),
                )
                .values(
                    claimed_at=func.clock_timestamp(),
                    deadline=func.clock_timestamp()
                    + timedelta(seconds=run_seconds + CLAIM_MARGIN_SECONDS),
                )
                .returning(ProtocolDraft)
                .execution_options(synchronize_session=False, populate_existing=True)
            )
        ).scalar_one_or_none()

    async def lock_open(self, draft_id: UUID) -> ProtocolDraft | None:
        """The claimed draft, row-locked, while it is still open and in time.

        A successful ``finish`` needs it first, in the same transaction.
        """
        return (
            await self.db.execute(
                select(ProtocolDraft)
                .where(
                    ProtocolDraft.id == draft_id,
                    ProtocolDraft.claimed_at.is_not(None),
                    ProtocolDraft.finished_at.is_(None),
                    ProtocolDraft.deadline > func.clock_timestamp(),
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    async def finish(
        self,
        project_id: UUID,
        draft_id: UUID,
        *,
        outcome: DraftOutcome,
        seen_version: int,
        error_code: DraftErrorCode | None = None,
        filled: Sequence[str] = (),
        result: dict[str, Any] | None = None,
        snapshot: dict[str, Any] | None = None,
        unclaimed: bool = False,
    ) -> bool:
        """Close an open draft; ``False`` when it was already over.

        ``unclaimed`` closes it only while no worker has taken it.
        """
        where = [ProtocolDraft.finished_at.is_(None)]
        if unclaimed:
            where.append(ProtocolDraft.claimed_at.is_(None))
        statement = (
            _by_id(update(ProtocolDraft), project_id, draft_id)
            .where(*where)
            .values(
                finished_at=func.clock_timestamp(),
                outcome=outcome,
                seen_version=seen_version,
                error_code=error_code,
                filled=list(filled),
                result=result,
                generation_snapshot=snapshot,
            )
        )
        return await self._write_open(statement)
