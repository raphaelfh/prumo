"""The AI draft of the protocol, started and read by managers: auth, order and envelope.

``protocol_draft_service`` starts (flush only) and reads; the start commits before the
kick, so the worker finds the draft. The body is private: its values are kept out of the
request trace (``app.llm.observability``).
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import JSONResponse

from app.api.deps.security import require_project_manager
from app.api.responses import queue_unavailable_response
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.protocol_draft import ProtocolDraftStart, ProtocolDraftState
from app.services.protocol_draft_engine import draft_engine
from app.services.protocol_draft_service import close_unqueued, draft_state, start_draft
from app.utils.rate_limiter import limiter
from app.worker.queue_health import QueueUnavailableError
from app.worker.tasks.protocol_draft_tasks import kick_protocol_draft

router = APIRouter()

_FORBIDDEN = "Not a manager of the project, or no such project"


@router.post(
    "/{project_id}/protocol/draft",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[ProtocolDraftState],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": _FORBIDDEN},
        status.HTTP_404_NOT_FOUND: {
            "description": "The chosen question is not one the caller can draft from"
        },
        status.HTTP_409_CONFLICT: {
            "description": "No usable engine (MISSING_API_KEY, ENGINE_RETIRED, "
            "LLM_ENDPOINT_UNAVAILABLE), a draft is already running (PROTOCOL_DRAFT_ACTIVE), "
            "or ``again`` names a draft that cannot be reconsidered (DRAFTED_AGAIN, "
            "QUESTION_CHANGED, SCREENING_BEGUN, PROTOCOL_FINAL)"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "neither a text nor a choice, both, or an invalid one"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "The caller used all their drafts on the deployment's key "
            "(PROTOCOL_DRAFT_LIMIT), or for ``suggest`` all their question suggestions "
            "(PROTOCOL_QUESTION_LIMIT); ``details.limit_until`` says when the next is free. "
            "Or they sent too many requests in a minute"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The background queue is unavailable. A draft this request "
            "stored is closed, unless a worker had already taken it: read the state"
        },
    },
)
@limiter.limit("10/minute")
async def start_protocol_draft(
    project_id: UUID,
    body: ProtocolDraftStart,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> JSONResponse | ApiResponse[ProtocolDraftState]:
    """Keep the text, or the question chosen from an earlier idea, as a draft and queue
    the run that fills the empty protocol fields; ``suggest`` queues the run that only
    offers other questions.

    The same ``request_id`` again answers with the draft it already made, and queues that
    one again while no worker has taken it.
    """
    trace_id = getattr(request.state, "trace_id", None)
    engine = await draft_engine(db, project_id=project_id, user_id=manager)
    try:
        draft_id = await start_draft(
            db,
            project_id,
            user_id=manager,
            request_id=body.request_id,
            text=body.text,
            engine=engine,
            kind=body.kind,
            choice=body.choice,
            again=body.again,
        )
    except QueueUnavailableError:
        return queue_unavailable_response(str(trace_id))
    if draft_id is not None:  # None: its draft was already taken, or is over
        await db.commit()
        if not await kick_protocol_draft(draft_id):
            closed = await close_unqueued(db, project_id, draft_id)
            await db.commit()
            if closed:  # else the message arrived after all: a worker has it
                return queue_unavailable_response(str(trace_id))
    state = await draft_state(db, project_id, user_id=manager, request_id=body.request_id)
    return ApiResponse.success(state, trace_id=trace_id)


@router.get(
    "/{project_id}/protocol/draft",
    response_model=ApiResponse[ProtocolDraftState],
    responses={status.HTTP_403_FORBIDDEN: {"description": _FORBIDDEN}},
)
@limiter.limit("120/minute")
async def read_protocol_draft(
    project_id: UUID,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolDraftState]:
    """Whether the caller can start a draft, the latest one, and their own unused text."""
    state = await draft_state(db, project_id, user_id=manager)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))
