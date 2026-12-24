"""Import parsed RIS records into a project's article list.

Auth, gate order and envelope only; the writes live in
``app.services.article_ris_import_service``. A non-member and a missing project
both get 404 (``public.is_project_member`` is false for both, so the route is
no existence oracle); a member without a reviewer-capable role (a viewer) gets
403. The browser used to insert these rows one by one through PostgREST, which
let any member write and reported nothing per row.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import get_current_user_sub, is_project_member, is_project_reviewer
from app.core.deps import DbSession
from app.schemas.article_import import RisImportRequest, RisImportResult
from app.schemas.common import ApiResponse
from app.services.article_ris_import_service import ArticleRisImportService
from app.utils.rate_limiter import limiter
from app.worker.tasks.duplicate_tasks import request_check_after_import

router = APIRouter()


@router.post(
    "/{project_id}/articles/import/ris",
    response_model=ApiResponse[RisImportResult],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": (
                "Empty batch, more than 5000 records, or an unknown or invalid field; also "
                "when no row could be imported (every row failed and none was created or "
                "skipped): the rows and their reasons are in `error.details.failed`"
            )
        },
    },
)
@limiter.limit("10/minute")
async def import_ris_articles(
    project_id: UUID,
    body: RisImportRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[RisImportResult]:
    """Create the new records; skip those already in the project; list the rows that failed."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    result = await ArticleRisImportService(db).import_records(project_id, body.records)
    if result.created > 0:
        await request_check_after_import(db, project_id)
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))
