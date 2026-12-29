"""Title/abstract screening: project config, the blind records, decisions, arbitration."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status

from app.api.deps.scope import assert_ai_kickoff, load_assignment_for_member
from app.api.deps.security import (
    ensure_project_reviewer,
    get_current_user_sub,
    require_project_manager,
    require_project_scope,
)
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import (
    ScreeningArbitrationCreate,
    ScreeningAssignmentRead,
    ScreeningConfigRead,
    ScreeningDecisionCreate,
    ScreeningOrderRead,
    ScreeningOrderWrite,
    ScreeningPhase,
    ScreeningPolicyChange,
    ScreeningPolicyPreview,
    ScreeningPolicyRead,
    ScreeningPolicyWrite,
    ScreeningRecordsRead,
    ScreeningUndo,
    ScreeningUndoResult,
)
from app.services.project_ai_context import ProjectNotFoundError
from app.services.screening_ai_reading import queue_reading
from app.services.screening_config_service import ScreeningConfigService
from app.services.screening_order_service import ScreeningOrderService
from app.services.screening_policy_service import ScreeningPolicyService
from app.services.screening_review_service import (
    AssignmentNotFoundError,
    DecisionNotFoundError,
    ScreeningReviewService,
)
from app.utils.rate_limiter import limiter
from app.worker.tasks import screening_ai_tasks
from app.worker.tasks.screening_order_tasks import sort_if_due

router = APIRouter()

_ASSIGNMENT_NOT_FOUND = "Screening assignment not found"


@router.get(
    "/projects/{project_id}/screening/config",
    responses={404: {"description": "Project not found"}},
)
@limiter.limit("60/minute")
async def get_screening_config(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ScreeningConfigRead]:
    try:
        config = await ScreeningConfigService(db).read(project_id, user_sub)
    except ProjectNotFoundError as exc:  # deleted after the gate
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc
    return ApiResponse.success(config, trace_id=getattr(request.state, "trace_id", None))


@router.get("/projects/{project_id}/screening/policy")
@limiter.limit("60/minute")
async def get_screening_policy(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningPolicyRead]:
    policy = await ScreeningPolicyService(db).read(project_id)
    return ApiResponse.success(policy, trace_id=getattr(request.state, "trace_id", None))


@router.put(
    "/projects/{project_id}/screening/policy",
    responses={
        409: {
            "description": (
                "The choice changed since it was opened (SCREENING_POLICY_CHANGED), fewer "
                "than two members can screen (SCREENING_TOO_FEW_REVIEWERS), full text already "
                "has answers or the AI alone decides or decided records, so the step stays "
                "(SCREENING_CONFIG_FROZEN), the AI may decide alone only after a random check "
                "was accepted (SCREENING_AI_CHECK_NOT_READY), or articles with "
                "extraction or quality data may move and confirmed_affected differs "
                "(SCREENING_CONFIRM_NEEDED, with the count in details). With title_abstract_ai: "
                "no key of the person or the project, no criterion to ask "
                "(SCREENING_AI_NO_PROTOCOL), or the consent is not the offer of now "
                "(SCREENING_AI_OFFER_CHANGED, with the new offer in details)"
            )
        },
    },
)
@limiter.limit("30/minute")
async def put_screening_policy(
    request: Request,
    project_id: UUID,
    body: ScreeningPolicyWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningPolicyRead]:
    engine = None
    if body.title_abstract_ai is not None and body.title_abstract_ai.consent is not None:
        engine = await assert_ai_kickoff(
            db,
            project_id=project_id,
            current_user_sub=user_sub,
            role="manager",
            allow_global=False,
        )
    policy = await ScreeningPolicyService(db).set(project_id, user_sub, body, engine)
    # With the consent, or not at all; the worker may see the run only once it is committed.
    run_id = await queue_reading(db, project_id, asked_for=True) if engine else None
    await db.commit()
    if run_id is not None:
        await screening_ai_tasks.kick_ai_reading(run_id)
    return ApiResponse.success(policy, trace_id=getattr(request.state, "trace_id", None))


@router.post("/projects/{project_id}/screening/policy/preview")
@limiter.limit("60/minute")
async def preview_screening_policy(
    request: Request,
    project_id: UUID,
    body: ScreeningPolicyChange,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ScreeningPolicyPreview]:
    preview = await ScreeningPolicyService(db).preview(project_id, body)
    return ApiResponse.success(preview, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/screening/records",
    responses={
        404: {"description": "Project not found"},
        409: {"description": "Full text was asked for, and the project screens without that step"},
    },
)
@limiter.limit("120/minute")
async def get_screening_records(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
    phase: Annotated[ScreeningPhase | None, Query()] = None,
) -> ApiResponse[ScreeningRecordsRead]:
    """Every article of the project in one phase with the caller's blind-safe status.

    One row per article, in queue order, never a peer's decision. Without
    ``phase``: one row per article across both phases (the full-text row wins)
    plus the removed duplicates' ids.
    """
    try:
        records = await ScreeningReviewService(db).records(project_id, user_sub, phase)
    except ProjectNotFoundError as exc:  # deleted after the gate
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc
    return ApiResponse.success(records, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/projects/{project_id}/screening/order",
    responses={403: {"description": "Reviewer role required in the project"}},
)
@limiter.limit("60/minute")
async def get_screening_order(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningOrderRead]:
    """The caller's own sorting; nobody else's can be asked for."""
    await ensure_project_reviewer(db, project_id, user_sub)
    order = await ScreeningOrderService(db).read(project_id, user_sub)
    return ApiResponse.success(order, trace_id=getattr(request.state, "trace_id", None))


@router.put(
    "/projects/{project_id}/screening/order",
    responses={403: {"description": "Reviewer role required in the project"}},
)
@limiter.limit("30/minute")
async def put_screening_order(
    request: Request,
    project_id: UUID,
    body: ScreeningOrderWrite,
    db: DbSession,
    after: BackgroundTasks,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningOrderRead]:
    """Turn the caller's own sorting on or off. Off keeps the order for when it is on again."""
    await ensure_project_reviewer(db, project_id, user_sub)
    order = await ScreeningOrderService(db).set_on(project_id, user_sub, body.is_on)
    await db.commit()
    response = ApiResponse.success(order, trace_id=getattr(request.state, "trace_id", None))
    if body.is_on:
        await sort_if_due(db, after, project_id, user_sub)
    return response


@router.post(
    "/projects/{project_id}/screening/undo",
    responses={
        403: {"description": "Reviewer role required in the project"},
        409: {
            "description": (
                "Screening not set up, the answer is not the caller's latest "
                "(SCREENING_NOT_LAST_ANSWER), or it can no longer be undone "
                "(SCREENING_UNDO_CLOSED)"
            )
        },
    },
)
@limiter.limit("120/minute")
async def post_screening_undo(
    request: Request,
    project_id: UUID,
    body: ScreeningUndo,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningUndoResult]:
    await ensure_project_reviewer(db, project_id, user_sub)
    try:
        result = await ScreeningReviewService(db).undo(project_id, user_sub, body)
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=_ASSIGNMENT_NOT_FOUND
        ) from exc
    await db.commit()
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/screening/assignments/{assignment_id}",
    responses={
        403: {"description": "Not a member of the assignment's project"},
        404: {"description": "Assignment not found, or its article left the project"},
    },
)
@limiter.limit("600/minute")
async def get_screening_assignment(
    request: Request,
    assignment_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningAssignmentRead]:
    await load_assignment_for_member(db, assignment_id, user_sub)
    try:
        assignment = await ScreeningReviewService(db).get_assignment(assignment_id, user_sub)
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=_ASSIGNMENT_NOT_FOUND
        ) from exc
    return ApiResponse.success(assignment, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/screening/assignments/{assignment_id}/decisions",
    responses={
        403: {"description": "Reviewer role required in the assignment's project"},
        404: {"description": "Assignment not found, or its article left the project"},
        409: {
            "description": (
                "Screening not set up at full text, a first answer in a project that already has "
                "extraction or quality data (SCREENING_CONFIRM_NEEDED, with the count in "
                "details; a manager starts it), the caller already gave another answer (final in "
                "dual review; a solo reviewer may decide again until the record is arbitrated; "
                "the same answer again stores nothing and returns the record), the record has all its reviewers, the exclusion reason is not one this phase offers, the "
                "decision is not available in this phase (SCREENING_DECISION_NOT_IN_PHASE), "
                "a full-text exclusion has no reason (SCREENING_REASON_REQUIRED), or the "
                "article is already in full text (SCREENING_PHASE_ADVANCED)"
            )
        },
    },
)
@limiter.limit("300/minute")
async def post_screening_decision(
    request: Request,
    assignment_id: UUID,
    body: ScreeningDecisionCreate,
    db: DbSession,
    after: BackgroundTasks,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningAssignmentRead]:
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    await ensure_project_reviewer(db, ref.project_id, user_sub)
    try:
        assignment = await ScreeningReviewService(db).decide(assignment_id, user_sub, body)
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=_ASSIGNMENT_NOT_FOUND
        ) from exc
    await db.commit()
    response = ApiResponse.success(assignment, trace_id=getattr(request.state, "trace_id", None))
    if ref.phase == "title_abstract":
        await sort_if_due(db, after, ref.project_id, user_sub)
    return response


@router.post(
    "/screening/assignments/{assignment_id}/arbitration",
    responses={
        403: {
            "description": (
                "Reviewer role required in the assignment's project, and the caller "
                "screened this record or is a manager or consensus member"
            )
        },
        404: {
            "description": (
                "Assignment not found, its article left the project, "
                "or a decision is not in this assignment"
            )
        },
        409: {
            "description": (
                "Screening not set up, the record is not in conflict, the decisions "
                "changed since it was opened or another ruling was made since (`seen_ruling_id`), "
                "the exclusion reason is not one this phase offers, "
                "the decision is not available in this phase "
                "(SCREENING_DECISION_NOT_IN_PHASE), a full-text exclusion has no reason "
                "(SCREENING_REASON_REQUIRED), or the article is already in full text "
                "(SCREENING_PHASE_ADVANCED)"
            )
        },
    },
)
@limiter.limit("60/minute")
async def post_screening_arbitration(
    request: Request,
    assignment_id: UUID,
    body: ScreeningArbitrationCreate,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ScreeningAssignmentRead]:
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    await ensure_project_reviewer(db, ref.project_id, user_sub)
    try:
        assignment = await ScreeningReviewService(db).arbitrate(assignment_id, user_sub, body)
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=_ASSIGNMENT_NOT_FOUND
        ) from exc
    except DecisionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Screening decision not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(assignment, trace_id=getattr(request.state, "trace_id", None))
