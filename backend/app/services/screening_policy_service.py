"""Reading and setting who decides. A save adds rows and never changes one."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import (
    Decides,
    ScreeningPhase,
    ScreeningPhaseChoice,
    ScreeningPolicyRead,
    ScreeningPolicyWrite,
)
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import REQUIRED, PhasePolicy, load_policy


def _choice(policy: PhasePolicy) -> ScreeningPhaseChoice | None:
    if not policy.history:
        return None
    latest = policy.history[-1]
    assert latest.id is not None  # stored rows only, never a previewed one
    return ScreeningPhaseChoice(id=latest.id, decides=latest.decides)


class ScreeningPolicyService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.projects = ProjectRepository(db)
        self.members = ProjectMemberRepository(db)
        self.policies = ScreeningPolicyRepository(db)

    async def read(self, project_id: UUID) -> ScreeningPolicyRead:
        policy = await load_policy(self.db, project_id)
        return ScreeningPolicyRead(
            title_abstract=_choice(policy.title_abstract),
            full_text=_choice(policy.full_text),
            reviewer_capable=await self.members.count_reviewer_capable(project_id),
            can_remove_full_text=not await self.policies.has_full_text_work(project_id=project_id),
        )

    async def set(
        self, project_id: UUID, user_id: UUID, body: ScreeningPolicyWrite
    ) -> ScreeningPolicyRead:
        """One row for each phase that changes. The project row is held ``FOR UPDATE``, so
        no answer is in flight and a second save sees this one's rows."""
        await self.projects.lock_for_update(project_id)
        policy = await load_policy(self.db, project_id)
        seen = (body.expected_title_abstract_id, body.expected_full_text_id)
        current = (_choice(policy.title_abstract), _choice(policy.full_text))
        if seen != tuple(choice.id if choice else None for choice in current):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_POLICY_CHANGED, "Who decides changed since you opened it."
            )
        wanted: dict[ScreeningPhase, Decides] = {
            TITLE_ABSTRACT: body.title_abstract,
            FULL_TEXT: body.full_text,
        }
        changes = {p: d for p, d in wanted.items() if d != policy.phase(p).current}
        if (
            any(REQUIRED.get(d) == 2 for d in changes.values())
            and await self.members.count_reviewer_capable(project_id) < 2
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_TOO_FEW_REVIEWERS,
                "Two people need two members who can screen.",
            )
        if changes.get(FULL_TEXT) == "none" and await self.policies.has_full_text_work(
            project_id=project_id
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_CONFIG_FROZEN,
                "Full text already has answers, so the step stays.",
            )
        for phase, decides in changes.items():
            await self.policies.add(
                project_id=project_id, phase=phase, decides=decides, set_by=user_id
            )
        return await self.read(project_id)
