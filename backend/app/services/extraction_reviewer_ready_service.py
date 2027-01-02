"""Who is expected to answer an article, and who of them has finished.

Owns the write path of the "ready" mark (HITL Phase 2) and the ONE rule of whom a run waits
for: the "N/M finished" and "N of M reviewers answered" figures, the questions before consensus
and before publishing, and "Ready to compare" in the lists all come from it. Advisory: it never gates a stage.

Expected are the members whose role is to review. A manager, or a member who settles
differences, counts once they have answered or finished in that run; in a project with no
reviewer the managers are the ones expected. Somebody who left is not waited for.

Blind review (ADR-0012): that a manager answered or finished is told only to the caller
themselves and to whoever the run reveals peers to. Everybody else gets both figures without
them, except in a project with no reviewer, where the managers are the ones expected. How many
answered is told only to whoever the run reveals peers to. WHO finished follows the same line:
``reviewers_ready`` holds the caller's own entry only.
"""

from collections.abc import Collection, Iterable
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import ProjectMemberRole
from app.repositories.extraction_reviewer_ready_repository import (
    ExtractionReviewerReadyRepository,
    MemberOnRun,
)
from app.repositories.project_repository import ProjectMemberRepository
from app.schemas.extraction_run import OthersOnRun, RunReadyStateResponse
from app.services.article_read_service import hold_run_for_work


def expected_on_run(
    members: Iterable[MemberOnRun], *, caller_id: UUID, include_peers: bool
) -> list[MemberOnRun]:
    """The members this run waits for, as the caller may know them."""
    by_role: dict[str, list[MemberOnRun]] = {role.value: [] for role in ProjectMemberRole}
    for member in members:
        by_role[member.role].append(member)
    managers = by_role[ProjectMemberRole.MANAGER.value]
    settling = by_role[ProjectMemberRole.CONSENSUS.value]
    asked = by_role[ProjectMemberRole.REVIEWER.value]
    if asked:
        settling = managers + settling
    else:
        asked = managers
    return asked + [
        member
        for member in settling
        if (member.answered or member.ready) and (include_peers or member.user_id == caller_id)
    ]


class ExtractionReviewerReadyService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._repo = ExtractionReviewerReadyRepository(db)

    async def mark_ready(self, *, run_id: UUID, reviewer_id: UUID, is_ready: bool) -> None:
        """Raises ``ArticleRemovedDuplicateError`` when the article was removed as a duplicate."""
        await hold_run_for_work(self.db, run_id, ends_answering=is_ready)
        await self._repo.upsert(run_id=run_id, reviewer_id=reviewer_id, is_ready=is_ready)

    async def ready_summary(
        self, *, run_id: UUID, caller_id: UUID, include_peers: bool = False
    ) -> RunReadyStateResponse:
        """Of the people this run waits for, how many have finished, and how many answered."""
        expected = expected_on_run(
            await self._repo.members_on_run(run_id),
            caller_id=caller_id,
            include_peers=include_peers,
        )
        ready = [member.user_id for member in expected if member.ready]
        return RunReadyStateResponse(
            ready_count=len(ready),
            answered_count=sum(member.answered for member in expected) if include_peers else None,
            reviewer_count=len(expected),
            reviewers_ready=ready if include_peers else [uid for uid in ready if uid == caller_id],
        )

    async def others_on_runs(
        self, *, project_id: UUID, user_id: UUID, run_ids: Collection[UUID]
    ) -> dict[UUID, OthersOnRun]:
        """Who besides ``user_id`` has to do with each run: the ONE rule of working alone.

        ``none``: nobody else can answer, and nobody else did, so finishing and publishing are one
        step. ``left``: nobody else can answer any more, and somebody did; their answers are
        compared first. ``team``: somebody else can answer. It tells that a person answered, so
        only whoever may start consensus is told (``others_told``).
        """
        if await ProjectMemberRepository(self.db).count_reviewer_capable(project_id) != 1:
            return dict.fromkeys(run_ids, "team")
        worked_on = await self._repo.worked_on_by_others(user_id=user_id, run_ids=run_ids)
        return {run_id: "left" if run_id in worked_on else "none" for run_id in run_ids}

    async def articles_everybody_finished(
        self, *, project_id: UUID, template_id: UUID, caller_id: UUID, include_peers: bool
    ) -> set[UUID]:
        """Articles still being answered on the template whose expected people have all finished.

        Not those the caller has to themselves: with nobody's answers to compare, they publish.
        """
        by_run: dict[UUID, list[MemberOnRun]] = {}
        for member in await self._repo.members_on_started_runs(
            project_id=project_id, template_id=template_id
        ):
            by_run.setdefault(member.run_id, []).append(member)
        if not by_run:
            return set()
        others = await self.others_on_runs(
            project_id=project_id, user_id=caller_id, run_ids=by_run.keys()
        )
        return {
            members[0].article_id
            for run_id, members in by_run.items()
            if others[run_id] != "none"
            and all(
                member.ready
                for member in expected_on_run(
                    members, caller_id=caller_id, include_peers=include_peers
                )
            )
        }
