"""PubMed searches of a project: check a query before running it.

Envelope only; the role, the quota and the call live in ``app.services.search.preview``.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.pubmed import pubmed_opener
from app.api.deps.security import get_current_user_sub
from app.core.deps import DbSession
from app.core.error_handler import ExternalServiceError
from app.schemas.common import ApiResponse
from app.schemas.pubmed_search import PubmedCheckRead, PubmedQuery
from app.services.pubmed_client import MAX_SEARCH_RECORDS
from app.services.search.preview import OpenPubMed, preview_search
from app.utils.rate_limiter import limiter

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
