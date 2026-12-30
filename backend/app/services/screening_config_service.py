"""Screening setup: what the screen reads."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.project_repository import ProjectMemberRepository
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.screening import ScreeningConfigRead
from app.schemas.screening_ai import ScreeningAiConfigRead, ScreeningAiPhaseConfigRead
from app.services.project_ai_context import load_exclusion_reasons
from app.services.screening_ai_results import check_open
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from app.services.screening_settings import screening_roles


class ScreeningConfigService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.members = ProjectMemberRepository(db)
        self.screening = ScreeningRepository(db)

    async def read(self, project_id: UUID, viewer_id: UUID) -> ScreeningConfigRead:
        policy = await load_policy(self.db, project_id)
        enrolled = await self.screening.count_enrolled(project_id=project_id, phase=TITLE_ABSTRACT)
        roles = await screening_roles(self.db, project_id, viewer_id)
        full_text = await assignment_states(
            self.db, project_id=project_id, phase=FULL_TEXT, policy=policy
        )
        return ScreeningConfigRead(
            reviewer_count=policy.title_abstract.required,
            full_text_reviewer_count=policy.full_text.required,
            full_text_enrolled=len(full_text),
            reviewer_capable=await self.members.count_reviewer_capable(project_id),
            enrolled=enrolled,
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            exclusion_reasons=await load_exclusion_reasons(self.db, project_id),
            title_abstract_decides=policy.title_abstract.current,
            full_text_decides=policy.full_text.current,
            ai=ScreeningAiConfigRead(
                title_abstract=ScreeningAiPhaseConfigRead(
                    match=policy.title_abstract.ai_match,
                    shows="before" if policy.title_abstract.ai_first else "after",
                    checking=await check_open(self.db, project_id),
                    accepted=await ScreeningAiOnlyRepository(self.db).was_accepted(project_id),
                )
            ),
        )
