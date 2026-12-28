"""The AI in screening: what a manager may let it read, and how far it is.

A run is committed before the worker is kicked, so that its first step finds it.
"""

from __future__ import annotations

import uuid
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.api.deps.scope import assert_ai_kickoff
from app.api.deps.security import is_project_manager, require_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import (
    ScreeningAiOfferRead,
    ScreeningAiProgressRead,
    ScreeningAiReadingWrite,
    ScreeningAiStateRead,
    ScreeningAiVisibilityUpdate,
    ScreeningCalibrationRead,
)
from app.services.screening_ai_calibration import ScreeningCalibrationService
from app.services.screening_ai_reading import ask_reading, earlier_run, read_offer, read_progress
from app.services.screening_config_service import ProjectNotFoundError, ScreeningConfigService
from app.utils.rate_limiter import limiter
from app.worker.tasks import screening_ai_tasks

router = APIRouter()


def _trace_id(request: Request) -> str:
    return getattr(request.state, "trace_id", None) or str(uuid.uuid4())


@router.get(
    "/projects/{project_id}/screening/ai",
    responses={
        403: {"description": "Not a member of the project"},
        409: {"description": "The AI does not read this phase (SCREENING_AI_NOT_IN_PHASE)"},
    },
)
@limiter.limit("120/minute")
async def get_screening_ai_progress(
    request: Request,
    project_id: UUID,
    db: DbSession,
    phase: Annotated[ScreeningPhase, Query()],
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningAiProgressRead]:
    """How far the AI is with the phase; never what it found."""
    manager = await is_project_manager(db, project_id, user_sub)
    progress = await read_progress(db, project_id=project_id, phase=phase, is_manager=manager)
    return ApiResponse.success(progress, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/reading",
    responses={
        403: {"description": "Only project managers let the AI read"},
        409: {
            "description": "The AI is not on in this phase (SCREENING_AI_NOT_IN_PHASE), it needs "
            "a new consent, or the one sent is not the offer of now, which is then in details "
            "(SCREENING_AI_OFFER_CHANGED), or there is nothing to read or to continue "
            "(SCREENING_AI_NOTHING_TO_RUN). With a consent also the refusals of the offer"
        },
    },
)
@limiter.limit("10/minute")
async def start_screening_ai_reading(
    request: Request,
    project_id: UUID,
    body: ScreeningAiReadingWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiProgressRead]:
    """Read what is not read yet, or go on with a reading that stopped by itself."""
    engine = None
    if body.consent is not None:
        engine = await assert_ai_kickoff(
            db, project_id=project_id, current_user_sub=user_sub, role="manager", allow_global=False
        )
    run_id = await ask_reading(
        db, project_id=project_id, person_id=user_sub, body=body, engine=engine
    )
    await db.commit()
    if run_id is not None:
        await screening_ai_tasks.kick_ai_reading(run_id)
    progress = await read_progress(db, project_id=project_id, phase=body.phase, is_manager=True)
    return ApiResponse.success(progress, trace_id=_trace_id(request))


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
    """For a page from before the AI match: whether a run exists. Never active, never counts."""
    state = await earlier_run(db, project_id)
    return ApiResponse.success(state, trace_id=_trace_id(request))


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
    state = await earlier_run(db, project_id, ai_visible=body.ai_visible)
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
