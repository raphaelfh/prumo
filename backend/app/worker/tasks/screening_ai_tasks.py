"""AI pre-screen step task (spec 2026-10-23 §6.2): one assignment per task, chained by re-enqueue."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.publish import publish

logger = get_logger(__name__)


@celery_app.task(bind=True, max_retries=0)
def advance_screening_ai_run(self: Task[Any, Any], run_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.screening_ai_runner import ScreeningAiRunner
        from app.worker._model import model_for
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            runner = ScreeningAiRunner(
                db,
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                model_for=model_for(db),
                enqueue=kick_screening_ai_run,
            )
            await runner.advance(UUID(run_id))

    logger.info("screening_ai.advance", run_id=run_id, task_id=self.request.id)
    run_task(run)


async def kick_screening_ai_run(run_id: UUID) -> None:
    """Enqueue one step of a COMMITTED run (the start endpoint, after its commit, and each step
    for the next). Never raises: a failed kick leaves the run reading stalled and the manager
    cancels and restarts it."""
    try:
        await publish(advance_screening_ai_run, (str(run_id),))
    except Exception as exc:
        logger.error(
            "screening_ai.enqueue_failed", run_id=str(run_id), error_type=type(exc).__name__
        )


# ``rate_limit=None`` in the decorator cannot express "no rate limit" (``Task.bind()``
# replaces None with ``task_default_rate_limit``); a run chains one task per assignment,
# so the default would throttle it to 10 steps a minute. Cleared after binding, via
# ``setattr`` so vulture does not read it as a dead attribute (see extraction_batch_tasks).
setattr(advance_screening_ai_run, "rate_limit", None)  # noqa: B010
