"""Correct and withdraw a logged search of a project.

Auth, gate order and envelope only; the writes live in
``app.services.search.corrections``. A non-member and a missing project both get 404,
a viewer 403; the service then answers 404 for a search that is not the project's and
403 for who is neither its creator nor a manager.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import (
    get_current_user_sub,
    is_project_manager,
    is_project_member,
    is_project_reviewer,
)
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.search_run import SearchCorrection, SearchRunRead
from app.services.search.corrections import correct_search, withdraw_search
from app.utils.rate_limiter import limiter

router = APIRouter()


async def _ensure_reviewer(db: DbSession, project_id: UUID, user_sub: UUID) -> None:
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")


@router.patch(
    "/{project_id}/searches/{search_run_id}",
    response_model=ApiResponse[SearchRunRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A viewer, or a member who neither made the search nor manages the project"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project or search in it"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No field, an unknown or invalid field, a source without what it needs, a change from or to pubmed once the search holds records, a full history, or a search that is withdrawn or was run in prumo"
        },
    },
)
@limiter.limit("60/minute")
async def correct_search_run(
    project_id: UUID,
    search_run_id: UUID,
    body: SearchCorrection,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SearchRunRead]:
    """Change the fields sent; each old value is kept in the search's history."""
    await _ensure_reviewer(db, project_id, user_sub)
    search = await correct_search(
        db,
        project_id=project_id,
        search_run_id=search_run_id,
        user_id=user_sub,
        is_manager=await is_project_manager(db, project_id, user_sub),
        body=body,
    )
    return ApiResponse.success(search, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/searches/{search_run_id}/withdraw",
    response_model=ApiResponse[SearchRunRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A viewer, or a member who neither made the search nor manages the project"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project or search in it"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "An id that is not a UUID"},
    },
)
@limiter.limit("60/minute")
async def withdraw_search_run(
    project_id: UUID,
    search_run_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SearchRunRead]:
    """Take the search out of the figures; its articles stay. Sent again, nothing changes."""
    await _ensure_reviewer(db, project_id, user_sub)
    search = await withdraw_search(
        db,
        project_id=project_id,
        search_run_id=search_run_id,
        user_id=user_sub,
        is_manager=await is_project_manager(db, project_id, user_sub),
    )
    return ApiResponse.success(search, trace_id=getattr(request.state, "trace_id", None))
