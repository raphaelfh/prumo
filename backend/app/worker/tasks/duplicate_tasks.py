"""The duplicate check task (one per project at a time) and what asks for it."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app

logger = get_logger(__name__)


@celery_app.task(bind=True, max_retries=0, time_limit=600)
def check_duplicates_task(self: Task[Any, Any], project_id: str) -> None:
    """Run the requested check. Never retried: a failure reads ``failed`` and a manager asks again."""

    async def run() -> bool:
        from app.services.duplicate_check_service import DuplicateCheckService
        from app.worker._session import worker_session

        async with worker_session() as db:
            service = DuplicateCheckService(db)
            try:
                return await service.run(UUID(project_id))
            except Exception:
                logger.exception(
                    "duplicate_check.failed", project_id=project_id, task_id=self.request.id
                )
            await db.rollback()
            await service.fail(UUID(project_id))
            await db.commit()
            return False

    if run_task(run):
        kick_duplicate_check(UUID(project_id))


def kick_duplicate_check(project_id: UUID) -> None:
    """Enqueue a COMMITTED request. Never raises: a lost kick reads ``failed`` after a while."""
    try:
        check_duplicates_task.delay(str(project_id))
    except Exception:
        logger.exception("duplicate_check.enqueue_failed", project_id=str(project_id))


async def request_check_after_import(db: AsyncSession, project_id: UUID) -> None:
    """Request, commit, kick, for an import whose records are already committed.

    Never raises: the import must not fail, or run again, because of its check.
    """
    from app.services.duplicate_check_service import DuplicateCheckService

    try:
        must_kick = await DuplicateCheckService(db).request(project_id)
        await db.commit()
    except Exception:
        logger.exception("duplicate_check.request_failed", project_id=str(project_id))
        try:
            await db.rollback()
        except Exception:
            logger.exception("duplicate_check.rollback_failed", project_id=str(project_id))
        return
    if must_kick:
        kick_duplicate_check(project_id)
