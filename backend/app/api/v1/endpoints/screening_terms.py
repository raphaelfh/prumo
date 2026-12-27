"""Key terms of screening: read them, add a word, take one back or hide it; ask for
suggestions, and use or dismiss them.

Auth and envelope only; the work lives in ``app.services.screening_term_service`` and
``screening_term_suggestions``. Every line exists at two addresses with the same bodies: the project's, for the home and the lists,
and the record's, whenever a record is open. The record's project is the record's own, so
there is no second id to compare.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse

from app.api.deps.scope import assert_ai_kickoff, load_assignment_for_member
from app.api.deps.security import (
    ensure_project_reviewer,
    get_current_user_sub,
    require_project_scope,
)
from app.api.responses import queue_unavailable_response
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import ScreeningAssignmentRef
from app.schemas.screening_terms import (
    KeyTermAdd,
    KeyTermChange,
    KeyTermRead,
    KeyTermsRead,
    TermSuggestionChoice,
    TermSuggestionsRead,
    TermSuggestionStart,
)
from app.services.screening_review_service import AssignmentNotFoundError
from app.services.screening_term_service import add_term, change_term, visible_terms
from app.services.screening_term_suggestions import (
    choose,
    close_unqueued,
    ensure_answered,
    start_suggestions,
    suggestions_state,
)
from app.utils.rate_limiter import limiter
from app.worker.queue_health import QueueUnavailableError
from app.worker.tasks.screening_term_tasks import kick_screening_terms

router = APIRouter()

_HOME = "/projects/{project_id}/screening"
_RECORD = "/screening/assignments/{assignment_id}"

_NOT_A_REVIEWER = "Reviewer role required in the project"
_NO_RECORD = "Assignment not found, or its record is not in screening now"
_CHANGED = "The criterion or element is not in the protocol (CRITERION_CHANGED)"
_NOT_ADDED = (
    "Both a criterion and an element, a word outside the limits, or the "
    "caller's limit of terms is reached"
)
_NO_TERM = (
    "The term is missing or not the caller's, the word is not in the caller's "
    "sight, or the record is not in screening now"
)
_NO_START = (
    "No usable engine or key of the caller's or the project's (MISSING_API_KEY, "
    "LLM_ENGINE_RETIRED, LLM_ENDPOINT_UNAVAILABLE), another engine than the page named "
    "(ENGINE_CHANGED), or no criteria or no leave to send them (SCREENING_AI_NO_PROTOCOL)"
)
_NO_START_YET = _NO_START + ", or the caller has not answered this record (ANSWER_FIRST)"
_TOO_MANY = "Over 5 new requests a minute or 30 an hour, or over 30 calls a minute"
_NO_QUEUE = "The background queue is unavailable. A run this request stored is closed"
_NO_RUN = "The suggestion is missing or not the caller's, or the record is not in screening now"
_NO_CANDIDATE = "The run has no such candidate, or the caller's limit of terms is reached"
_ANSWER_FIRST = "The caller has not answered this record (ANSWER_FIRST)"


@contextmanager
def record_in_screening() -> Iterator[None]:
    """404 when the record has no live state."""
    try:
        yield
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Screening assignment not found"
        ) from exc


async def record_for_reviewer(
    db: DbSession, assignment_id: UUID, user_sub: UUID
) -> ScreeningAssignmentRef:
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    await ensure_project_reviewer(db, ref.project_id, user_sub)
    return ref


@router.get(_HOME + "/terms")
@limiter.limit("120/minute")
async def read_key_terms(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[KeyTermsRead]:
    """The key terms the caller may see where no record is open."""
    terms = await visible_terms(db, project_id=project_id, person_id=user_sub, ref=None)
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.get(_RECORD + "/terms", responses={404: {"description": _NO_RECORD}})
@limiter.limit("600/minute")
async def read_key_terms_of_record(
    request: Request,
    assignment_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """The key terms the caller may see beside this record."""
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    with record_in_screening():
        terms = await visible_terms(db, project_id=ref.project_id, person_id=user_sub, ref=ref)
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _HOME + "/terms",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        409: {"description": _CHANGED},
        422: {"description": _NOT_ADDED},
    },
)
@limiter.limit("120/minute")
async def add_key_term(
    request: Request,
    project_id: UUID,
    body: KeyTermAdd,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermRead]:
    """Add a word of the caller's own; one already there is answered as it is."""
    await ensure_project_reviewer(db, project_id, user_sub)
    term = await add_term(db, project_id=project_id, person_id=user_sub, ref=None, body=body)
    await db.commit()
    return ApiResponse.success(term, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _RECORD + "/terms",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        404: {"description": _NO_RECORD},
        409: {"description": _CHANGED},
        422: {"description": _NOT_ADDED},
    },
)
@limiter.limit("120/minute")
async def add_key_term_beside_record(
    request: Request,
    assignment_id: UUID,
    body: KeyTermAdd,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermRead]:
    """Add a word beside this record; a colleague may see it once the record is open to them."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        term = await add_term(db, project_id=ref.project_id, person_id=user_sub, ref=ref, body=body)
    await db.commit()
    return ApiResponse.success(term, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _HOME + "/terms/changes",
    responses={403: {"description": _NOT_A_REVIEWER}, 404: {"description": _NO_TERM}},
)
@limiter.limit("120/minute")
async def change_key_term(
    request: Request,
    project_id: UUID,
    body: KeyTermChange,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """Remove or restore the caller's own term, or hide or show another's word for them."""
    await ensure_project_reviewer(db, project_id, user_sub)
    terms = await change_term(db, project_id=project_id, person_id=user_sub, ref=None, change=body)
    await db.commit()
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _RECORD + "/terms/changes",
    responses={403: {"description": _NOT_A_REVIEWER}, 404: {"description": _NO_TERM}},
)
@limiter.limit("120/minute")
async def change_key_term_beside_record(
    request: Request,
    assignment_id: UUID,
    body: KeyTermChange,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """The same beside this record; the change counts for a colleague as an add here does."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        terms = await change_term(
            db, project_id=ref.project_id, person_id=user_sub, ref=ref, change=body
        )
    await db.commit()
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.get(_HOME + "/term-suggestions", responses={403: {"description": _NOT_A_REVIEWER}})
@limiter.limit("120/minute")
async def read_term_suggestions(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[TermSuggestionsRead]:
    """The caller's newest suggested key terms, and what their next request would use."""
    await ensure_project_reviewer(db, project_id, user_sub)
    state = await suggestions_state(db, project_id=project_id, person_id=user_sub, ref=None)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    _RECORD + "/term-suggestions",
    responses={403: {"description": _NOT_A_REVIEWER}, 404: {"description": _NO_RECORD}},
)
@limiter.limit("600/minute")
async def read_term_suggestions_beside_record(
    request: Request,
    assignment_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[TermSuggestionsRead]:
    """The same beside this record; only ``answer_first`` until the caller has answered it."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        state = await suggestions_state(db, project_id=ref.project_id, person_id=user_sub, ref=ref)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))


async def _start(
    request: Request,
    db: DbSession,
    *,
    project_id: UUID,
    user_sub: UUID,
    ref: ScreeningAssignmentRef | None,
    body: TermSuggestionStart,
) -> JSONResponse | ApiResponse[TermSuggestionsRead]:
    """The run is committed before the kick, so the worker finds it."""
    trace_id = getattr(request.state, "trace_id", None)
    engine = await assert_ai_kickoff(
        db, project_id=project_id, current_user_sub=user_sub, allow_global=False
    )
    try:
        started = await start_suggestions(
            db, project_id=project_id, person_id=user_sub, engine=engine, body=body
        )
    except QueueUnavailableError:
        return queue_unavailable_response(str(trace_id))
    queued = not started.waiting or await asyncio.to_thread(kick_screening_terms, started.run_id)
    # A run that was already there may have its first message in the queue: it stays open,
    # and its deadline ends it should that message be lost.
    if started.new and not queued:
        closed = await close_unqueued(
            db, project_id=project_id, person_id=user_sub, run_id=started.run_id
        )
        await db.commit()
        if closed:  # else a worker has it: the first message arrived
            return queue_unavailable_response(str(trace_id))
    with record_in_screening():
        state = await suggestions_state(db, project_id=project_id, person_id=user_sub, ref=ref)
    return ApiResponse.success(state, trace_id=trace_id)


@router.post(
    _HOME + "/term-suggestions",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[TermSuggestionsRead],
    responses={
        403: {"description": _NOT_A_REVIEWER},
        409: {"description": _NO_START},
        429: {"description": _TOO_MANY},
        503: {"description": _NO_QUEUE},
    },
)
@limiter.limit("30/minute")
async def start_term_suggestions(
    request: Request,
    project_id: UUID,
    body: TermSuggestionStart,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> JSONResponse | ApiResponse[TermSuggestionsRead]:
    """Ask for key terms. The criteria, the keywords and the caller's own terms go to the
    model; no record does. A request while one is under way answers with that one."""
    await ensure_project_reviewer(db, project_id, user_sub)
    return await _start(request, db, project_id=project_id, user_sub=user_sub, ref=None, body=body)


@router.post(
    _RECORD + "/term-suggestions",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[TermSuggestionsRead],
    responses={
        403: {"description": _NOT_A_REVIEWER},
        404: {"description": _NO_RECORD},
        409: {"description": _NO_START_YET},
        429: {"description": _TOO_MANY},
        503: {"description": _NO_QUEUE},
    },
)
@limiter.limit("30/minute")
async def start_term_suggestions_beside_record(
    request: Request,
    assignment_id: UUID,
    body: TermSuggestionStart,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> JSONResponse | ApiResponse[TermSuggestionsRead]:
    """The same beside a record the caller has answered."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        await ensure_answered(db, person_id=user_sub, ref=ref)
    return await _start(
        request, db, project_id=ref.project_id, user_sub=user_sub, ref=ref, body=body
    )


@router.post(
    _HOME + "/term-suggestions/{run_id}/choices",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        404: {"description": _NO_RUN},
        422: {"description": _NO_CANDIDATE},
    },
)
@limiter.limit("120/minute")
async def choose_term_suggestion(
    request: Request,
    project_id: UUID,
    run_id: UUID,
    body: TermSuggestionChoice,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[TermSuggestionsRead]:
    """Use a candidate as a key term of the caller's, dismiss it, or bring it back."""
    await ensure_project_reviewer(db, project_id, user_sub)
    await choose(db, project_id=project_id, person_id=user_sub, ref=None, run_id=run_id, body=body)
    await db.commit()
    state = await suggestions_state(db, project_id=project_id, person_id=user_sub, ref=None)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _RECORD + "/term-suggestions/{run_id}/choices",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        404: {"description": _NO_RUN},
        409: {"description": _ANSWER_FIRST},
        422: {"description": _NO_CANDIDATE},
    },
)
@limiter.limit("120/minute")
async def choose_term_suggestion_beside_record(
    request: Request,
    assignment_id: UUID,
    run_id: UUID,
    body: TermSuggestionChoice,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[TermSuggestionsRead]:
    """The same beside a record the caller has answered; a use counts for a colleague as an
    add here does."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        await choose(
            db,
            project_id=ref.project_id,
            person_id=user_sub,
            ref=ref,
            run_id=run_id,
            body=body,
        )
        await db.commit()
        state = await suggestions_state(db, project_id=ref.project_id, person_id=user_sub, ref=ref)
    return ApiResponse.success(state, trace_id=getattr(request.state, "trace_id", None))
