"""Audit log page: attribution by profile name and connected-client name."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import Row
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.repositories.audit_repository import AuditRepository
from app.schemas.audit import AuditEntryRead, AuditPageRead
from app.services.profile_names import profile_names


class AuditExportTooLargeError(AppError):
    """The project's audit log is over the export cap (never a silently short file)."""

    def __init__(self, cap: int) -> None:
        super().__init__(
            code="AUDIT_EXPORT_TOO_LARGE",
            message=(
                f"AUDIT_EXPORT_TOO_LARGE: the audit log has more than {cap:,} rows; "
                f"the export limit is {cap:,}."
            ),
            status_code=422,
        )


async def _entries(db: AsyncSession, rows: Sequence[Row[Any]]) -> list[AuditEntryRead]:
    names = await profile_names(db, {r.actor_id for r in rows if r.actor_id})
    return [
        AuditEntryRead(
            id=r.id,
            occurred_at=r.occurred_at,
            source=r.source,
            actor_name=names.get(r.actor_id) if r.actor_id else None,
            via=r.via,
            action=r.action,
            outcome=r.outcome,
            error_code=r.error_code,
            target_label=r.target_label,
            provider=r.provider,
            model=r.model,
            prompt_tokens=r.prompt_tokens,
            completion_tokens=r.completion_tokens,
        )
        for r in rows
    ]


async def audit_page(
    db: AsyncSession, project_id: UUID, *, limit: int, offset: int
) -> AuditPageRead:
    rows, total = await AuditRepository(db).page(project_id, limit=limit, offset=offset)
    items = await _entries(db, rows)
    return AuditPageRead(items=items, total=total, limit=limit, offset=offset)


async def export_entries(db: AsyncSession, project_id: UUID, *, cap: int) -> list[AuditEntryRead]:
    """Every audit entry of the project, newest first; refuses when over ``cap``."""
    # One read of ``cap + 1`` rows: a separate count could pass and rows land
    # before the read, silently truncating the file.
    rows, _ = await AuditRepository(db).page(project_id, limit=cap + 1, offset=0)
    if len(rows) > cap:
        raise AuditExportTooLargeError(cap)
    return await _entries(db, rows)
