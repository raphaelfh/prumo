"""Import parsed RIS records into a project's article list, and say whether a file is known.

Auth, gate order and envelope only; the writes live in
``app.services.article_ris_import_service``. A non-member and a missing project
both get 404 (``public.is_project_member`` is false for both, so the route is
no existence oracle); a member without a reviewer-capable role (a viewer) gets
403. The browser used to insert these rows one by one through PostgREST, which
let any member write and reported nothing per row.
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.api.deps.security import get_current_user_sub, is_project_member, is_project_reviewer
from app.core.deps import DbSession
from app.schemas.article_import import MAX_RIS_BODY_BYTES, RisImportRequest, RisImportResult
from app.schemas.common import ApiResponse
from app.schemas.search_run import RisFileSeen
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.search.runs import seen_file
from app.utils.rate_limiter import limiter
from app.utils.request_body import capped_route
from app.worker.tasks.duplicate_tasks import request_check_after_import

router = APIRouter(route_class=capped_route(MAX_RIS_BODY_BYTES))


@router.post(
    "/{project_id}/articles/import/ris",
    response_model=ApiResponse[RisImportResult],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project, or no such RIS run of the caller or search in it"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 16,000,000 bytes"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "Empty batch, more than 500 records, a batch past the end of the file, an unknown or invalid field, or a search that is withdrawn, was run in prumo or is of another source"
        },
    },
)
@limiter.limit("60/minute")
async def import_ris_articles(
    project_id: UUID,
    body: RisImportRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[RisImportResult]:
    """Import one batch of a file: create the new records, skip those already in the project,
    list the rows that failed. A batch is safe to send again."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    result = await ArticleRisImportService(db).import_batch(project_id, user_sub, body)
    if result.created > 0:
        await request_check_after_import(db, project_id)
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/{project_id}/articles/import/ris/seen",
    response_model=ApiResponse[RisFileSeen],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "The hash is not 64 lower-case hexadecimal digits"
        },
    },
)
@limiter.limit("60/minute")
async def ris_file_seen(
    project_id: UUID,
    sha256: Annotated[
        str, Query(pattern=r"^[0-9a-f]{64}$", description="Hash of the file's bytes.")
    ],
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[RisFileSeen]:
    """When the project last imported this file to the end, and the search it would join."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    seen = await seen_file(db, project_id=project_id, sha256=sha256)
    return ApiResponse.success(seen, trace_id=getattr(request.state, "trace_id", None))
