"""The caller's roles in screening."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class ScreeningRoles:
    can_manage: bool
    can_review: bool
    can_arbitrate: bool


async def screening_roles(db: AsyncSession, project_id: UUID, user_id: UUID) -> ScreeningRoles:
    """The caller's roles, from the same SQL functions the RLS policies call."""
    row = (
        await db.execute(
            text(
                "SELECT public.is_project_manager(:pid, :uid) AS manage, "
                "public.is_project_reviewer(:pid, :uid) AS review, "
                "public.is_project_arbitrator(:pid, :uid) AS arbitrate"
            ),
            {"pid": str(project_id), "uid": str(user_id)},
        )
    ).one()
    return ScreeningRoles(
        can_manage=bool(row.manage), can_review=bool(row.review), can_arbitrate=bool(row.arbitrate)
    )
