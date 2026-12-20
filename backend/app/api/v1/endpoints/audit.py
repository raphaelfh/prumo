"""Audit log (manager only, decision 10)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps.security import require_project_manager
from app.core.deps import DbSession
from app.schemas.audit import AuditPageRead
from app.schemas.common import ApiResponse
from app.services import audit_service
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/audit",
    dependencies=[Depends(require_project_manager)],
    responses={403: {"description": "Only project managers read the audit log"}},
)
@limiter.limit("60/minute")
async def get_audit(
    request: Request,
    project_id: UUID,
    db: DbSession,
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> ApiResponse[AuditPageRead]:
    page = await audit_service.audit_page(db, project_id, limit=limit, offset=offset)
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))
