"""Suggested key terms: one task per run, never retried.

An error can quote the protocol or a record. So nothing leaves the task: ``LoggedTask`` and
the tracing both record the error of a failed one.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task

from app.core.logging import get_logger
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.publish import publish

logger = get_logger(__name__)

#: Above ``RUN_SECONDS`` (200), below the claimed run's deadline (230): a killed run is
#: over before anybody reads it as stopped.
_TIME_LIMIT_SECONDS = 215


@celery_app.task(bind=True, max_retries=0, time_limit=_TIME_LIMIT_SECONDS)
def run_screening_terms_task(self: Task[Any, Any], run_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.screening_term_runner import run_term_suggestions
        from app.worker._model import model_for
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            await run_term_suggestions(
                db,
                UUID(run_id),
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                # The deployment's key never pays for a suggestion.
                model_for=model_for(db, allow_global_key=False),
            )

    logger.info("screening_terms.run", run_id=run_id, task_id=self.request.id)
    try:
        run_task(run)
    except Exception as error:
        # The run stays open and reads as stopped at its deadline.
        logger.error("screening_terms.task_failed", run_id=run_id, error_type=type(error).__name__)


async def kick_screening_terms(run_id: UUID) -> bool:
    """Enqueue a COMMITTED run. Never raises. ``False``: it was not seen to be queued, though a
    message that was given up may still arrive; a worker leaves a closed run alone."""
    try:
        await publish(run_screening_terms_task, (str(run_id),))
    except Exception as error:
        logger.error(
            "screening_terms.enqueue_failed", run_id=str(run_id), error_type=type(error).__name__
        )
        return False
    return True
