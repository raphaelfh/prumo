"""The project Overview: one caller-scoped projection for the Overview tab (roadmap spec 5.7)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.project_overview import ProjectOverviewRead
from app.services.project_overview_service import build_overview
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/overview",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("60/minute")
async def read_project_overview(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ProjectOverviewRead]:
    """Stage cards and the caller's next action, from caller-visible data only."""
    overview = await build_overview(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(overview, trace_id=getattr(request.state, "trace_id", None))
