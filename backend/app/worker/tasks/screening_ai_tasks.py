"""The AI's reading, one record per task, and what it decides alone, one batch per task; both
chained by re-enqueue."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.publish import publish

logger = get_logger(__name__)


@celery_app.task(bind=True, max_retries=0, time_limit=600)
def advance_ai_reading(self: Task[Any, Any], run_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.screening_ai_runner import AiReadingRunner
        from app.worker._model import model_for
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            runner = AiReadingRunner(
                db,
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                model_for=model_for(db, allow_global_key=False),
                enqueue=kick_ai_reading,
            )
            await runner.advance(UUID(run_id))

    logger.info("screening_ai.advance", run_id=run_id, task_id=self.request.id)
    run_task(run)


async def kick_ai_reading(run_id: UUID) -> None:
    """Enqueue one step of a COMMITTED run. Never raises: after a lost kick the reading shows
    as stopped, and a manager presses Continue."""
    try:
        await publish(advance_ai_reading, (str(run_id),))
    except Exception as exc:
        logger.error(
            "screening_ai.enqueue_failed", run_id=str(run_id), error_type=type(exc).__name__
        )


@celery_app.task(bind=True, max_retries=0, time_limit=600)
def decide_ai_only(self: Task[Any, Any], project_id: str) -> None:
    async def run() -> None:
        from app.services.screening_ai_decisions import decide_batch
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            more = await decide_batch(db, UUID(project_id))
            await db.commit()
        if more:
            await kick_ai_decisions(UUID(project_id))

    logger.info("screening_ai.decide", project_id=project_id, task_id=self.request.id)
    run_task(run)


async def kick_ai_decisions(project_id: UUID) -> None:
    """Enqueue one batch after a COMMITTED acceptance. Never raises: after a lost kick the
    decisions show as stalled, and a manager presses Continue."""
    try:
        await publish(decide_ai_only, (str(project_id),))
    except Exception as exc:
        logger.error(
            "screening_ai.decide_enqueue_failed",
            project_id=str(project_id),
            error_type=type(exc).__name__,
        )


# ``rate_limit=None`` in the decorator cannot express "no rate limit" (``Task.bind()``
# replaces None with ``task_default_rate_limit``); a run chains one task per record, so the
# default would throttle it to 10 steps a minute. Cleared after binding, via ``setattr`` so
# vulture does not read it as a dead attribute (see extraction_batch_tasks).
setattr(advance_ai_reading, "rate_limit", None)  # noqa: B010
setattr(decide_ai_only, "rate_limit", None)  # noqa: B010
