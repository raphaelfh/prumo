"""Screening setup: what the screen reads, enrollment, and the AI-visibility switch.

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
from app.schemas.screening import (
    ScreeningConfigRead,
    ScreeningEnrollResult,
    ScreeningPhase,
)
from app.services.article_read_service import owned_articles
from app.services.project_ai_context import load_exclusion_reasons
from app.services.screening_assignment_states import assignment_states
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import load_policy
from app.services.screening_review_service import full_text_candidates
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
        total = await self.screening.count_project_articles(project_id=project_id)
        removed = await self.screening.count_removed(project_id=project_id)
        roles = await screening_roles(self.db, project_id, viewer_id)
        ready = await full_text_candidates(self.db, project_id=project_id, policy=policy)
        full_text = await assignment_states(
            self.db, project_id=project_id, phase=FULL_TEXT, policy=policy
        )
        return ScreeningConfigRead(
            reviewer_count=policy.title_abstract.required,
            full_text_reviewer_count=policy.full_text.required,
            full_text_ready=len(ready),
            full_text_enrolled=len(full_text),
            reviewer_capable=await self.members.count_reviewer_capable(project_id),
            enrolled=enrolled,
            not_enrolled=total - enrolled - removed,
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            exclusion_reasons=await load_exclusion_reasons(self.db, project_id),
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

    async def enroll(
        self,
        project_id: UUID,
        enrolled_by: UUID,
        article_ids: list[UUID] | None,
        phase: ScreeningPhase = TITLE_ABSTRACT,
    ) -> ScreeningEnrollResult:
        """Enroll the given articles (or every article of the project); repeats are skipped.

        Removed duplicates are never candidates, so ``already_enrolled`` never
        counts one. ``full_text`` sends the title/abstract include/maybe outcomes
        instead. Both take the project row lock (the verdict writer's), so a
        concurrent merge or config change cannot interleave with the count and
        the insert.
        """
        if phase == FULL_TEXT:
            return await self._enroll_full_text(project_id, enrolled_by)
        await self.projects.lock_for_update(project_id)
        if article_ids is not None:
            owned = await owned_articles(self.db, project_id=project_id, article_ids=article_ids)
            removed = await self.screening.removed_among(project_id=project_id, article_ids=owned)
            article_ids = [article_id for article_id in owned if article_id not in removed]
            candidates = len(article_ids)
        else:
            candidates = await self.screening.count_project_articles(
                project_id=project_id
            ) - await self.screening.count_removed(project_id=project_id)
        enrolled = await self.screening.enroll(
            project_id=project_id,
            enrolled_by=enrolled_by,
            article_ids=article_ids,
            phase=TITLE_ABSTRACT,
        )
        return ScreeningEnrollResult(enrolled=enrolled, already_enrolled=candidates - enrolled)

    async def _enroll_full_text(self, project_id: UUID, enrolled_by: UUID) -> ScreeningEnrollResult:
        project = await self.projects.lock_for_update(project_id)
        if project is None:
            raise ProjectNotFoundError
        policy = await load_policy(self.db, project_id)
        if not policy.has_full_text:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_NOT_CONFIGURED, "Full-text screening is not set up."
            )
        if not await load_exclusion_reasons(self.db, project_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_REASON_REQUIRED,
                "Add exclusion reasons to the protocol before sending records to full text.",
            )
        candidates = await full_text_candidates(self.db, project_id=project_id, policy=policy)
        if not candidates:
            return ScreeningEnrollResult(enrolled=0, already_enrolled=0)
        enrolled = await self.screening.enroll(
            project_id=project_id, enrolled_by=enrolled_by, article_ids=candidates, phase=FULL_TEXT
        )
        return ScreeningEnrollResult(enrolled=enrolled, already_enrolled=len(candidates) - enrolled)
