"""PubMed searches of a project: check a query, read its records, run it, retry an import.

Envelope and enqueue only; the role, the quota and the call live in
``app.services.search``: ``preview``, ``records``, ``pubmed_run`` and ``queued_run``.
A search that is saved is a 202, also when its import could not be queued.
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.pubmed import day_cache, pubmed_opener
from app.api.deps.security import get_current_user_sub
from app.api.v1.endpoints.pubmed_import import enqueue_import
from app.core.deps import DbSession
from app.core.error_handler import ExternalServiceError
from app.core.logging import get_logger
from app.schemas.common import ApiResponse
from app.schemas.pubmed_search import (
    PubmedCheckRead,
    PubmedQuery,
    PubmedRecordsQuery,
    PubmedRecordsRead,
    PubmedRunQuery,
    SearchStarted,
)
from app.services.pubmed_client import MAX_SEARCH_RECORDS
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, preview_search
from app.services.search.pubmed_run import run_pubmed_search
from app.services.search.queued_run import QueuedImport, retry_search
from app.services.search.records import read_records
from app.utils.rate_limiter import limiter

logger = get_logger(__name__)

router = APIRouter()


@router.post(
    "/{project_id}/searches/pubmed/check",
    response_model=ApiResponse[PubmedCheckRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A blank query, one over 50,000 characters or with NUL, or an unknown field"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {"description": "Over 30 checks a minute"},
        status.HTTP_502_BAD_GATEWAY: {
            "description": "PubMed did not answer, or answered with an error"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {"description": "NCBI_EMAIL unset"},
    },
)
@limiter.limit("60/minute")
async def check_pubmed_query(
    project_id: UUID,
    body: PubmedQuery,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenPubMed = Depends(pubmed_opener),
) -> ApiResponse[PubmedCheckRead]:
    """PubMed's count and reading of the query, and prumo's warnings. Nothing is saved."""
    (preview,) = await preview_search(
        db,
        body.query_text,
        ["pubmed"],
        0,
        project_id=project_id,
        user_id=user_sub,
        open_client=open_client,
    )
    if preview.count is None or preview.reading is None:
        raise ExternalServiceError("PubMed", "did not answer. Nothing was saved.")
    read = PubmedCheckRead(
        count=preview.count,
        reading=preview.reading,
        skipped=preview.skipped,
        warnings=preview.warnings,
        limit=MAX_SEARCH_RECORDS,
    )
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/searches/pubmed/records",
    response_model=ApiResponse[PubmedRecordsRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A blank query, one over 50,000 characters or with NUL, a page outside 0 to 99, an unknown order or field, or a random order of more than 9,999 records (RANDOM_TOO_LARGE)"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {"description": "Over 20 record lists a minute"},
        status.HTTP_502_BAD_GATEWAY: {
            "description": "PubMed did not answer within 40 s, or answered with an error"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "NCBI_EMAIL unset (NCBI_EMAIL_NOT_CONFIGURED); PubMed was not asked"
        },
    },
)
@limiter.limit("60/minute")
async def read_pubmed_records(
    project_id: UUID,
    body: PubmedRecordsQuery,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenPubMed = Depends(pubmed_opener),
    cache: DayCache = Depends(day_cache),
) -> ApiResponse[PubmedRecordsRead]:
    """Ten records of the query, by relevance or at random. Nothing is saved to the project."""
    read = await read_records(
        db,
        body.query_text,
        body.order,
        body.page,
        project_id=project_id,
        user_id=user_sub,
        open_client=open_client,
        cache=cache,
    )
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


async def started_answer(
    db: DbSession, request: Request, project_id: UUID, saved: QueuedImport
) -> ApiResponse[SearchStarted]:
    """Queue the saved import, if there is one, and say what became of it."""
    trace_id = getattr(request.state, "trace_id", None)
    import_status: Literal["pending", "failed"] | None = None
    if saved.sync_run_id is not None:
        try:
            queued = await enqueue_import(
                db,
                project_id=project_id,
                sync_run_id=saved.sync_run_id,
                source=saved.source,
                ids=saved.ids,
                trace_id=trace_id,
            )
        except Exception as exc:
            # Not queued, and its row still says ``pending``. The search is saved, so the
            # answer says that; the run reads as failed once it is stale.
            logger.error(
                "import_not_marked_failed",
                source=saved.source,
                sync_run_id=str(saved.sync_run_id),
                error_type=type(exc).__name__,
            )
            queued = False
        import_status = "pending" if queued else "failed"
    started = SearchStarted(
        search_id=saved.search_id,
        sync_run_id=saved.sync_run_id,
        count=saved.count,
        import_status=import_status,
    )
    return ApiResponse.success(started, trace_id=trace_id)


@router.post(
    "/{project_id}/searches/pubmed",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[SearchStarted],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "No strategy saved, or frozen for the protocol, has the version sent and this query (STRATEGY_CHANGED); PubMed was not asked"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A blank query, one over 50,000 characters or with NUL, a date over a day from the UTC date, an unknown field, or more records than one search can bring in (SEARCH_TOO_LARGE)"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "Over 5 searches a minute, retries included"
        },
        status.HTTP_502_BAD_GATEWAY: {
            "description": "PubMed did not answer, answered with an error, or did not list every record"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "NCBI_EMAIL unset, task queue unavailable or a strategy saved by a newer version of prumo; nothing was saved"
        },
    },
)
@limiter.limit("30/minute")
async def run_pubmed_query(
    project_id: UUID,
    body: PubmedRunQuery,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    open_client: OpenPubMed = Depends(pubmed_opener),
) -> ApiResponse[SearchStarted]:
    """Run the query on PubMed, save it as a search and import every record it found."""
    saved = await run_pubmed_search(
        db,
        project_id=project_id,
        user_id=user_sub,
        query=body.query_text,
        searched_on=body.searched_on,
        strategy_version=body.strategy_version,
        open_client=open_client,
    )
    return await started_answer(db, request, project_id, saved)


@router.post(
    "/{project_id}/searches/{search_run_id}/import",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[SearchStarted],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project or search in it"
        },
        status.HTTP_409_CONFLICT: {
            "description": "The search is still importing, or every record of it has been asked for"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "The search was withdrawn, or was not run in prumo"
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "description": "Over 5 searches a minute, retries included"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "NCBI_EMAIL unset (a PubMed search) or task queue unavailable; nothing was saved"
        },
    },
)
@limiter.limit("30/minute")
async def retry_pubmed_import(
    project_id: UUID,
    search_run_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[SearchStarted]:
    """Import again the records of the search that never got an answer."""
    saved = await retry_search(
        db, project_id=project_id, user_id=user_sub, search_run_id=search_run_id
    )
    return await started_answer(db, request, project_id, saved)
