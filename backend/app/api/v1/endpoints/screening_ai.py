"""AI pre-screening runs: start and cancel (managers), read (members).

``POST .../ai-prescreen`` writes the run through the one start path, COMMITS, and only
then kicks the worker, so the first step finds the run.
"""

from __future__ import annotations

import uuid
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse

from app.api.deps.scope import assert_ai_kickoff
from app.api.deps.security import is_project_manager, require_project_manager, require_project_scope
from app.api.responses import queue_unavailable_response
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import (
    ScreeningAiOfferRead,
    ScreeningAiStateRead,
    ScreeningAiVisibilityUpdate,
    ScreeningCalibrationRead,
)
from app.services.screening_ai_calibration import ScreeningCalibrationService
from app.services.screening_ai_reading import read_offer
from app.services.screening_ai_run_service import ScreeningAiRunService
from app.services.screening_config_service import ProjectNotFoundError, ScreeningConfigService
from app.utils.rate_limiter import limiter
from app.worker.queue_health import QueueUnavailableError
from app.worker.tasks import screening_ai_tasks

router = APIRouter()


def _trace_id(request: Request) -> str:
    return getattr(request.state, "trace_id", None) or str(uuid.uuid4())


@router.post(
    "/projects/{project_id}/screening/ai-prescreen",
    response_model=ApiResponse[ScreeningAiStateRead],
    responses={
        403: {"description": "Only project managers start an AI pre-screen"},
        404: {"description": "Project not found"},
        409: {
            "description": "No engine credential (MISSING_API_KEY), a pre-screen already running, "
            "no protocol criteria, nothing left to run, or more records than one run may cover "
            "(the count and the limit are in details)"
        },
        503: {"description": "The background queue is unavailable; nothing was started"},
    },
)
@limiter.limit("10/minute")
async def start_screening_ai_prescreen(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> JSONResponse | ApiResponse[ScreeningAiStateRead]:
    """Pin the engine, protocol criteria and selection into a run, commit, then queue its first step."""
    trace_id = _trace_id(request)
    engine = await assert_ai_kickoff(
        db, project_id=project_id, current_user_sub=user_sub, role="manager"
    )
    service = ScreeningAiRunService(db)
    try:
        started = await service.start(project_id, user_sub, engine)
    except QueueUnavailableError:
        return queue_unavailable_response(trace_id)
    except ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc
    await db.commit()
    await screening_ai_tasks.kick_screening_ai_run(started.run_id)
    return ApiResponse.success(await service.state(project_id), trace_id=trace_id)


@router.get(
    "/projects/{project_id}/screening/ai/offer",
    responses={
        403: {"description": "Only project managers see the offer"},
        409: {
            "description": "No key of the person or the project (the deployment's is not used), "
            "no criterion the AI may read (SCREENING_AI_NO_PROTOCOL), or a phase the AI does "
            "not read (SCREENING_AI_NOT_IN_PHASE)"
        },
    },
)
@limiter.limit("30/minute")
async def get_screening_ai_offer(
    request: Request,
    project_id: UUID,
    db: DbSession,
    phase: Annotated[ScreeningPhase, Query()],
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiOfferRead]:
    """What a consent of the caller would say now, and what the readings there are leave open."""
    engine = await assert_ai_kickoff(
        db, project_id=project_id, current_user_sub=user_sub, role="manager", allow_global=False
    )
    offer = await read_offer(
        db, project_id=project_id, phase=phase, person_id=user_sub, engine=engine
    )
    return ApiResponse.success(offer, trace_id=_trace_id(request))


@router.get(
    "/projects/{project_id}/screening/ai-run",
    responses={403: {"description": "Not a member of the project"}},
)
@limiter.limit("120/minute")
async def get_screening_ai_run(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningAiStateRead]:
    """The active run, else the latest, else none, with its progress."""
    state = await ScreeningAiRunService(db).state(project_id)
    return ApiResponse.success(state, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai-run/cancel",
    responses={
        403: {"description": "Only project managers cancel an AI pre-screen"},
        409: {"description": "There is no AI pre-screen running"},
    },
)
@limiter.limit("20/minute")
async def cancel_screening_ai_run(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiStateRead]:
    """Stop the active run: the step in flight finishes its one call, the next step stops."""
    del user_sub
    service = ScreeningAiRunService(db)
    await service.cancel(project_id)
    await db.commit()
    return ApiResponse.success(await service.state(project_id), trace_id=_trace_id(request))


@router.put(
    "/projects/{project_id}/screening/ai-visibility",
    responses={
        403: {"description": "Only project managers change AI visibility"},
        404: {"description": "Project not found"},
        409: {"description": "The AI suggestion was already shown, so it cannot be hidden again"},
    },
)
@limiter.limit("20/minute")
async def set_screening_ai_visibility(
    request: Request,
    project_id: UUID,
    body: ScreeningAiVisibilityUpdate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiStateRead]:
    """Show the AI suggestion to reviewers. One-way: it cannot be hidden again once on."""
    del user_sub
    try:
        await ScreeningConfigService(db).set_ai_visible(project_id, body.ai_visible)
    except ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc
    await db.commit()
    state = await ScreeningAiRunService(db).state(project_id)
    return ApiResponse.success(state, trace_id=_trace_id(request))


@router.get(
    "/projects/{project_id}/screening/calibration",
    responses={403: {"description": "Not a member of the project"}},
)
@limiter.limit("60/minute")
async def get_screening_calibration(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningCalibrationRead]:
    """How the AI pre-screen compares with the humans on the blind prefix; figures are managers only."""
    manager = await is_project_manager(db, project_id, user_sub)
    report = await ScreeningCalibrationService(db).read(project_id, is_manager=manager)
    return ApiResponse.success(report, trace_id=_trace_id(request))
