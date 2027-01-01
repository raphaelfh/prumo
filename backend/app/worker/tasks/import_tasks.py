"""Import Celery tasks.

Celery tasks that import external data (Zotero collections, Zotero
library sync, PubMed records by PMID, ClinicalTrials.gov studies by number)
into a project.

The async bridge is via ``app.worker._runner.run_task`` — see that
module's docstring for the event-loop rationale.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any
from uuid import UUID

from celery import Task
from celery.exceptions import SoftTimeLimitExceeded

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.tasks.duplicate_tasks import request_check_after_import

if TYPE_CHECKING:
    from redis.asyncio import Redis
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.services.pubmed_import_service import PubmedImportService
    from app.services.queued_import_service import QueuedImportService
    from app.services.register_import_service import RegisterImportService

logger = get_logger(__name__)


def _fail_run_when_used_up(
    task: Task[Any, Any], cause: Exception, *, project_id: str, sync_run_id: str | None
) -> None:
    """Fail the Zotero run of a task with no retry left: the browser waits while it is live.

    Never raises, so that the caller still ends with ``cause``.
    """
    if sync_run_id is None or task.request.retries < (task.max_retries or 0):
        return

    async def mark() -> None:
        from app.services.pubmed_import_service import PubmedImportService
        from app.worker._session import worker_session

        async with worker_session() as session:
            # Fails a live run of the project whatever its channel.
            await PubmedImportService(session).mark_failed(
                project_id=UUID(project_id),
                sync_run_id=UUID(sync_run_id),
                error_code="IMPORT_STALE",
            )
            await session.commit()

    try:
        run_task(mark)
    except Exception as exc:
        logger.error(
            "zotero_import.run_not_marked_failed",
            sync_run_id=sync_run_id,
            error_type=type(exc).__name__,
            cause=type(cause).__name__,
        )


@celery_app.task(
    bind=True,
    max_retries=3,
    default_retry_delay=120,
    rate_limit="2/m",
    soft_time_limit=3000,
    time_limit=3300,  # Redis redelivers after 3,600 s
)
def import_zotero_collection_task(
    self: Task[Any, Any],
    project_id: str,
    collection_key: str,
    user_id: str,
    import_pdfs: bool = True,
    max_items: int = 100,
    update_existing: bool = True,
    sync_run_id: str | None = None,
) -> dict[str, Any]:
    """Import a Zotero collection into the project.

    Args:
        project_id: Project UUID.
        collection_key: Zotero collection key.
        user_id: User UUID owning the import.
        import_pdfs: Whether to also import attached PDFs.
        max_items: Max items to import.
        update_existing: Whether to update items that already exist.
        sync_run_id: Existing sync-run UUID to attach to (optional).

    Returns:
        Dict with the import result summary.
    """

    async def run() -> dict[str, Any]:
        from app.core.deps import get_supabase_client
        from app.core.factories import create_storage_adapter
        from app.services.zotero_import_service import ZoteroImportService
        from app.worker._session import worker_session

        async with worker_session() as session:
            try:
                supabase = get_supabase_client()
                storage = create_storage_adapter(supabase)
                service = ZoteroImportService(
                    db=session,
                    user_id=user_id,
                    storage=storage,
                    trace_id=self.request.id,
                )

                result = await service.import_collection(
                    project_id=UUID(project_id),
                    collection_key=collection_key,
                    max_items=max_items,
                    import_pdfs=import_pdfs,
                    update_existing=update_existing,
                    sync_run_id=UUID(sync_run_id) if sync_run_id else None,
                )

                await session.commit()
                await request_check_after_import(session, UUID(project_id))

                result_payload = {
                    "sync_run_id": result.sync_run_id,
                    "total_items": result.total_items,
                    "imported": result.imported,
                    "updated": result.updated,
                    "failed": result.failed,
                    "skipped": result.skipped,
                    "removed_at_source": result.removed_at_source,
                    "reactivated": result.reactivated,
                    "results": [
                        {
                            "zotero_key": r.zotero_key,
                            "title": r.title,
                            "success": r.success,
                            "article_id": r.article_id,
                            "has_pdf": r.pdf_imported,
                            "error": r.error,
                        }
                        for r in result.results
                    ],
                }
                return result_payload
            except SoftTimeLimitExceeded:
                raise  # one handler, on the sync side
            except Exception:
                await session.rollback()
                # The items before the failure are already committed.
                await request_check_after_import(session, UUID(project_id))
                raise

    async def fail_at_time_limit() -> dict[str, Any]:
        from app.services.pubmed_import_service import PubmedImportService
        from app.worker._session import worker_session

        async with worker_session() as session:
            # Fails a live run of the project whatever its channel.
            if sync_run_id:
                await PubmedImportService(session).mark_failed(
                    project_id=UUID(project_id),
                    sync_run_id=UUID(sync_run_id),
                    error_code="IMPORT_TIME_LIMIT",
                )
                await session.commit()
            await request_check_after_import(session, UUID(project_id))
        return {"sync_run_id": sync_run_id, "status": "failed"}

    try:
        return run_task(run)
    except SoftTimeLimitExceeded:
        # Not retried: a second attempt would meet the same limit.
        logger.warning("zotero_import.time_limit", sync_run_id=sync_run_id)
        return run_task(fail_at_time_limit)
    except Exception as exc:
        _fail_run_when_used_up(self, exc, project_id=project_id, sync_run_id=sync_run_id)
        self.retry(exc=exc)


@celery_app.task(
    bind=True,
    max_retries=3,
    default_retry_delay=120,
    rate_limit="2/m",
)
def retry_failed_zotero_sync_task(
    self: Task[Any, Any],
    project_id: str,
    source_sync_run_id: str,
    user_id: str,
    sync_run_id: str,
    limit: int = 100,
) -> dict[str, Any]:
    async def run() -> dict[str, Any]:
        from app.core.deps import get_supabase_client
        from app.core.factories import create_storage_adapter
        from app.services.zotero_import_service import ZoteroImportService
        from app.worker._session import worker_session

        async with worker_session() as session:
            try:
                supabase = get_supabase_client()
                storage = create_storage_adapter(supabase)
                service = ZoteroImportService(
                    db=session,
                    user_id=user_id,
                    storage=storage,
                    trace_id=self.request.id,
                )
                _, result = await service.retry_failed_items(
                    project_id=UUID(project_id),
                    source_run_id=UUID(source_sync_run_id),
                    target_run_id=UUID(sync_run_id),
                    limit=limit,
                )
                await session.commit()
                await request_check_after_import(session, UUID(project_id))
                return {
                    "sync_run_id": sync_run_id,
                    "retry_of_sync_run_id": source_sync_run_id,
                    "queued_items": limit,
                    "imported": result.imported,
                    "updated": result.updated,
                    "failed": result.failed,
                    "skipped": result.skipped,
                }
            except Exception:
                await session.rollback()
                # The items before the failure are already committed.
                await request_check_after_import(session, UUID(project_id))
                raise

    try:
        return run_task(run)
    except Exception as exc:
        _fail_run_when_used_up(self, exc, project_id=project_id, sync_run_id=sync_run_id)
        self.retry(exc=exc)


@celery_app.task(
    bind=True,
    max_retries=1,
    rate_limit="1/m",
)
def sync_zotero_library_task(
    self: Task[Any, Any],
    user_id: str,  # noqa: ARG001
) -> dict[str, Any]:
    """Sync the user's full Zotero library metadata.

    Args:
        user_id: User UUID whose Zotero library should be synced.

    Returns:
        Dict with the sync result summary.
    """

    async def run() -> dict[str, Any]:
        from app.services.zotero_service import ZoteroService
        from app.worker._session import worker_session

        async with worker_session() as session:
            try:
                zotero = ZoteroService(
                    db=session,
                    user_id=user_id,
                )

                # Test the connection
                connection_result = await zotero.test_connection()

                if not connection_result.get("success"):
                    return {
                        "success": False,
                        "error": connection_result.get("problem"),
                    }

                # List collections
                collections_result = await zotero.list_collections()

                return {
                    "success": True,
                    "user_name": connection_result.get("user_name"),
                    "collections_count": len(collections_result.get("collections", [])),
                    "collections": [
                        {
                            "key": c.get("key"),
                            "name": c.get("data", {}).get("name"),
                        }
                        for c in collections_result.get("collections", [])[:20]  # Cap response size
                    ],
                }
            except Exception:
                await session.rollback()
                raise

    try:
        return run_task(run)
    except Exception as exc:
        self.retry(exc=exc)


def _run_id_import(
    task: Task[Any, Any],
    *,
    channel: str,
    service_class: Callable[[], type[QueuedImportService[Any, Any, Any]]],
    run_import: Callable[[AsyncSession, Redis], Awaitable[str | None]],
    log_traceback: bool,
    project_id: str,
    sync_run_id: str,
    trace_id: str | None,
) -> dict[str, str]:
    """The body of the tasks that import by id into the run the endpoint created.

    Never retried and never re-raised: a redelivery resumes from the run's
    events, and any failure here fails the run instead. The soft time limit
    fails it with ``IMPORT_TIME_LIMIT`` on the sync side: prefork raises it
    from a signal handler, so while the loop awaits I/O it escapes
    ``asyncio.run`` and the coroutine only sees a cancellation. Every way out
    asks for a duplicate check: the batches before a failure are already
    committed. ``log_traceback`` is off for a channel whose errors may repeat
    what was searched.
    """
    log_context = {"sync_run_id": sync_run_id, "trace_id": trace_id, "task_id": task.request.id}

    async def run() -> dict[str, str]:
        from redis.asyncio import Redis

        from app.core.config import settings
        from app.worker._session import worker_session

        redis = Redis.from_url(settings.REDIS_URL)
        async with worker_session() as session:
            try:
                status = await run_import(session, redis)
                await session.commit()
                await request_check_after_import(session, UUID(project_id))
                return {"sync_run_id": sync_run_id, "status": status or "missing"}
            except SoftTimeLimitExceeded:
                raise  # one handler, on the sync side
            except Exception as exc:
                if log_traceback:
                    logger.exception(f"{channel}_import.aborted", **log_context)
                else:
                    logger.error(
                        f"{channel}_import.aborted", error_type=type(exc).__name__, **log_context
                    )
            finally:
                await redis.aclose()
            await session.rollback()
            await service_class()(session).mark_failed(
                project_id=UUID(project_id), sync_run_id=UUID(sync_run_id)
            )
            await session.commit()
            await request_check_after_import(session, UUID(project_id))
            return {"sync_run_id": sync_run_id, "status": "failed"}

    async def fail_at_time_limit() -> dict[str, str]:
        from app.worker._session import worker_session

        async with worker_session() as session:
            await service_class()(session).mark_failed(
                project_id=UUID(project_id),
                sync_run_id=UUID(sync_run_id),
                error_code="IMPORT_TIME_LIMIT",
            )
            await session.commit()
            await request_check_after_import(session, UUID(project_id))
        return {"sync_run_id": sync_run_id, "status": "failed"}

    try:
        return run_task(run)
    except SoftTimeLimitExceeded:
        logger.warning(f"{channel}_import.time_limit", **log_context)
        return run_task(fail_at_time_limit)


@celery_app.task(bind=True, max_retries=0, soft_time_limit=1740, time_limit=1800)
def import_pubmed_task(
    self: Task[Any, Any],
    project_id: str,
    sync_run_id: str,
    pmids: list[str],
    trace_id: str | None = None,
) -> dict[str, str]:
    """Import PubMed records by PMID; see ``_run_id_import``.

    Every efetch passes the deployment-wide Redis gate, so concurrent imports
    share NCBI's 3 requests/s.
    """

    def service_class() -> type[PubmedImportService]:
        from app.services.pubmed_import_service import PubmedImportService

        return PubmedImportService

    async def run_import(session: AsyncSession, redis: Redis) -> str | None:
        from app.core.config import settings
        from app.services.pubmed_client import PubMedClient, RedisIntervalGate

        # A worker without NCBI_EMAIL raises ValueError here, failing the run.
        client = PubMedClient(email=settings.NCBI_EMAIL or "", gate=RedisIntervalGate(redis))
        return await service_class()(session).run_import(
            project_id=UUID(project_id),
            sync_run_id=UUID(sync_run_id),
            pmids=pmids,
            client=client,
        )

    return _run_id_import(
        self,
        channel="pubmed",
        service_class=service_class,
        run_import=run_import,
        log_traceback=True,
        project_id=project_id,
        sync_run_id=sync_run_id,
        trace_id=trace_id,
    )


@celery_app.task(bind=True, max_retries=0, soft_time_limit=1740, time_limit=1800)
def import_register_task(
    self: Task[Any, Any],
    project_id: str,
    sync_run_id: str,
    nct_ids: list[str],
    trace_id: str | None = None,
) -> dict[str, str]:
    """Import ClinicalTrials.gov studies by number; see ``_run_id_import``.

    Every request passes the register's own Redis gate.
    """

    def service_class() -> type[RegisterImportService]:
        from app.services.register_import_service import RegisterImportService

        return RegisterImportService

    async def run_import(session: AsyncSession, redis: Redis) -> str | None:
        from app.services.clinicaltrials_client import (
            GATE_INTERVAL_S,
            GATE_KEY,
            ClinicalTrialsClient,
        )
        from app.services.pubmed_client import RedisIntervalGate

        gate = RedisIntervalGate(redis, key=GATE_KEY, interval_s=GATE_INTERVAL_S)
        return await service_class()(session).run_import(
            project_id=UUID(project_id),
            sync_run_id=UUID(sync_run_id),
            ids=nct_ids,
            client=ClinicalTrialsClient(gate),
        )

    return _run_id_import(
        self,
        channel="register",
        service_class=service_class,
        run_import=run_import,
        log_traceback=False,
        project_id=project_id,
        sync_run_id=sync_run_id,
        trace_id=trace_id,
    )
