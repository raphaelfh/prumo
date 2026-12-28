"""What the Reporting page writes from: the facts behind the Methods paragraph, and the
search report. Both are member reads."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.reporting_methods import MethodsFactsRead
from app.schemas.search_report import SearchReportRead
from app.services import reporting_methods_service
from app.services.search.report import search_report
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/reporting/methods",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("60/minute")
async def get_methods_facts(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[MethodsFactsRead]:
    facts = await reporting_methods_service.methods_facts(db, project_id)
    return ApiResponse.success(facts, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/reporting/search",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("60/minute")
async def get_search_report(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[SearchReportRead]:
    report = await search_report(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(report, trace_id=getattr(request.state, "trace_id", None))
