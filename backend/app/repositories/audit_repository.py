"""Audit rows of one project over agent_actions and ai_usage_ledger.

The project is bound in the WHERE clause of both arms (and in the template
join); payload columns (``input``, ``before``, ``after``, ``request_id``) are
never selected.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import Integer, Row, Text, cast, func, literal, null, select, true, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_action import AgentAction
from app.models.ai_usage_ledger import AiUsageLedger
from app.models.extraction import ProjectExtractionTemplate
from app.models.personal_access_token import PersonalAccessToken


def _union(project_id: UUID) -> Any:
    agent = (
        select(
            AgentAction.id.label("id"),
            AgentAction.created_at.label("occurred_at"),
            literal("agent", Text).label("source"),
            AgentAction.user_id.label("actor_id"),
            PersonalAccessToken.name.label("via"),
            AgentAction.tool.label("action"),
            AgentAction.outcome.label("outcome"),
            AgentAction.error_code.label("error_code"),
            ProjectExtractionTemplate.name.label("target_label"),
            cast(null(), Text).label("provider"),
            cast(null(), Text).label("model"),
            cast(null(), Integer).label("prompt_tokens"),
            cast(null(), Integer).label("completion_tokens"),
        )
        .select_from(AgentAction)
        .outerjoin(PersonalAccessToken, PersonalAccessToken.id == AgentAction.token_id)
        .outerjoin(
            ProjectExtractionTemplate,
            (ProjectExtractionTemplate.id == AgentAction.template_id)
            & (ProjectExtractionTemplate.project_id == project_id),
        )
        .where(AgentAction.project_id == project_id)
    )
    ai = (
        select(
            AiUsageLedger.id.label("id"),
            AiUsageLedger.created_at.label("occurred_at"),
            literal("ai", Text).label("source"),
            AiUsageLedger.owner_id.label("actor_id"),
            PersonalAccessToken.name.label("via"),
            AiUsageLedger.pass_kind.label("action"),
            AiUsageLedger.outcome.label("outcome"),
            cast(null(), Text).label("error_code"),
            cast(null(), Text).label("target_label"),
            AiUsageLedger.provider.label("provider"),
            AiUsageLedger.model.label("model"),
            AiUsageLedger.prompt_tokens.label("prompt_tokens"),
            AiUsageLedger.completion_tokens.label("completion_tokens"),
        )
        .select_from(AiUsageLedger)
        .outerjoin(PersonalAccessToken, PersonalAccessToken.id == AiUsageLedger.agent_token_id)
        .where(AiUsageLedger.project_id == project_id)
    )
    return union_all(agent, ai).subquery("audit")


class AuditRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def page(
        self, project_id: UUID, *, limit: int, offset: int
    ) -> tuple[Sequence[Row[Any]], int]:
        """Newest-first page of the project's rows and the project's total row count.

        ONE statement, so rows and total share a snapshot: a row inserted between two
        reads cannot make them disagree. The total is a scalar subquery, left-joined to
        the page so it still comes back when the page is empty (offset past the end).
        """
        u = _union(project_id)
        page = (
            select(u).order_by(u.c.occurred_at.desc(), u.c.id.desc()).limit(limit).offset(offset)
        ).subquery("page")
        total = select(func.count()).select_from(u).scalar_subquery()
        stmt = (
            select(total.label("total"), page)
            .select_from(select(literal(1)).subquery("one").outerjoin(page, true()))
            .order_by(page.c.occurred_at.desc(), page.c.id.desc())
        )
        result = (await self.db.execute(stmt)).all()
        # The outer join keeps one all-NULL row when the page is empty.
        return [row for row in result if row.id is not None], int(result[0].total)
