"""Propose the full-text report each picked PDF belongs to.

Auth, gate order and envelope only; the match lives in
``app.services.article_file_match_service``. A non-member and a missing project both
get 404 (``public.is_project_member`` is false for both, so the route is no existence
oracle); a member without a reviewer-capable role (a viewer, who cannot attach) gets
403. Nothing is written and nothing about a report's screening state is returned.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import get_current_user_sub, is_project_member, is_project_reviewer
from app.core.deps import DbSession
from app.schemas.article_file_match import MatchFilesRequest, MatchFilesResult
from app.schemas.common import ApiResponse
from app.services.article_file_match_service import ArticleFileMatchService
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.post(
    "/{project_id}/articles/match-files",
    response_model=ApiResponse[MatchFilesResult],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No files, more than 200, a blank file name, or an unknown or oversized field"
        },
    },
)
@limiter.limit("30/minute")
async def match_article_files(
    project_id: UUID,
    body: MatchFilesRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[MatchFilesResult]:
    """One proposal per file: the full-text report with the same DOI or PMID, a tie, or none."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    result = await ArticleFileMatchService(db).match(project_id, body.files)
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))
