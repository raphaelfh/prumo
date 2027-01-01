"""Audit log (manager only, decision 10)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response

from app.api.deps.security import require_project_manager
from app.core.deps import DbSession
from app.schemas.audit import AuditPageRead
from app.schemas.common import ApiResponse
from app.services import audit_service
from app.services.audit_export import AUDIT_EXPORT_CAP, to_csv, to_json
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


@router.get(
    "/projects/{project_id}/audit/export",
    response_model=None,
    dependencies=[Depends(require_project_manager)],
    responses={
        200: {"description": "The audit log as an attachment (CSV or JSON)"},
        403: {"description": "Only project managers export the audit log"},
        422: {"description": "AUDIT_EXPORT_TOO_LARGE: the log is over the export row cap"},
    },
)
@limiter.limit("10/minute")
async def export_audit(
    request: Request,  # noqa: ARG001
    project_id: UUID,
    db: DbSession,
    file_format: Literal["csv", "json"] = Query("csv", alias="format"),
) -> Response | ApiResponse[AuditPageRead]:
    items = await audit_service.export_entries(db, project_id, cap=AUDIT_EXPORT_CAP)
    if file_format == "csv":
        # With a byte order mark, or Excel reads the accents as other letters.
        body, media = to_csv(items).encode("utf-8-sig"), "text/csv; charset=utf-8"
    else:
        # octet-stream: the blob client reads a 200 application/json as an error envelope.
        body, media = to_json(items).encode(), "application/octet-stream"
    return Response(
        content=body,
        media_type=media,
        headers={"Content-Disposition": f'attachment; filename="audit-log.{file_format}"'},
    )
