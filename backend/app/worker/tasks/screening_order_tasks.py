"""The task that sorts one person's records, likely relevant first, and what asks for it."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task
from fastapi import BackgroundTasks
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.publish import publish

logger = get_logger(__name__)


# Its own rate: the default of 10 a minute would hold up a team.
@celery_app.task(bind=True, max_retries=0, time_limit=120, rate_limit="60/m", ignore_result=True)
def sort_records_task(self: Task[Any, Any], project_id: str, person_id: str) -> None:
    """Learn the person's order and store it. Never retried: the old order stays, and an
    answer asks again."""

    async def run() -> None:
        from app.services.screening_order_service import ScreeningOrderService
        from app.worker._session import worker_session

        async with worker_session() as db:
            try:
                await ScreeningOrderService(db).learn(UUID(project_id), UUID(person_id))
                await db.commit()
            except Exception:
                logger.exception(
                    "screening_order.failed", project_id=project_id, task_id=self.request.id
                )

    run_task(run)


async def kick_sorting(project_id: UUID, person_id: UUID) -> None:
    """Enqueue a COMMITTED request. Never raises: a lost kick is asked for again later."""
    try:
        await publish(sort_records_task, (str(project_id), str(person_id)))
    except Exception as exc:
        logger.error(
            "screening_order.enqueue_failed",
            project_id=str(project_id),
            error_type=type(exc).__name__,
        )


async def sort_if_due(
    db: AsyncSession, after: BackgroundTasks, project_id: UUID, person_id: UUID
) -> None:
    """Ask and commit, after an answer that is already committed; kick once it is sent.

    Never raises, and the kick is left to ``after``, which the server runs behind the response:
    an answer must neither fail nor wait because of its sorting. A kick given up may still
    arrive, and does no harm.
    """
    from app.services.screening_order_service import ScreeningOrderService

    try:
        must_kick = await ScreeningOrderService(db).ask_if_due(project_id, person_id)
        await db.commit()
    except Exception:
        logger.exception("screening_order.request_failed", project_id=str(project_id))
        try:
            await db.rollback()
        except Exception:
            logger.exception("screening_order.rollback_failed", project_id=str(project_id))
        return
    if must_kick:
        after.add_task(kick_sorting, project_id, person_id)
