"""The AI draft of a protocol: one task per draft, never retried.

The draft holds a private text, and an error can quote it. So nothing leaves the task:
``LoggedTask`` and the tracing both record the error of a failed one.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from celery import Task

from app.core.logging import get_logger
from app.services.protocol_draft_engine import draft_model_for
from app.worker._runner import run_task
from app.worker.celery_app import celery_app
from app.worker.publish import publish

logger = get_logger(__name__)

#: Above ``RUN_SECONDS`` (300), below the claimed draft's deadline (330): a killed run
#: is over before anybody reads the draft as stopped.
_TIME_LIMIT_SECONDS = 325


@celery_app.task(bind=True, max_retries=0, time_limit=_TIME_LIMIT_SECONDS)
def run_protocol_draft_task(self: Task[Any, Any], draft_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.protocol_draft_runner import run_protocol_draft
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            await run_protocol_draft(
                db,
                UUID(draft_id),
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                model_for=draft_model_for(db),
            )

    logger.info("protocol_draft.run", draft_id=draft_id, task_id=self.request.id)
    try:
        run_task(run)
    except Exception as error:
        # The draft stays open and reads as stopped at its deadline.
        logger.error(
            "protocol_draft.task_failed", draft_id=draft_id, error_type=type(error).__name__
        )


async def kick_protocol_draft(draft_id: UUID) -> bool:
    """Enqueue a COMMITTED draft. Never raises. ``False``: it was not seen to be queued, though a
    message that was given up may still arrive; a worker leaves a closed draft alone."""
    try:
        await publish(run_protocol_draft_task, (str(draft_id),))
    except Exception as error:
        logger.error(
            "protocol_draft.enqueue_failed",
            draft_id=str(draft_id),
            error_type=type(error).__name__,
        )
        return False
    return True
