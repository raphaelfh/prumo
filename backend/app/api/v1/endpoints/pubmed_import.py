"""PubMed import by PMID: start (or dry-run) an import, then poll its run.

The import itself runs in the ``imports`` queue: POST writes a ``pending``
run, commits, then enqueues ``import_pubmed_task``; GET reads the run back.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from app.api.deps.security import ensure_project_reviewer, require_project_scope
from app.core.deps import DbSession
from app.core.logging import get_logger
from app.schemas.common import ApiResponse
from app.schemas.pubmed_import import (
    ImportRunRead,
    PubmedImportRequest,
    PubmedImportResult,
    PubmedImportStarted,
)
from app.services.pubmed_import_service import PubmedImportService
from app.services.queued_import_service import (
    ImportQueueUnavailableError,
    ImportRunNotFoundError,
)
from app.utils.rate_limiter import limiter
from app.worker.tasks.import_tasks import import_pubmed_task, import_register_task

logger = get_logger(__name__)

router = APIRouter()


async def enqueue_import(
    db: DbSession,
    *,
    project_id: UUID,
    sync_run_id: UUID,
    source: str,
    ids: list[str],
    trace_id: str | None,
) -> bool:
    """Queue a committed run on the task of its ``source``: PubMed or ClinicalTrials.gov.

    False when it could not be: the run is then failed, committed.
    Raises only when the run could be neither queued nor failed.
    """
    run: dict[str, str | None] = {
        "project_id": str(project_id),
        "sync_run_id": str(sync_run_id),
        "trace_id": trace_id,
    }
    try:
        if source == "clinicaltrials":
            import_register_task.delay(**run, nct_ids=ids)
        else:
            import_pubmed_task.delay(**run, pmids=ids)
    except Exception as exc:
        logger.error(
            "import_enqueue_failed",
            source=source,
            sync_run_id=str(sync_run_id),
            error_type=type(exc).__name__,
        )
        # Failing a run is the same on every channel.
        await PubmedImportService(db).mark_failed(project_id=project_id, sync_run_id=sync_run_id)
        await db.commit()
        return False
    return True


@router.post(
    "/projects/{project_id}/imports/pubmed",
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        200: {"description": "Dry run: counts only, nothing written"},
        404: {"description": "No such search in this project"},
        503: {"description": "Task queue unavailable or NCBI_EMAIL unset"},
    },
)
@limiter.limit("10/minute")
async def import_pubmed(
    request: Request,
    response: Response,
    project_id: UUID,
    body: PubmedImportRequest,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[PubmedImportResult]:
    await ensure_project_reviewer(db, project_id, user_sub)
    trace_id = getattr(request.state, "trace_id", None)
    service = PubmedImportService(db)
    if body.dry_run:
        response.status_code = status.HTTP_200_OK
        counts = await service.dry_run(project_id, body.pmids)
        return ApiResponse.success(counts, trace_id=trace_id)

    run_id = await service.start(project_id, user_sub, body.search)
    await db.commit()
    if not await enqueue_import(
        db,
        project_id=project_id,
        sync_run_id=run_id,
        source="pubmed",
        ids=body.pmids,
        trace_id=trace_id,
    ):
        raise ImportQueueUnavailableError()
    started = PubmedImportStarted(kind="started", sync_run_id=run_id, status="pending")
    return ApiResponse.success(started, trace_id=trace_id)


@router.get(
    "/projects/{project_id}/imports/{sync_run_id}",
    responses={404: {"description": "No import run of the caller in this project"}},
)
@limiter.limit("120/minute")
async def get_import_run(
    request: Request,
    project_id: UUID,
    sync_run_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ImportRunRead]:
    try:
        run = await PubmedImportService(db).get_run(
            project_id=project_id, requester_id=user_sub, sync_run_id=sync_run_id
        )
    except ImportRunNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Import run not found"
        ) from exc
    return ApiResponse.success(run, trace_id=getattr(request.state, "trace_id", None))
