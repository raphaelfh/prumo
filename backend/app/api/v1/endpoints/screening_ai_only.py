"""The random check of the AI match: how far it is, its start and end, what it found, and the
decisions the AI makes alone once a manager accepted a result.

Until a check is finished no reply here tells anything the AI found.
"""

from __future__ import annotations

import uuid
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.api.deps.security import (
    ensure_project_reviewer,
    get_current_user_sub,
    require_project_manager,
    require_project_scope,
)
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening_ai_only import (
    ScreeningAiAccept,
    ScreeningAiCheckRead,
    ScreeningAiCheckWrite,
    ScreeningAiDecisionsRead,
    ScreeningAiDecisionsWrite,
    ScreeningAiMissedAsk,
    ScreeningAiMissedRead,
)
from app.services.screening_ai_decisions import decisions_state, take_back
from app.services.screening_ai_only import (
    accept,
    check_state,
    finish,
    give_up,
    missed_records,
    start_check,
)
from app.utils.rate_limiter import limiter
from app.worker.tasks import screening_ai_tasks

router = APIRouter()


def _trace_id(request: Request) -> str:
    return getattr(request.state, "trace_id", None) or str(uuid.uuid4())


@router.get(
    "/projects/{project_id}/screening/ai/check",
    responses={403: {"description": "Not a member of the project"}},
)
@limiter.limit("300/minute")  # read after each answer
async def get_screening_ai_check(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningAiCheckRead]:
    """The open random check of the project, else the newest."""
    read = await check_state(db, project_id=project_id, person_id=user_sub)
    return ApiResponse.success(read, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/check",
    responses={
        403: {"description": "Only project managers start and end a random check"},
        404: {"description": "No such random check in the project"},
        409: {
            "description": "A check is already open (SCREENING_AI_CHECK_OPEN), or it cannot start "
            "or finish now (SCREENING_AI_CHECK_NOT_READY; details.why says why)"
        },
    },
)
@limiter.limit("10/minute")
async def post_screening_ai_check(
    request: Request,
    project_id: UUID,
    body: ScreeningAiCheckWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiCheckRead]:
    """Start a random check, finish it with its result, or give it up."""
    if body.check_id is None:
        await start_check(db, project_id=project_id, person_id=user_sub)
    else:
        end = finish if body.action == "finish" else give_up
        await end(db, project_id=project_id, person_id=user_sub, check_id=body.check_id)
    await db.commit()
    read = await check_state(db, project_id=project_id, person_id=user_sub)
    return ApiResponse.success(read, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/check/missed",
    responses={
        403: {"description": "Reviewer role required in the project"},
        404: {"description": "No such random check in the project"},
        409: {
            "description": "A check is open (SCREENING_AI_CHECK_OPEN), the check has no result "
            "(SCREENING_AI_CHECK_NOT_READY), or the AI is off (SCREENING_AI_NOT_IN_PHASE)"
        },
    },
)
@limiter.limit("30/minute")
async def post_screening_ai_check_missed(
    request: Request,
    project_id: UUID,
    body: ScreeningAiMissedAsk,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[list[ScreeningAiMissedRead]]:
    """The records people kept and the AI would have dropped. What it shows is stored as seen."""
    await ensure_project_reviewer(db, project_id, user_sub)
    missed = await missed_records(
        db, project_id=project_id, person_id=user_sub, check_id=body.check_id
    )
    await db.commit()  # the mark comes before the reply
    return ApiResponse.success(missed, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/check/accept",
    responses={
        403: {"description": "Only project managers let the AI decide"},
        404: {"description": "No such random check in the project"},
        409: {
            "description": "The result cannot be accepted now (SCREENING_AI_CHECK_NOT_READY; "
            "details.why says why), or the figures changed since they were read "
            "(SCREENING_AI_CHECK_CHANGED)"
        },
    },
)
@limiter.limit("10/minute")
async def post_screening_ai_check_accept(
    request: Request,
    project_id: UUID,
    body: ScreeningAiAccept,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiCheckRead]:
    """Accept the result of a random check: the AI then decides the drawn records that nobody
    touched, and one person answers the others."""
    await accept(
        db,
        project_id=project_id,
        person_id=user_sub,
        check_id=body.check_id,
        expected=body.expected,
    )
    await db.commit()
    await screening_ai_tasks.kick_ai_decisions(project_id)
    read = await check_state(db, project_id=project_id, person_id=user_sub)
    return ApiResponse.success(read, trace_id=_trace_id(request))


@router.get(
    "/projects/{project_id}/screening/ai/decisions",
    responses={403: {"description": "For project managers"}},
)
@limiter.limit("120/minute")
async def get_screening_ai_decisions(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiDecisionsRead]:
    """How far the AI is with deciding alone, and what taking it back would do."""
    return ApiResponse.success(await decisions_state(db, project_id), trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/decisions",
    responses={
        403: {"description": "For project managers"},
        409: {
            "description": "What a take-back would do changed since it was read "
            "(SCREENING_AI_CHECK_CHANGED)"
        },
    },
)
@limiter.limit("10/minute")
async def post_screening_ai_decisions(
    request: Request,
    project_id: UUID,
    body: ScreeningAiDecisionsWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiDecisionsRead]:
    """Go on after a stop, or take back every decision the AI made alone."""
    if body.expected is None:
        await screening_ai_tasks.kick_ai_decisions(project_id)
    else:
        await take_back(db, project_id=project_id, person_id=user_sub, expected=body.expected)
        await db.commit()
    return ApiResponse.success(await decisions_state(db, project_id), trace_id=_trace_id(request))
