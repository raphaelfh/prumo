"""Storage sweep Celery task: remove one article's old, unregistered uploads.

A thin entry point over ``article_storage_sweep_service.sweep_unregistered_objects``,
which never raises: a storage or database error is logged there and the task ends.
No retry: the next registration for the article queues another sweep.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from app.worker._runner import run_task
from app.worker.celery_app import celery_app

_SOFT_TIME_LIMIT_SECONDS = 120
_HARD_TIME_LIMIT_SECONDS = 150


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
