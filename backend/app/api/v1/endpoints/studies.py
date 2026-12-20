"""Related publications: every member reads, managers write (sibling: ``duplicates.py``)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import require_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.study import StudiesRead, StudyCreate, StudyRead
from app.services import study_service
from app.services.article_read_service import ArticleNotFoundError
from app.utils.rate_limiter import limiter

router = APIRouter()


def _trace(request: Request) -> str | None:
    return getattr(request.state, "trace_id", None)


@router.get(
    "/projects/{project_id}/studies",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("120/minute")
async def get_studies(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user: UUID = Depends(require_project_scope),
) -> ApiResponse[StudiesRead]:
    """Every study with all its links (reversed ones too), for any project member."""
    read = await study_service.read_studies(db, project_id)
    return ApiResponse.success(read, trace_id=_trace(request))


@router.post(
    "/projects/{project_id}/studies",
    responses={
        403: {"description": "Only project managers group reports"},
        404: {"description": "A report is not in this project"},
        409: {"description": "A report is already linked to a study"},
    },
)
@limiter.limit("30/minute")
async def post_study(
    request: Request,
    project_id: UUID,
    body: StudyCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Create a study with its first reports; one report missing or foreign writes nothing."""
    try:
        study = await study_service.create_study(db, project_id, user_sub, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Article not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(study, trace_id=_trace(request))
