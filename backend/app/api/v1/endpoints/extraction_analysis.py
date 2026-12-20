"""``GET /projects/{project_id}/extraction-analysis``: the analysis-ready dataset, no calculation.

Member-readable with the extraction export's own rules: membership is the gate, only
published values of FINALIZED runs are read (a reviewer never sees unfinished work or
another reviewer's values), and no value is converted, rounded or derived. Rows are
capped at ``ROW_CAP`` before evidence is loaded; ``truncated`` says when more existed.
"""

from __future__ import annotations

import uuid
from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.security import require_project_scope
from app.core.deps import CurrentUser, DbSession
from app.schemas.article_scope import ArticleScopeName
from app.schemas.common import ApiResponse
from app.schemas.extraction_analysis import AnalysisPreviewRead
from app.services.analysis import service as analysis_service
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/{project_id}/extraction-analysis",
    response_model=ApiResponse[AnalysisPreviewRead],
    summary="Preview the analysis-ready dataset (published values, no calculation)",
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "Not a member of the project"},
        status.HTTP_404_NOT_FOUND: {"description": "The template is not part of this project"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "Unknown scope or template id"},
    },
)
@limiter.limit("60/minute")
async def read_extraction_analysis(
    request: Request,
    project_id: UUID,
    template_id: UUID,
    db: DbSession,
    user: CurrentUser,
    scope: ArticleScopeName = "included",
    _member: UUID = Depends(require_project_scope),
) -> ApiResponse[AnalysisPreviewRead]:
    """One row per analysis unit of the finalized reports in ``scope``.

    The template id is bound to the project by ``owned_template`` (one 404 shape for a
    foreign and a missing id). The cap of 5000 rows applies before evidence anchors load.
    """
    trace_id = request.headers.get("x-trace-id") or str(uuid.uuid4())
    data = await analysis_service.preview(
        db, project_id=project_id, user_id=user.sub, template_id=template_id, scope=scope
    )
    return ApiResponse.success(data=data, trace_id=trace_id)
