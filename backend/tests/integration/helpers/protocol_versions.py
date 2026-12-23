"""Read helper for protocol versions shared by the integration tests."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def versions_of(db: AsyncSession, project_id: UUID) -> list[dict[str, Any]]:
    """Every version row of a project, oldest first."""
    rows = await db.execute(
        text("SELECT * FROM public.protocol_versions WHERE project_id = :p ORDER BY number"),
        {"p": str(project_id)},
    )
    return [dict(row) for row in rows.mappings()]
