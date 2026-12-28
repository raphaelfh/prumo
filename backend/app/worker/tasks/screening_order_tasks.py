"""The task that sorts one person's records, likely relevant first, and what asks for it."""

from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID

from celery import Task
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.worker import queue_health
from app.worker._runner import run_task
from app.worker.celery_app import celery_app

logger = get_logger(__name__)

# How long an answer waits for its kick. The publish has no limit of its own: a broker that
# answers the probe and then stalls would hold the answer for minutes.
_KICK_SECONDS = 2.0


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


def kick_sorting(project_id: UUID, person_id: UUID) -> None:
    """Enqueue a COMMITTED request. Never raises: a lost kick is asked for again later.

    Blocking, so async code calls it through ``asyncio.to_thread``; the probe comes first for
    the reason in ``duplicate_tasks.kick_duplicate_check``.
    """
    try:
        if not queue_health.is_queue_available():
            logger.error("screening_order.queue_unavailable", project_id=str(project_id))
            return
        sort_records_task.apply_async(args=(str(project_id), str(person_id)), retry=False)
    except Exception:
        logger.exception("screening_order.enqueue_failed", project_id=str(project_id))


async def sort_if_due(db: AsyncSession, project_id: UUID, person_id: UUID) -> None:
    """Ask, commit, kick, after an answer that is already committed.

    Never raises, and waits for the broker ``_KICK_SECONDS`` at most: an answer must neither
    fail nor hang because of its sorting. A kick given up may still arrive, and does no harm.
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
    if not must_kick:
        return
    try:
        async with asyncio.timeout(_KICK_SECONDS):
            await asyncio.to_thread(kick_sorting, project_id, person_id)
    except Exception:
        logger.exception("screening_order.kick_given_up", project_id=str(project_id))
