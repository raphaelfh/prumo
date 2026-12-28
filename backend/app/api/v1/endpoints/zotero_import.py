"""
Zotero Import Endpoint.

Endpoints for the Zotero integration:
- Save credentials
- Test the connection
- List collections
- Fetch items
- Download attachments
"""

from enum import StrEnum
from typing import Any, get_args
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.security import is_project_member, is_project_reviewer
from app.api.v1.endpoints.pubmed_import import queue_import_run
from app.core.deps import CurrentUser, DbSession, SupabaseClient
from app.core.error_handler import AppError, AuthorizationError, NotFoundError
from app.core.factories import create_storage_adapter
from app.core.logging import get_logger
from app.schemas.common import ApiResponse
from app.schemas.zotero import (
    DownloadAttachmentRequest,
    DownloadAttachmentResponse,
    FetchAttachmentsRequest,
    FetchAttachmentsResponse,
    FetchItemsRequest,
    FetchItemsResponse,
    ListCollectionsResponse,
    SaveCredentialsRequest,
    SaveCredentialsResponse,
    SyncCollectionRequest,
    SyncCollectionResponse,
    SyncCountsResponse,
    SyncItemResultEntry,
    SyncItemResultRequest,
    SyncItemResultsResponse,
    SyncRetryFailedRequest,
    SyncRetryFailedResponse,
    SyncStatusRequest,
    SyncStatusResponse,
    TestConnectionResponse,
    ZoteroActionData,
    ZoteroSyncErrorCode,
)
from app.services.queued_import_service import ImportQueueUnavailableError
from app.services.zotero_import_service import ZoteroImportService
from app.services.zotero_service import ZoteroService
from app.utils.rate_limiter import limiter
from app.worker.tasks.import_tasks import (
    import_zotero_collection_task,
    retry_failed_zotero_sync_task,
)

router = APIRouter()
logger = get_logger(__name__)


class ZoteroAction(StrEnum):
    """Actions available for Zotero."""

    SAVE_CREDENTIALS = "save-credentials"
    TEST_CONNECTION = "test-connection"
    LIST_COLLECTIONS = "list-collections"
    FETCH_ITEMS = "fetch-items"
    FETCH_ATTACHMENTS = "fetch-attachments"
    DOWNLOAD_ATTACHMENT = "download-attachment"
    SYNC_COLLECTION = "sync-collection"
    SYNC_STATUS = "sync-status"
    SYNC_RETRY_FAILED = "sync-retry-failed"
    SYNC_ITEM_RESULT = "sync-item-result"


async def _assert_project_member(db: AsyncSession, project_id: UUID, user_sub: str) -> None:
    """Authorize the caller against a project.

    The API runs as service role and bypasses RLS, so every project-scoped action
    must gate membership in code (mirrors the ``is_project_member`` RLS helper).

    Raises:
        AuthorizationError: if the user is not a member of the project.
    """
    if not await is_project_member(db, project_id, user_sub):
        raise AuthorizationError("User is not authorized for this project")


async def _assert_project_reviewer(db: AsyncSession, project_id: UUID, user_sub: str) -> None:
    """Authorize an action that starts an import: a member who is not a viewer.

    Raises:
        AuthorizationError: if the user is not a member, or cannot review.
    """
    await _assert_project_member(db, project_id, user_sub)
    if not await is_project_reviewer(db, project_id, user_sub):
        raise AuthorizationError("Reviewer role required")


def _invalid_fields(error: ValidationError) -> str:
    names = sorted({str(item["loc"][0]) for item in error.errors() if item["loc"]})
    return f"Invalid or missing fields: {', '.join(names)}"


@router.post(
    "/{action}",
    response_model=ApiResponse[ZoteroActionData],
    summary="Run Zotero action",
    description="Unified endpoint for all Zotero integration actions.",
)
@limiter.limit("120/minute")
async def zotero_action(
    request: Request,
    action: ZoteroAction,
    db: DbSession,
    user: CurrentUser,
    supabase: SupabaseClient,
    body: dict[str, Any] | None = None,
) -> ApiResponse[ZoteroActionData]:
    """
    Run a Zotero integration action.

    Args:
        action: Type of action to run.
        body: Action-specific data.

    Returns:
        ApiResponse with the action result.
    """
    trace_id = getattr(request.state, "trace_id", None)
    service = ZoteroService(db=db, user_id=user.sub)
    body = body or {}

    logger.info(
        "zotero_action_request",
        action=action.value,
        user_id=user.sub,
    )

    try:
        match action:
            case ZoteroAction.SAVE_CREDENTIALS:
                creds = SaveCredentialsRequest(**body)
                result = SaveCredentialsResponse.model_validate(
                    await service.save_credentials(
                        zotero_user_id=creds.zotero_user_id,
                        api_key=creds.api_key,
                        library_type=creds.library_type,
                    )
                )
                # Explicit commit to persist credentials
                await db.commit()

            case ZoteroAction.TEST_CONNECTION:
                result = TestConnectionResponse.model_validate(await service.test_connection())

            case ZoteroAction.LIST_COLLECTIONS:
                result = ListCollectionsResponse.model_validate(await service.list_collections())

            case ZoteroAction.FETCH_ITEMS:
                items_req = FetchItemsRequest(**body)
                result = FetchItemsResponse.model_validate(
                    await service.fetch_items(
                        collection_key=items_req.collection_key,
                        limit=items_req.limit,
                        start=items_req.start,
                    )
                )

            case ZoteroAction.FETCH_ATTACHMENTS:
                attach_req = FetchAttachmentsRequest(**body)
                result = FetchAttachmentsResponse.model_validate(
                    await service.fetch_attachments(item_key=attach_req.item_key)
                )

            case ZoteroAction.DOWNLOAD_ATTACHMENT:
                download_req = DownloadAttachmentRequest(**body)
                result = DownloadAttachmentResponse.model_validate(
                    await service.download_attachment(
                        attachment_key=download_req.attachment_key,
                    )
                )

            case ZoteroAction.SYNC_COLLECTION:
                sync_req = SyncCollectionRequest(**body)
                project_id = UUID(sync_req.project_id)
                await _assert_project_reviewer(db, project_id, user.sub)
                import_service = ZoteroImportService(
                    db=db,
                    user_id=user.sub,
                    storage=create_storage_adapter(supabase),
                    trace_id=trace_id or "unknown-trace",
                )
                sync_run = await import_service.create_sync_run(
                    project_id=project_id,
                    collection_key=sync_req.collection_key,
                    search=sync_req.search,
                )
                await db.commit()
                if not await queue_import_run(
                    db,
                    import_zotero_collection_task,
                    {
                        "project_id": str(project_id),
                        "collection_key": sync_req.collection_key,
                        "user_id": user.sub,
                        "import_pdfs": sync_req.include_attachments,
                        "max_items": sync_req.max_items,
                        "update_existing": sync_req.update_existing,
                        "sync_run_id": str(sync_run.id),
                    },
                    project_id=project_id,
                    sync_run_id=sync_run.id,
                    source="zotero",
                ):
                    raise ImportQueueUnavailableError()
                response = ApiResponse.success(
                    SyncCollectionResponse(
                        syncRunId=str(sync_run.id),
                        status="pending",
                        message="Sync started",
                        searchRunId=str(sync_run.search_run_id) if sync_run.search_run_id else None,
                    ),
                    trace_id=trace_id,
                )
                return JSONResponse(
                    status_code=status.HTTP_202_ACCEPTED,
                    content=response.model_dump(by_alias=True),
                )

            case ZoteroAction.SYNC_STATUS:
                status_req = SyncStatusRequest(**body)
                import_service = ZoteroImportService(
                    db=db,
                    user_id=user.sub,
                    storage=create_storage_adapter(supabase),
                    trace_id=trace_id or "unknown-trace",
                )
                run = await import_service.get_sync_status(UUID(status_req.sync_run_id))
                if not run:
                    raise NotFoundError(resource="sync_run", resource_id=status_req.sync_run_id)
                await _assert_project_member(db, run.project_id, user.sub)
                summary = run.failure_summary or {}
                error_code = summary.get("error_code")
                result = SyncStatusResponse(
                    syncRunId=str(run.id),
                    status=run.status,
                    counts=SyncCountsResponse(
                        totalReceived=run.total_received,
                        persisted=run.persisted,
                        updated=run.updated,
                        skipped=run.skipped,
                        failed=run.failed,
                        removedAtSource=run.removed_at_source,
                        reactivated=run.reactivated,
                    ),
                    startedAt=run.started_at,
                    completedAt=run.completed_at,
                    traceId=trace_id or "",
                    truncatedAt=summary.get("truncated_at"),
                    errorCode=error_code if error_code in get_args(ZoteroSyncErrorCode) else None,
                )

            case ZoteroAction.SYNC_RETRY_FAILED:
                retry_req = SyncRetryFailedRequest(**body)
                import_service = ZoteroImportService(
                    db=db,
                    user_id=user.sub,
                    storage=create_storage_adapter(supabase),
                    trace_id=trace_id or "unknown-trace",
                )
                run = await import_service.get_sync_status(UUID(retry_req.sync_run_id))
                if not run:
                    raise NotFoundError(resource="sync_run", resource_id=retry_req.sync_run_id)
                await _assert_project_reviewer(db, run.project_id, user.sub)
                retry_run = await import_service.create_sync_run(
                    project_id=run.project_id,
                    collection_key=run.source_collection_key,
                    search_run_id=run.search_run_id,
                )
                await db.commit()
                if not await queue_import_run(
                    db,
                    retry_failed_zotero_sync_task,
                    {
                        "project_id": str(run.project_id),
                        "source_sync_run_id": str(run.id),
                        "user_id": user.sub,
                        "sync_run_id": str(retry_run.id),
                        "limit": retry_req.limit,
                    },
                    project_id=run.project_id,
                    sync_run_id=retry_run.id,
                    source="zotero",
                ):
                    raise ImportQueueUnavailableError()
                response = ApiResponse.success(
                    SyncRetryFailedResponse(
                        syncRunId=str(retry_run.id),
                        retryOfSyncRunId=str(run.id),
                        queuedItems=retry_req.limit,
                    ),
                    trace_id=trace_id,
                )
                return JSONResponse(
                    status_code=status.HTTP_202_ACCEPTED,
                    content=response.model_dump(by_alias=True),
                )

            case ZoteroAction.SYNC_ITEM_RESULT:
                result_req = SyncItemResultRequest(**body)
                import_service = ZoteroImportService(
                    db=db,
                    user_id=user.sub,
                    storage=create_storage_adapter(supabase),
                    trace_id=trace_id or "unknown-trace",
                )
                run = await import_service.get_sync_status(UUID(result_req.sync_run_id))
                if not run:
                    raise NotFoundError(resource="sync_run", resource_id=result_req.sync_run_id)
                await _assert_project_member(db, run.project_id, user.sub)
                events, total = await import_service.get_sync_item_results(
                    sync_run_id=UUID(result_req.sync_run_id),
                    status_filter=result_req.status_filter,
                    offset=result_req.offset,
                    limit=result_req.limit,
                )
                result = SyncItemResultsResponse(
                    items=[
                        SyncItemResultEntry(
                            zoteroItemKey=event.zotero_item_key,
                            articleId=str(event.article_id) if event.article_id else None,
                            status=event.status,
                            errorCode=event.error_code,
                            errorMessage=event.error_message,
                            authorityRuleApplied=event.authority_rule_applied,
                            processedAt=event.processed_at,
                        )
                        for event in events
                    ],
                    total=total,
                    offset=result_req.offset,
                    limit=result_req.limit,
                )

            case _:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Unknown action: {action}",
                )

        logger.info(
            "zotero_action_success",
            action=action.value,
            user_id=user.sub,
        )

        return ApiResponse.success(result, trace_id=trace_id)

    except AppError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message) from e
    except ValueError as e:
        # A refused body can hold the API key: its error answers with field names only.
        detail = _invalid_fields(e) if isinstance(e, ValidationError) else str(e)
        logger.warning(
            "zotero_action_validation_error",
            action=action.value,
            error=detail,
        )
        if action in {
            ZoteroAction.SYNC_RETRY_FAILED,
            ZoteroAction.SYNC_STATUS,
            ZoteroAction.SYNC_ITEM_RESULT,
        }:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail) from e
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=detail) from e
    except Exception as e:
        logger.error(
            "zotero_action_error",
            action=action.value,
            error=str(e),
            exc_info=True,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Zotero operation failed: {str(e)}",
        ) from e
