"""Article-file ingest + recovery endpoints.

The browser uploads the bytes to Supabase Storage under its own JWT; these
endpoints create/recover the DB row server-side (via ArticleFileService) so
membership is enforced and the parse is scheduled — the direct PostgREST
insert that bypassed parsing is retired.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import (
    ensure_project_member,
    ensure_project_reviewer,
    get_current_user_sub,
)
from app.core.deps import DbSession, SupabaseClient
from app.core.factories import create_storage_adapter
from app.schemas.article import (
    ArticleFileListItem,
    ArticleFileResponse,
    ConfirmUploadRequest,
)
from app.schemas.common import ApiResponse
from app.services.article_file_service import (
    ArticleFileService,
    ParseEnqueueError,
    key_in_article_path,
)
from app.services.article_read_service import ArticleNotFoundError, get_article_project_id
from app.services.article_text_block_read_service import (
    ArticleFileNotFoundError,
    get_article_file_project_id,
)

router = APIRouter(tags=["article-files"])

_ENQUEUE_FAILED_DETAIL = "Failed to schedule parsing; please retry"


def _trace(request: Request) -> str | None:
    return getattr(request.state, "trace_id", None)


@router.post(
    "/articles/{article_id}/files",
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or a member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {"description": "No such article"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No object exists in storage at the given key, or it is registered as a PDF and is none"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Storage could not confirm the object exists"
        },
    },
)
async def confirm_article_file_upload(
    article_id: UUID,
    body: ConfirmUploadRequest,
    request: Request,
    db: DbSession,
    supabase: SupabaseClient,
    current_user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ArticleFileResponse]:
    """Register an already-uploaded object and enqueue its parse.

    The object must exist in storage at ``storageKey`` with the size sent (422
    otherwise, nothing saved); the stored size is what the row records. An object
    registered as a PDF must start as one (422 ``UPLOADED_FILE_NOT_PDF``).

    The row is saved whatever the queue does; ``extractionStatus`` is the truth
    about the parse (``pending`` when queued, ``parse_failed`` when it could not
    be scheduled, retriable through the reparse route).
    """
    trace_id = _trace(request)
    if body.article_id != article_id:
        raise HTTPException(status_code=400, detail="article_id mismatch")
    try:
        project_id = await get_article_project_id(db, article_id)
    except ArticleNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    await ensure_project_reviewer(db, project_id, current_user_sub)

    # The service role bypasses RLS, so the storage key must be proven to
    # live under the resolved project/article prefix (not a client claim).
    if not key_in_article_path(body.storage_key, project_id, article_id):
        raise HTTPException(status_code=400, detail="storage_key outside article path")

    article_file = await ArticleFileService(db).register_uploaded_file(
        project_id=project_id,
        article_id=article_id,
        storage_key=body.storage_key,
        file_type=body.content_type,
        original_filename=body.original_filename,
        bytes_=body.bytes,
        file_role=body.file_role,
        user_id=str(current_user_sub),
        trace_id=trace_id,
        storage=create_storage_adapter(supabase),
    )

    return ApiResponse.success(ArticleFileResponse.model_validate(article_file), trace_id=trace_id)


@router.get("/articles/{article_id}/files")
async def list_article_files(
    article_id: UUID,
    request: Request,
    db: DbSession,
    current_user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[list[ArticleFileListItem]]:
    """List an article's files (MAIN first) — the document switcher's source."""
    trace_id = _trace(request)
    try:
        project_id = await get_article_project_id(db, article_id)
    except ArticleNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    await ensure_project_member(db, project_id, current_user_sub)

    files = await ArticleFileService(db).list_for_article(article_id)
    return ApiResponse.success(
        [ArticleFileListItem.model_validate(f) for f in files], trace_id=trace_id
    )


@router.post(
    "/article-files/{article_file_id}/reparse",
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or a member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {"description": "No such article file"},
        status.HTTP_503_SERVICE_UNAVAILABLE: {"description": "The parse could not be queued"},
    },
)
async def reparse_article_file(
    article_file_id: UUID,
    request: Request,
    db: DbSession,
    current_user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[ArticleFileResponse]:
    """Re-enqueue a parse for an existing ArticleFile (recovery); 503 when it was not queued."""
    trace_id = _trace(request)
    try:
        project_id = await get_article_file_project_id(db, article_file_id)
    except ArticleFileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    await ensure_project_reviewer(db, project_id, current_user_sub)

    try:
        article_file = await ArticleFileService(db).reparse(
            article_file_id=article_file_id,
            project_id=project_id,
            user_id=str(current_user_sub),
            trace_id=trace_id,
        )
    except ParseEnqueueError as e:
        raise HTTPException(status_code=503, detail=_ENQUEUE_FAILED_DETAIL) from e
    if article_file is None:  # defensive — gate already resolved the project
        raise HTTPException(status_code=404, detail="Article file not found")

    return ApiResponse.success(ArticleFileResponse.model_validate(article_file), trace_id=trace_id)
