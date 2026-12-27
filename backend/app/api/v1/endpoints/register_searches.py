"""ClinicalTrials.gov searches of a project: check the picked concepts, count words, run.

Envelope and enqueue only; the role, the quota and the calls live in
``app.services.search.register_run`` and ``register_words``. A search that is saved is a
202, also when its import could not be queued. Its retry is the route every search
shares, in ``pubmed_searches``.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.clinicaltrials import clinicaltrials_opener
from app.api.deps.pubmed import day_cache
from app.api.deps.security import get_current_user_sub
from app.api.v1.endpoints.pubmed_searches import started_answer
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.pubmed_search import SearchStarted
from app.schemas.register_search import (
    RegisterCheck,
    RegisterPick,
    RegisterRunQuery,
    RegisterWordsRead,
    RegisterWordsRequest,
)
from app.services.search.day_cache import DayCache
from app.services.search.register_run import OpenRegister, check_register, run_register_search
from app.services.search.register_words import count_words
from app.utils.rate_limiter import limiter

router = APIRouter()

_FORBIDDEN = "A member without a reviewer role"
_NOT_FOUND = "Not a member of the project, or no such project"
_CHANGED = (
    "No strategy saved, or frozen for the protocol, has the version sent (STRATEGY_CHANGED);"
    " ClinicalTrials.gov was not asked"
)
_UNPROCESSABLE = (
    "No concept or over ten, one listed twice, an unknown field, or an expression that cannot"
    " be sent (REGISTER_EXPRESSION_REFUSED)"
)


@router.post(
    "/{project_id}/searches/clinicaltrials/check",
    response_model=ApiResponse[RegisterCheck],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": _FORBIDDEN},
        status.HTTP_404_NOT_FOUND: {"description": _NOT_FOUND},
        status.HTTP_409_CONFLICT: {"description": _CHANGED},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": _UNPROCESSABLE},
        status.HTTP_429_TOO_MANY_REQUESTS: {"description": "Over 10 checks a minute"},
        status.HTTP_502_BAD_GATEWAY: {
            "description": "ClinicalTrials.gov did not answer, or answered with an error"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "A strategy saved by a newer version of prumo"
        },
    },
)
@limiter.limit("30/minute")
async def check_register_search(
    project_id: UUID,
    body: RegisterPick,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenRegister = Depends(clinicaltrials_opener),
) -> ApiResponse[RegisterCheck]:
    """The expression of the picked concepts and how many studies it finds. Nothing is saved."""
    read = await check_register(
        db, project_id=project_id, user_id=user_sub, pick=body, open_client=open_client
    )
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/searches/clinicaltrials/words",
    response_model=ApiResponse[RegisterWordsRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": _FORBIDDEN},
        status.HTTP_404_NOT_FOUND: {"description": _NOT_FOUND},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No word, more than 5, an unknown field, or a word that cannot be sent"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "Over 60 requests a minute; a spent quota of word counts is told"
            " per word instead"
        },
    },
)
@limiter.limit("60/minute")
async def count_register_words(
    project_id: UUID,
    body: RegisterWordsRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenRegister = Depends(clinicaltrials_opener),
    cache: DayCache = Depends(day_cache),
) -> ApiResponse[RegisterWordsRead]:
    """How many studies each word finds alone. The words go to the register and are not stored."""
    counts = await count_words(
        db,
        project_id=project_id,
        user_id=user_sub,
        words=body.words,
        open_client=open_client,
        cache=cache,
    )
    read = RegisterWordsRead(counts=counts)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/searches/clinicaltrials",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[SearchStarted],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": _FORBIDDEN},
        status.HTTP_404_NOT_FOUND: {"description": _NOT_FOUND},
        status.HTTP_409_CONFLICT: {"description": _CHANGED},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": f"{_UNPROCESSABLE}; a date over a day from the UTC date; or more studies than one search can bring in (SEARCH_TOO_LARGE)"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "Over 5 searches a minute, retries included"
        },
        status.HTTP_502_BAD_GATEWAY: {
            "description": "ClinicalTrials.gov did not answer, did not list every study, or changed its data twice (details.reason is data_changed)"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Task queue unavailable or a strategy saved by a newer version of prumo; nothing was saved"
        },
    },
)
@limiter.limit("30/minute")
async def run_register_query(
    project_id: UUID,
    body: RegisterRunQuery,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenRegister = Depends(clinicaltrials_opener),
) -> ApiResponse[SearchStarted]:
    """Run the picked concepts on ClinicalTrials.gov, save the search and import every study."""
    saved = await run_register_search(
        db, project_id=project_id, user_id=user_sub, query=body, open_client=open_client
    )
    return await started_answer(db, request, project_id, saved)
