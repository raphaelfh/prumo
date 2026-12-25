"""List, log, correct and withdraw the searches of a project.

Auth, gate order and envelope only; the work lives in ``app.services.search``. A
non-member and a missing project both get 404. Every member reads the list; a viewer
gets 403 on a write. A correction or withdrawal then answers 404 for a search that is
not the project's and 403 for who is neither its creator nor a manager.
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
from app.schemas.search_run import (
    SearchCorrection,
    SearchListRead,
    SearchLog,
    SearchRunRead,
)
from app.services.search.corrections import correct_search, withdraw_search
from app.services.search.listing import list_searches
from app.services.search.log import log_search
from app.utils.rate_limiter import limiter

router = APIRouter()


async def _ensure_member(db: DbSession, project_id: UUID, user_sub: UUID) -> None:
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")


async def _ensure_reviewer(db: DbSession, project_id: UUID, user_sub: UUID) -> None:
    await _ensure_member(db, project_id, user_sub)
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")


@router.get(
    "/{project_id}/searches",
    response_model=ApiResponse[SearchListRead],
    responses={
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
    },
)
@limiter.limit("120/minute")
async def list_search_runs(
    project_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SearchListRead]:
    """Every search of the project, newest first, with what each one brought in."""
    await _ensure_member(db, project_id, user_sub)
    searches = await list_searches(
        db,
        project_id=project_id,
        user_id=user_sub,
        can_review=await is_project_reviewer(db, project_id, user_sub),
        is_manager=await is_project_manager(db, project_id, user_sub),
    )
    return ApiResponse.success(searches, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/searches",
    status_code=status.HTTP_201_CREATED,
    response_model=ApiResponse[SearchRunRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "An unknown or invalid field, or a search with neither zero results nor the reason its records are not imported, or with both"
        },
    },
)
@limiter.limit("60/minute")
async def log_search_run(
    project_id: UUID,
    body: SearchLog,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SearchRunRead]:
    """Log a search that brings no records: zero results, or records that stay out."""
    await _ensure_reviewer(db, project_id, user_sub)
    search = await log_search(db, project_id=project_id, user_id=user_sub, body=body)
    return ApiResponse.success(search, trace_id=getattr(request.state, "trace_id", None))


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
            "description": "No field, an unknown or invalid field, a source without what it needs, a change from or to pubmed once the search holds records, a count that leaves a search with neither records, zero results nor a reason, or 0 beside a reason, a full history, or a search that is withdrawn or was run in prumo"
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
