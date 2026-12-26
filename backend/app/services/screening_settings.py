"""Screening settings and the caller's roles: shared by the config and review services.

``projects.settings.screening`` holds the AI-visibility switch.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

SCREENING_SETTINGS_KEY = "screening"


def ai_visible_of(settings: Mapping[str, Any] | None) -> bool:
    """THE reading of the AI-visibility switch (``settings.screening.ai_visible``)."""
    return ((settings or {}).get(SCREENING_SETTINGS_KEY) or {}).get("ai_visible") is True


def ai_visible_since_of(settings: Mapping[str, Any] | None) -> datetime | None:
    """When the switch was first turned on (it never turns off again), else ``None``."""
    raw = ((settings or {}).get(SCREENING_SETTINGS_KEY) or {}).get("ai_visible_since")
    return datetime.fromisoformat(raw) if isinstance(raw, str) else None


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
