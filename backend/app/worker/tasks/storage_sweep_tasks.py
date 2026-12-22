"""Storage sweep Celery tasks: unregistered uploads of one article, and leftovers of deleted ones.

Thin entry points over ``article_storage_sweep_service``, whose functions never raise: a
storage or database error is logged there and the task ends. No retry: the next
registration for the article queues another sweep, and the cleanup is best effort.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from app.worker._runner import run_task
from app.worker.celery_app import celery_app

_SOFT_TIME_LIMIT_SECONDS = 120
_HARD_TIME_LIMIT_SECONDS = 150
# One cleanup batch is CLEANUP_BATCH (100) articles at <= 1.5 s each = 150 s: 240 s soft.
_SOFT_TIME_LIMIT_SECONDS_CLEANUP = 240
_HARD_TIME_LIMIT_SECONDS_CLEANUP = 270


async def _run_sweep(project_id: str, article_id: str) -> dict[str, int]:
    from app.core.deps import get_supabase_client
    from app.core.factories import create_storage_adapter
    from app.services.article_storage_sweep_service import sweep_unregistered_objects
    from app.worker._session import worker_session

    storage = create_storage_adapter(get_supabase_client())
    async with worker_session() as session:
        result = await sweep_unregistered_objects(
            session, storage, project_id=UUID(project_id), article_id=UUID(article_id)
        )
    return {
        "listed": result.listed,
        "candidates": result.candidates,
        "removed": len(result.removed),
        "failed": len(result.failed),
    }


@celery_app.task(
    ignore_result=True,
    max_retries=0,
    soft_time_limit=_SOFT_TIME_LIMIT_SECONDS,
    time_limit=_HARD_TIME_LIMIT_SECONDS,
)
def sweep_unregistered_objects_task(project_id: str, article_id: str) -> dict[str, Any]:
    """Sweep ``{project}/{article}/`` of unregistered, app-generated objects older than 24 h."""
    return run_task(lambda: _run_sweep(project_id, article_id))


async def _run_cleanup(project_id: str, article_ids: list[str]) -> dict[str, int]:
    from app.core.deps import get_supabase_client
    from app.core.factories import create_storage_adapter
    from app.services.article_storage_sweep_service import cleanup_deleted_articles_objects
    from app.worker._session import worker_session

    storage = create_storage_adapter(get_supabase_client())
    async with worker_session() as session:
        result = await cleanup_deleted_articles_objects(
            session,
            storage,
            project_id=UUID(project_id),
            article_ids=[UUID(a) for a in article_ids],
        )
    return {
        "articles": result.articles,
        "skipped": result.skipped,
        "removed": result.removed,
        "failed": result.failed,
    }


@celery_app.task(
    ignore_result=True,
    max_retries=0,
    rate_limit="30/m",
    soft_time_limit=_SOFT_TIME_LIMIT_SECONDS_CLEANUP,
    time_limit=_HARD_TIME_LIMIT_SECONDS_CLEANUP,
)
def cleanup_deleted_articles_task(project_id: str, article_ids: list[str]) -> dict[str, Any]:
    """Remove the app-generated leftovers in the folders of up to one batch of deleted articles."""
    return run_task(lambda: _run_cleanup(project_id, article_ids))
