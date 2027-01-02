"""Duplicate review (managers only): the check, the groups that wait with their answers, and
the removed records."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.api.deps.security import require_project_manager
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.duplicates import (
    CHOSEN_MAX,
    CHOSEN_MIN,
    DuplicateAnswerCreate,
    DuplicateAnswerRefusalResponse,
    DuplicateAnswerResult,
    DuplicateCheckRead,
    DuplicateGroupsRead,
    DuplicateRemovedIdsRead,
    DuplicateRemovedRead,
    DuplicateRestoreCreate,
    DuplicateRestoreResult,
    DuplicateStatusRead,
    DuplicateUndoCreate,
    DuplicateUndoResult,
)
from app.services.article_read_service import ArticleNotFoundError
from app.services.duplicate_answer_service import DuplicateAnswerService
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_read_service import DuplicateReadService
from app.services.project_ai_context import ProjectNotFoundError
from app.utils.rate_limiter import limiter
from app.worker.tasks.duplicate_tasks import kick_duplicate_check

router = APIRouter()


@contextmanager
def _missing_is_404() -> Iterator[None]:
    try:
        yield
    except ArticleNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Article not found"
        ) from exc
    except ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc


@router.post(
    "/projects/{project_id}/duplicates/check",
    status_code=status.HTTP_202_ACCEPTED,
    responses={403: {"description": "Only project managers check for duplicates"}},
    dependencies=[Depends(require_project_manager)],
)
@limiter.limit("10/minute")
async def post_duplicate_check(
    request: Request,
    project_id: UUID,
    db: DbSession,
) -> ApiResponse[DuplicateCheckRead]:
    """Ask for a duplicate check of the whole project; joins one that is already on its way."""
    service = DuplicateCheckService(db)
    must_kick = await service.request(project_id)
    await db.commit()
    if must_kick:
        await kick_duplicate_check(project_id)
    read = await service.read(project_id)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/duplicates/check",
    responses={403: {"description": "Only project managers review duplicates"}},
    dependencies=[Depends(require_project_manager)],
)
@limiter.limit("120/minute")
async def get_duplicate_status(
    request: Request,
    project_id: UUID,
    db: DbSession,
) -> ApiResponse[DuplicateStatusRead]:
    """The latest check, and how many groups wait and records are removed."""
    read = await DuplicateReadService(db).status(project_id)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/duplicates/groups",
    responses={
        403: {"description": "Only project managers review duplicates"},
        404: {"description": "A record of `chosen` is not in this project"},
        409: {"description": "ARTICLE_REMOVED_DUPLICATE: a record of `chosen` is removed already"},
    },
)
@limiter.limit("60/minute")
async def get_duplicate_groups(
    request: Request,
    project_id: UUID,
    db: DbSession,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    article: Annotated[
        UUID | None,
        Query(description="Start at the group that holds this record, or at the first one."),
    ] = None,
    chosen: Annotated[
        list[UUID] | None,
        Query(
            min_length=CHOSEN_MIN,
            max_length=CHOSEN_MAX,
            description="Records to compare as one group instead, whether or not a check paired them.",
        ),
    ] = None,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[DuplicateGroupsRead]:
    """A page of the groups that wait, the most certain first. It may end before ``limit``."""
    service = DuplicateReadService(db)
    if chosen is None:
        read = await service.groups_page(project_id, offset=offset, limit=limit, article_id=article)
    else:
        with _missing_is_404():
            read = await service.chosen(project_id, user_sub, chosen)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/duplicates/removed",
    responses={403: {"description": "Only project managers review duplicates"}},
    dependencies=[Depends(require_project_manager)],
)
@limiter.limit("60/minute")
async def get_removed_duplicates(
    request: Request,
    project_id: UUID,
    db: DbSession,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> ApiResponse[DuplicateRemovedRead]:
    """A page of the removed records, newest first."""
    read = await DuplicateReadService(db).removed_page(project_id, offset=offset, limit=limit)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/duplicates/removed/ids",
    responses={403: {"description": "Only project managers review duplicates"}},
    dependencies=[Depends(require_project_manager)],
)
@limiter.limit("60/minute")
async def get_removed_duplicate_ids(
    request: Request,
    project_id: UUID,
    db: DbSession,
) -> ApiResponse[DuplicateRemovedIdsRead]:
    """The ids of every removed record."""
    read = await DuplicateReadService(db).removed_ids(project_id)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/projects/{project_id}/duplicates/answers",
    responses={
        403: {"description": "Only project managers settle duplicates"},
        404: {"description": "A record is not in this project"},
        409: {
            "model": DuplicateAnswerRefusalResponse,
            "description": "DUPLICATE_GROUP_CHANGED: the group is not the one that was shown. "
            "DUPLICATE_CONFIRM_NEEDED: `details` names the records that hold data. "
            "ARTICLE_REMOVED_DUPLICATE: a record of `chosen` is removed already",
        },
    },
)
@limiter.limit("120/minute")
async def post_duplicate_answer(
    request: Request,
    project_id: UUID,
    body: DuplicateAnswerCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[DuplicateAnswerResult]:
    """Settle copies of one group against its kept record; a refusal writes nothing."""
    with _missing_is_404():
        result = await DuplicateAnswerService(db).answer(project_id, user_sub, body)
    await db.commit()
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/projects/{project_id}/duplicates/undo",
    responses={
        403: {"description": "Only project managers settle duplicates"},
        404: {"description": "A ruling is not the caller's in this project"},
        409: {"description": "DUPLICATE_UNDO_CLOSED: the records changed since"},
    },
)
@limiter.limit("60/minute")
async def post_duplicate_undo(
    request: Request,
    project_id: UUID,
    body: DuplicateUndoCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[DuplicateUndoResult]:
    """Take back the caller's own answer or Restore, all of it or nothing."""
    with _missing_is_404():
        result = await DuplicateAnswerService(db).undo(project_id, user_sub, body.verdict_ids)
    await db.commit()
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/projects/{project_id}/duplicates/restore",
    responses={
        403: {"description": "Only project managers settle duplicates"},
        404: {"description": "The record is not in this project"},
        409: {"description": "DUPLICATE_NOT_REMOVED: the record is not removed now"},
    },
)
@limiter.limit("60/minute")
async def post_duplicate_restore(
    request: Request,
    project_id: UUID,
    body: DuplicateRestoreCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[DuplicateRestoreResult]:
    """Bring back a record removed as a duplicate, by a rule or by a person."""
    with _missing_is_404():
        result = await DuplicateAnswerService(db).restore(project_id, user_sub, body.article_id)
    await db.commit()
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))
