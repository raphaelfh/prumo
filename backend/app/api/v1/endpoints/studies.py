"""Related publications: every member reads, managers write (sibling: ``duplicates.py``)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import require_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.study import (
    OverlapFlagCreate,
    OverlapFlagRead,
    OverlapFlagStatusWrite,
    ReconciliationRead,
    ReconciliationWrite,
    StudiesRead,
    StudyCreate,
    StudyRead,
    StudyReportWrite,
)
from app.services import study_service
from app.services.article_read_service import ArticleNotFoundError
from app.services.study_service import StudyNotFoundError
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


_STUDY_NOT_FOUND = "Study not found"


@router.post(
    "/projects/{project_id}/studies/{study_id}/reports",
    responses={
        403: {"description": "Only project managers group reports"},
        404: {"description": "The study or the report is not in this project"},
        409: {"description": "The report is already linked, or the study has a primary report"},
    },
)
@limiter.limit("30/minute")
async def post_study_report(
    request: Request,
    project_id: UUID,
    study_id: UUID,
    body: StudyReportWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Link one more report to the study."""
    try:
        study = await study_service.link_report(db, project_id, study_id, user_sub, body)
    except (StudyNotFoundError, ArticleNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_STUDY_NOT_FOUND) from exc
    await db.commit()
    return ApiResponse.success(study, trace_id=_trace(request))


@router.delete(
    "/projects/{project_id}/studies/{study_id}/reports/{article_id}",
    responses={
        403: {"description": "Only project managers reverse a link"},
        404: {"description": "That report is not linked to this study"},
    },
)
@limiter.limit("30/minute")
async def delete_study_report(
    request: Request,
    project_id: UUID,
    study_id: UUID,
    article_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Reverse a link; the history keeps it with who reversed it and when."""
    try:
        study = await study_service.reverse_report(db, project_id, study_id, article_id, user_sub)
    except StudyNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_STUDY_NOT_FOUND) from exc
    await db.commit()
    return ApiResponse.success(study, trace_id=_trace(request))


@router.post(
    "/projects/{project_id}/study-overlap-flags",
    responses={
        403: {"description": "Only project managers flag overlaps"},
        404: {"description": "A report is not in this project"},
        409: {"description": "These two reports are already flagged"},
    },
)
@limiter.limit("30/minute")
async def post_overlap_flag(
    request: Request,
    project_id: UUID,
    body: OverlapFlagCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[OverlapFlagRead]:
    """Flag two reports that may share a dataset; the flag merges and counts nothing."""
    try:
        flag = await study_service.create_flag(db, project_id, user_sub, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Article not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(flag, trace_id=_trace(request))


@router.patch(
    "/projects/{project_id}/study-overlap-flags/{flag_id}",
    responses={
        403: {"description": "Only project managers decide a flag"},
        404: {"description": "That flag is not in this project"},
    },
)
@limiter.limit("60/minute")
async def patch_overlap_flag(
    request: Request,
    project_id: UUID,
    flag_id: UUID,
    body: OverlapFlagStatusWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[OverlapFlagRead]:
    """Dismiss, confirm or re-open a flag."""
    try:
        flag = await study_service.set_flag_status(db, project_id, flag_id, user_sub, body.status)
    except StudyNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Overlap flag not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(flag, trace_id=_trace(request))


@router.put(
    "/projects/{project_id}/reporting/reconciliation",
    responses={
        403: {"description": "Only project managers verify the study links"},
        404: {"description": "Project not found"},
    },
)
@limiter.limit("30/minute")
async def put_reconciliation(
    request: Request,
    project_id: UUID,
    body: ReconciliationWrite,
    db: DbSession,
    _user: UUID = Depends(require_project_manager),
) -> ApiResponse[ReconciliationRead]:
    """Verify that every grouping of reports is recorded (or withdraw the verification)."""
    try:
        result = await study_service.set_reconciliation(db, project_id, body.reconciled)
    except StudyNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        ) from exc
    await db.commit()
    return ApiResponse.success(result, trace_id=_trace(request))
