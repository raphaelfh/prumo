"""Repository for ExtractionReviewerReady — upsert keyed on (run, reviewer)."""

from collections.abc import Collection
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import Select, and_, any_, func, literal, select, union
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionReviewerReady,
    ExtractionReviewerState,
)
from app.models.project import ProjectMember
from app.repositories.current_run_repository import resolved_run_ids


class MemberOnRun(NamedTuple):
    """A member of the project next to one of its runs: their role and what they did there."""

    run_id: UUID
    article_id: UUID
    user_id: UUID
    role: str
    ready: bool
    answered: bool


def _members_beside_runs() -> Select[Any]:
    run, member = ExtractionRun, ProjectMember
    ready, answer = ExtractionReviewerReady, ExtractionReviewerState
    answered = (
        select(answer.id)
        .where(answer.run_id == run.id, answer.reviewer_id == member.user_id)
        .exists()
    )
    return (
        select(
            run.id,
            run.article_id,
            member.user_id,
            member.role,
            func.coalesce(ready.is_ready, False),
            answered,
        )
        .select_from(run)
        .join(member, member.project_id == run.project_id)
        .outerjoin(ready, and_(ready.run_id == run.id, ready.reviewer_id == member.user_id))
    )


class ExtractionReviewerReadyRepository:
    """Per-(run, reviewer) advisory "ready" flag."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def upsert(
        self,
        *,
        run_id: UUID,
        reviewer_id: UUID,
        is_ready: bool,
    ) -> ExtractionReviewerReady:
        marked_at = func.now() if is_ready else None
        stmt = (
            insert(ExtractionReviewerReady)
            .values(
                run_id=run_id,
                reviewer_id=reviewer_id,
                is_ready=is_ready,
                marked_ready_at=marked_at,
            )
            .on_conflict_do_update(
                constraint="uq_extraction_reviewer_ready_run_reviewer",
                set_={
                    "is_ready": is_ready,
                    "marked_ready_at": marked_at,
                    # BaseModel.updated_at's onupdate hook does not fire on a Core
                    # ON CONFLICT DO UPDATE, so refresh it explicitly on a toggle.
                    "updated_at": func.now(),
                },
            )
        )
        await self.db.execute(stmt)
        await self.db.flush()
        # ``populate_existing`` overwrites any identity-mapped copy with fresh DB
        # values — without it, a re-upsert in the same session (e.g. toggling
        # is_ready) returns the stale cached row.
        select_stmt = (
            select(ExtractionReviewerReady)
            .where(
                ExtractionReviewerReady.run_id == run_id,
                ExtractionReviewerReady.reviewer_id == reviewer_id,
            )
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(select_stmt)).scalar_one()

    async def members_on_run(self, run_id: UUID) -> list[MemberOnRun]:
        rows = await self.db.execute(_members_beside_runs().where(ExtractionRun.id == run_id))
        return [MemberOnRun(*row) for row in rows]

    async def members_on_started_runs(
        self, *, project_id: UUID, template_id: UUID
    ) -> list[MemberOnRun]:
        """The same, for each article's current run that is in extract and has a ready mark."""
        resolved = resolved_run_ids(project_id=project_id, template_id=template_id)
        mark = ExtractionReviewerReady
        finished_by_somebody = select(mark.run_id).where(mark.is_ready.is_(True))
        stmt = (
            _members_beside_runs()
            .join(resolved, resolved.c.run_id == ExtractionRun.id)
            .where(
                ExtractionRun.stage == ExtractionRunStage.EXTRACT.value,
                ExtractionRun.id.in_(finished_by_somebody),
            )
        )
        return [MemberOnRun(*row) for row in await self.db.execute(stmt)]

    async def worked_on_by_others(self, *, user_id: UUID, run_ids: Collection[UUID]) -> set[UUID]:
        """Of the given runs, those somebody other than ``user_id`` answered in, member or not.

        A proposal by a person counts too: an older quality assessment kept its answers there, and
        starting consensus turns them into answers.
        """
        state, proposal = ExtractionReviewerState, ExtractionProposalRecord
        # One array bind: a project has more runs than a statement has room for.
        asked = any_(literal(list(run_ids), ARRAY(PG_UUID(as_uuid=True))))
        stmt = union(
            select(state.run_id).where(state.run_id == asked, state.reviewer_id != user_id),
            select(proposal.run_id).where(
                proposal.run_id == asked, proposal.source_user_id != user_id
            ),
        )
        return set((await self.db.execute(stmt)).scalars().all())

    async def ready_run_ids(self, *, reviewer_id: UUID, run_ids: Collection[UUID]) -> set[UUID]:
        """Of the given runs, those ``reviewer_id`` marked ready."""
        if not run_ids:
            return set()
        stmt = select(ExtractionReviewerReady.run_id).where(
            ExtractionReviewerReady.run_id.in_(run_ids),
            ExtractionReviewerReady.reviewer_id == reviewer_id,
            ExtractionReviewerReady.is_ready.is_(True),
        )
        return set((await self.db.execute(stmt)).scalars().all())
