"""AI pre-screen step task (spec 2026-10-23 §6.2): one assignment per task, chained by re-enqueue."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from celery import Task
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.schemas.llm_target import LlmTarget
from app.worker._runner import run_task
from app.worker.celery_app import celery_app

logger = get_logger(__name__)


def _model_for(
    db: AsyncSession,
) -> Callable[..., Awaitable[tuple[Model, str | None]]]:
    """The runner's model seam: credentials resolved at execution time, never at start."""

    async def model_for(
        target: LlmTarget, *, user_id: UUID, project_id: UUID
    ) -> tuple[Model, str | None]:
        from app.llm.provider import build_model
        from app.services.engine_credentials import resolve_engine_credentials

        credentials = await resolve_engine_credentials(
            db, user_id=user_id, project_id=project_id, engine=target, allow_global_key=True
        )
        model = build_model(
            target.provider,
            target.model,
            api_key=credentials.api_key,
            base_url=credentials.base_url,
            output_mode=credentials.output_mode,
            allow_global_key=True,
        )
        return model, credentials.key_scope.value if credentials.key_scope else None

    return model_for


@celery_app.task(bind=True, max_retries=0)
def advance_screening_ai_run(self: Task[Any, Any], run_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.screening_ai_runner import ScreeningAiRunner
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            runner = ScreeningAiRunner(
                db,
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                model_for=_model_for(db),
                enqueue=kick_screening_ai_run,
            )
            await runner.advance(UUID(run_id))

    logger.info("screening_ai.advance", run_id=run_id, task_id=self.request.id)
    run_task(run)


def kick_screening_ai_run(run_id: UUID) -> None:
    """Enqueue one step of a COMMITTED run (the start endpoint, after its commit, and each step
    for the next). Never raises: a failed kick leaves the run reading stalled and the manager
    cancels and restarts it."""
    try:
        advance_screening_ai_run.delay(str(run_id))
    except Exception:
        logger.exception("screening_ai.enqueue_failed", run_id=str(run_id))


# ``rate_limit=None`` in the decorator cannot express "no rate limit" (``Task.bind()``
# replaces None with ``task_default_rate_limit``); a run chains one task per assignment,
# so the default would throttle it to 10 steps a minute. Cleared after binding, via
# ``setattr`` so vulture does not read it as a dead attribute (see extraction_batch_tasks).
setattr(advance_screening_ai_run, "rate_limit", None)  # noqa: B010
