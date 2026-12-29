"""The AI in screening: what a manager may let it read, how far it is, and what it found.

A run is committed before the worker is kicked, so that its first step finds it.
"""

from __future__ import annotations

import uuid
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps.scope import assert_ai_kickoff, load_assignment_for_member
from app.api.deps.security import (
    ensure_project_reviewer,
    get_current_user_sub,
    is_project_manager,
    require_project_manager,
    require_project_scope,
)
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import (
    ScreeningAiDifferenceRead,
    ScreeningAiDifferencesAsk,
    ScreeningAiFindingsAsk,
    ScreeningAiFindingsRead,
    ScreeningAiLineWrite,
    ScreeningAiOfferRead,
    ScreeningAiOrderAsk,
    ScreeningAiOrderRead,
    ScreeningAiProgressRead,
    ScreeningAiReadingWrite,
    ScreeningAiResultRead,
    ScreeningAiResultsAsk,
    ScreeningAiStateRead,
    ScreeningCalibrationRead,
)
from app.services.screening_ai_order import read_order
from app.services.screening_ai_reading import ask_reading, earlier_run, read_offer, read_progress
from app.services.screening_ai_show import read_differences, read_findings, read_results
from app.services.screening_policy_service import ScreeningPolicyService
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


@router.put(
    "/projects/{project_id}/screening/ai/line",
    responses={
        403: {"description": "Only project managers set the line"},
        409: {
            "description": "Who decides changed (SCREENING_POLICY_CHANGED), there can be no line "
            "(SCREENING_AI_NOT_IN_PHASE), or the AI has not read with today's criteria "
            "(SCREENING_AI_OFFER_CHANGED)"
        },
    },
)
@limiter.limit("30/minute")
async def put_screening_ai_line(
    request: Request,
    project_id: UUID,
    body: ScreeningAiLineWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningAiProgressRead]:
    """Move the line by hand, or go back to the suggested one."""
    await ScreeningPolicyService(db).set_line(project_id, user_sub, body)
    await db.commit()
    progress = await read_progress(db, project_id=project_id, phase=body.phase, is_manager=True)
    return ApiResponse.success(progress, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/results",
    responses={
        403: {"description": "Not a member of the project"},
        409: {"description": "The AI does not read this phase (SCREENING_AI_NOT_IN_PHASE)"},
    },
)
@limiter.limit("300/minute")
async def post_screening_ai_results(
    request: Request,
    project_id: UUID,
    body: ScreeningAiResultsAsk,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[list[ScreeningAiResultRead]]:
    """The AI match beside records the caller answered. What it shows is stored as seen."""
    results = await read_results(
        db,
        project_id=project_id,
        phase=body.phase,
        person_id=user_sub,
        assignment_ids=body.assignment_ids,
    )
    await db.commit()  # the mark comes before the reply
    return ApiResponse.success(results, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/differences",
    responses={
        403: {"description": "Not a member of the project"},
        409: {"description": "The AI does not read this phase (SCREENING_AI_NOT_IN_PHASE)"},
    },
)
@limiter.limit("30/minute")
async def post_screening_ai_differences(
    request: Request,
    project_id: UUID,
    body: ScreeningAiDifferencesAsk,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[list[ScreeningAiDifferenceRead]]:
    """Excluded records the AI found nothing against, for a caller who may settle them. What it
    lists is stored as seen."""
    differences = await read_differences(
        db, project_id=project_id, phase=body.phase, person_id=user_sub
    )
    await db.commit()  # the mark comes before the reply
    return ApiResponse.success(differences, trace_id=_trace_id(request))


@router.post(
    "/projects/{project_id}/screening/ai/order",
    responses={
        403: {"description": "Reviewer role required in the project"},
        409: {"description": "The team did not choose AI first (SCREENING_AI_NOT_IN_PHASE)"},
    },
)
@limiter.limit("30/minute")
async def post_screening_ai_order(
    request: Request,
    project_id: UUID,
    body: ScreeningAiOrderAsk,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningAiOrderRead]:
    """The caller's records by AI match, under AI first. What it places is stored as placed."""
    await ensure_project_reviewer(db, project_id, user_sub)
    order = await read_order(db, project_id=project_id, phase=body.phase, person_id=user_sub)
    await db.commit()  # the mark comes before the reply
    return ApiResponse.success(order, trace_id=_trace_id(request))


@router.post(
    "/screening/assignments/{assignment_id}/ai-findings",
    responses={
        403: {"description": "Not a member of the assignment's project"},
        404: {"description": "Assignment not found"},
        409: {
            "description": "The AI does not read this phase, or show_now while the AI is off or "
            "two people decide (SCREENING_AI_NOT_IN_PHASE)"
        },
    },
)
@limiter.limit("60/minute")
async def post_screening_ai_findings(
    request: Request,
    assignment_id: UUID,
    body: ScreeningAiFindingsAsk,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningAiFindingsRead]:
    """What the AI found in one record. What it shows is stored as seen."""
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    findings = await read_findings(db, ref, person_id=user_sub, show_now=body.show_now)
    await db.commit()  # the mark comes before the reply
    return ApiResponse.success(findings, trace_id=_trace_id(request))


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


@router.get(
    "/projects/{project_id}/screening/calibration",
    responses={403: {"description": "Not a member of the project"}},
)
@limiter.limit("60/minute")
async def get_screening_calibration(
    request: Request,
    _user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningCalibrationRead]:
    """For a page from before the AI match: always empty. Methods compares the AI's findings."""
    report = ScreeningCalibrationRead(prefix_size=None, keys=[])
    return ApiResponse.success(report, trace_id=_trace_id(request))
