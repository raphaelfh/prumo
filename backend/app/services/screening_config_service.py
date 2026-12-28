"""Screening setup: what the screen reads and the AI-visibility switch.

Writers merge into ``projects.settings.screening`` so a later sibling key needs no
migration.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import ScreeningConfigRead
from app.schemas.screening_ai import ScreeningAiConfigRead, ScreeningAiPhaseConfigRead
from app.services.project_ai_context import load_exclusion_reasons
from app.services.screening_assignment_states import assignment_states
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import load_policy
from app.services.screening_settings import (
    SCREENING_SETTINGS_KEY,
    ai_visible_since_of,
    screening_roles,
)


class ProjectNotFoundError(Exception):
    pass


class ScreeningConfigService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.projects = ProjectRepository(db)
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
                title_abstract=ScreeningAiPhaseConfigRead(match=policy.title_abstract.ai_match)
            ),
        )

    async def set_ai_visible(self, project_id: UUID, value: bool) -> None:
        """Turn the AI suggestion on for reviewers. One-way: once on (``ai_visible_since``
        is stored) it never turns off, so no decision is ever made under a changed rule."""
        project = await self.projects.lock_for_update(project_id)
        if project is None:
            raise ProjectNotFoundError
        since = ai_visible_since_of(project.settings)
        if not value and since is not None:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_VISIBLE_LOCKED,
                "The AI suggestion was shown to reviewers, so it cannot be hidden again.",
            )
        stamp = since or (datetime.now(UTC) if value else None)

        def merge(old: dict[str, object] | None) -> dict[str, object]:
            merged = {**(old or {}), "ai_visible": value}
            if stamp is not None:
                merged["ai_visible_since"] = stamp.isoformat()
            return merged

        await self.projects.update_settings_key(project_id, SCREENING_SETTINGS_KEY, merge)
