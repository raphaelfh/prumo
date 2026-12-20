"""Audit log page: attribution by profile name and connected-client name."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.audit_repository import AuditRepository
from app.schemas.audit import AuditEntryRead, AuditPageRead
from app.services.profile_names import profile_names


async def audit_page(
    db: AsyncSession, project_id: UUID, *, limit: int, offset: int
) -> AuditPageRead:
    rows, total = await AuditRepository(db).page(project_id, limit=limit, offset=offset)
    names = await profile_names(db, {r.actor_id for r in rows if r.actor_id})
    items = [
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
    return AuditPageRead(items=items, total=total, limit=limit, offset=offset)
