"""PubMed import by PMID: start (or dry-run) an import, then poll its run.

The import itself runs in the ``imports`` queue: POST writes a ``pending``
run, commits, then enqueues ``import_pubmed_task``; GET reads the run back.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from celery import Task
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
from app.worker.publish import publish
from app.worker.tasks.import_tasks import import_pubmed_task, import_register_task

logger = get_logger(__name__)

router = APIRouter()


async def queue_import_run(
    db: DbSession,
    task: Task[Any, Any],
    kwargs: Mapping[str, Any],
    *,
    project_id: UUID,
    sync_run_id: UUID,
    source: str,
) -> bool:
    """Queue the ``task`` of a committed run, on any channel.

    False when it could not be: the run is then failed, committed, and its task leaves a
    failed run alone should the message arrive after all. A message that was given up but
    already reached a worker counts as queued.
    Raises only when the run could be neither queued nor failed.
    """
    try:
        await publish(task, kwargs=kwargs)
    except Exception as exc:
        logger.error(
            "import_enqueue_failed",
            source=source,
            sync_run_id=str(sync_run_id),
            error_type=type(exc).__name__,
        )
        # Failing a run is the same on every channel.
        status_now = await PubmedImportService(db).mark_failed(
            project_id=project_id, sync_run_id=sync_run_id, unstarted=True
        )
        await db.commit()
        return status_now not in (None, "failed")
    return True


async def enqueue_import(
    db: DbSession,
    *,
    project_id: UUID,
    sync_run_id: UUID,
    source: str,
    ids: list[str],
    trace_id: str | None,
) -> bool:
    """``queue_import_run`` on the task of its ``source``: PubMed or ClinicalTrials.gov."""
    task: Task[Any, Any] = import_pubmed_task
    ids_name = "pmids"
    if source == "clinicaltrials":
        task, ids_name = import_register_task, "nct_ids"
    return await queue_import_run(
        db,
        task,
        {
            "project_id": str(project_id),
            "sync_run_id": str(sync_run_id),
            "trace_id": trace_id,
            ids_name: ids,
        },
        project_id=project_id,
        sync_run_id=sync_run_id,
        source=source,
    )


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
