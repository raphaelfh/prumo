"""External selection endpoints (spec 5.6): reports chosen outside prumo.

Reads are for members, writes for managers. A caller who is not a member (or a
project that does not exist) gets 404, a member who is not a manager gets 403.
"""

from __future__ import annotations

from typing import NamedTuple
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import get_current_user_sub, is_project_manager, is_project_member
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.external_selection import (
    ExternalPreviewRead,
    ExternalPreviewRequest,
    ExternalSelectionRead,
    ExternalSelectionRemove,
    ExternalSelectionRemoved,
    ExternalSelectionResult,
    ExternalSelectionWrite,
)
from app.services import external_selection_service as service
from app.services.article_read_service import ArticleNotFoundError
from app.utils.rate_limiter import limiter

router = APIRouter()


class _Caller(NamedTuple):
    user_id: UUID
    manager: bool


async def _member(
    project_id: UUID, db: DbSession, user_sub: UUID = Depends(get_current_user_sub)
) -> _Caller:
    """Any member; 404 for a non-member or an unknown project."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return _Caller(user_sub, await is_project_manager(db, project_id, user_sub))


async def _manager(caller: _Caller = Depends(_member)) -> UUID:
    """A manager; 404 for a non-member, 403 for a member who is not a manager."""
    if not caller.manager:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only project managers change the external selection",
        )
    return caller.user_id


@router.get(
    "/projects/{project_id}/external-selection",
    responses={404: {"description": "Not a member of this project, or no such project"}},
)
@limiter.limit("60/minute")
async def get_external_selection(
    request: Request,
    project_id: UUID,
    db: DbSession,
    caller: _Caller = Depends(_member),
) -> ApiResponse[ExternalSelectionRead]:
    """The project's active external selection; the overlap flag is for managers only."""
    data = await service.read(db, project_id, include_overlap=caller.manager)
    return ApiResponse.success(data, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/projects/{project_id}/external-selection/preview",
    responses={
        403: {"description": "Only project managers change the external selection"},
        404: {"description": "An article is not in this project, or not a member"},
    },
)
@limiter.limit("30/minute")
async def preview_external_selection(
    request: Request,
    project_id: UUID,
    body: ExternalPreviewRequest,
    db: DbSession,
    _user_sub: UUID = Depends(_manager),
) -> ApiResponse[ExternalPreviewRead]:
    """Which of these reports a selection would add, flag or refuse. Writes nothing."""
    try:
        data = await service.preview(db, project_id, body.article_ids)
    except ArticleNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Article not found"
        ) from exc
    return ApiResponse.success(data, trace_id=getattr(request.state, "trace_id", None))


@router.put(
    "/projects/{project_id}/external-selection",
    responses={
        403: {"description": "Only project managers change the external selection"},
        404: {"description": "An article is not in this project, or not a member"},
    },
)
@limiter.limit("20/minute")
async def put_external_selection(
    request: Request,
    project_id: UUID,
    body: ExternalSelectionWrite,
    db: DbSession,
    user_sub: UUID = Depends(_manager),
) -> ApiResponse[ExternalSelectionResult]:
    """Select these reports as chosen outside prumo. An active selection is left alone."""
    try:
        data = await service.select_articles(db, project_id, user_sub, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Article not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(data, trace_id=getattr(request.state, "trace_id", None))


@router.delete(
    "/projects/{project_id}/external-selection",
    responses={
        403: {"description": "Only project managers change the external selection"},
        404: {"description": "An article has no active selection here, or not a member"},
    },
)
@limiter.limit("20/minute")
async def delete_external_selection(
    request: Request,
    project_id: UUID,
    body: ExternalSelectionRemove,
    db: DbSession,
    user_sub: UUID = Depends(_manager),
) -> ApiResponse[ExternalSelectionRemoved]:
    """Remove these selections (soft), all or none. This is how an overlap is resolved."""
    try:
        removed = await service.remove(db, project_id, body.article_ids, user_sub)
    except service.ExternalSelectionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="External selection not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(
        ExternalSelectionRemoved(removed=removed),
        trace_id=getattr(request.state, "trace_id", None),
    )
