"""Quality summary read (spec 5.10)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.quality_summary import QualitySummaryRead
from app.services import quality_summary_service
from app.services.project_template_active_service import ProjectTemplateNotFoundError
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/quality/summary",
    responses={
        403: {"description": "Not a member of this project"},
        404: {"description": "The template is not a quality template of this project"},
    },
)
@limiter.limit("30/minute")
async def get_quality_summary(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_id: UUID = Depends(require_project_scope),
    scope: Literal["included", "all", "external"] = "included",
    template_id: UUID | None = None,
) -> ApiResponse[QualitySummaryRead]:
    try:
        data = await quality_summary_service.quality_summary(
            db, project_id=project_id, user_id=user_id, scope=scope, template_id=template_id
        )
    except ProjectTemplateNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Quality tool not found"
        ) from None
    return ApiResponse.success(data, trace_id=getattr(request.state, "trace_id", None))
