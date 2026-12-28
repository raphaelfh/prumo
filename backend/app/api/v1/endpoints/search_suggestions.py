"""AI-suggested search terms of one concept: start a run, read them, record decisions.

Auth, gate order and envelope only; the work lives in ``app.services.search.suggestions``.
A non-member and a missing project both get 404, a viewer 403 on all three. A start
commits before the kick, so the worker finds the run.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import JSONResponse

from app.api.deps.scope import assert_ai_kickoff
from app.api.deps.security import get_current_user_sub
from app.api.responses import queue_unavailable_response
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.search_strategy import MAX_STRATEGY_BODY_BYTES
from app.schemas.search_suggestion import (
    SuggestionDecisions,
    SuggestionRunRead,
    SuggestionsRead,
    SuggestionStart,
)
from app.services.search.preview import ensure_can_search
from app.services.search.suggestions import (
    close_unqueued,
    record_decisions,
    start_suggestion,
    suggestions_state,
)
from app.utils.rate_limiter import limiter
from app.utils.request_body import capped_route
from app.worker.queue_health import QueueUnavailableError
from app.worker.tasks.search_suggestion_tasks import kick_search_suggestion

router = APIRouter(route_class=capped_route(MAX_STRATEGY_BODY_BYTES))

_URL = "/{project_id}/search-strategy/suggestions"


@router.get(
    _URL,
    response_model=ApiResponse[SuggestionsRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
    },
)
@limiter.limit("120/minute")
async def read_search_suggestions(
    project_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SuggestionsRead]:
    """The newest suggestions of each concept, and what the caller's next request would use."""
    state = await suggestions_state(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _URL,
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[SuggestionsRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "No usable engine or key of the caller's or the project's "
            "(MISSING_API_KEY, LLM_ENGINE_RETIRED, LLM_ENDPOINT_UNAVAILABLE), or another "
            "engine than the page named (ENGINE_CHANGED), or another strategy version is "
            "stored, or it has no such concept (STRATEGY_CHANGED)"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 2,000,000 bytes"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "An unknown or invalid field"},
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "Over 5 new suggestion requests a minute or 30 an hour, or over "
            "30 requests a minute"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The background queue is unavailable. A run this request stored "
            "is closed"
        },
    },
)
@limiter.limit("30/minute")
async def start_search_suggestion(
    project_id: UUID,
    body: SuggestionStart,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> JSONResponse | ApiResponse[SuggestionsRead]:
    """Ask for terms of one concept. Its name and terms, the other concepts' names and,
    when the project shares it, the review question go to the model.

    The same ``request_id`` again, or a request for a concept that has one under way,
    answers with that run.
    """
    trace_id = getattr(request.state, "trace_id", None)
    await ensure_can_search(db, project_id, user_sub)
    engine = await assert_ai_kickoff(
        db, project_id=project_id, current_user_sub=user_sub, allow_global=False
    )
    try:
        started = await start_suggestion(
            db, project_id=project_id, user_id=user_sub, engine=engine, body=body
        )
    except QueueUnavailableError:
        return queue_unavailable_response(str(trace_id))
    queued = not started.waiting or await kick_search_suggestion(started.run_id)
    # A run that was already there may have its first message in the queue: it stays open,
    # and its deadline ends it should that message be lost.
    if started.new and not queued:
        closed = await close_unqueued(db, project_id, started.run_id)
        await db.commit()
        if closed:  # else a worker has it: the first message arrived
            return queue_unavailable_response(str(trace_id))
    state = await suggestions_state(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(state, trace_id=trace_id)


@router.post(
    _URL + "/{run_id}/decisions",
    response_model=ApiResponse[SuggestionRunRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project or suggestion run"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 2,000,000 bytes"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A candidate the run does not have, or an unknown or invalid field"
        },
    },
)
@limiter.limit("120/minute")
async def decide_search_suggestions(
    project_id: UUID,
    run_id: UUID,
    body: SuggestionDecisions,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SuggestionRunRead]:
    """Record which candidates were accepted or dismissed. The strategy does not change."""
    await ensure_can_search(db, project_id, user_sub)
    run = await record_decisions(
        db, project_id=project_id, run_id=run_id, user_id=user_sub, decisions=body.decisions
    )
    return ApiResponse.success(run, trace_id=getattr(request.state, "trace_id", None))
