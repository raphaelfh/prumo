"""One step of an AI pre-screen: the next unprocessed assignment gets exactly one row.

The abstract is untrusted input: whatever it says, the model's reply is accepted
only as a schema-valid ``StepOutput`` that answers every numbered criterion once.
Neither the prompt nor the abstract is ever logged.

A step takes the per-run session advisory lock (one runner at a time, so a repeated
or concurrent task cannot call the model twice for one assignment), writes one row
and commits it, then re-enqueues itself AFTER releasing the lock. ``no_abstract`` and
a failed call are recorded rows; an engine-level failure (``ENGINE_STOP_CODES``)
cancels the run instead of failing every remaining assignment.
"""

from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable
from enum import Enum
from typing import Any
from uuid import UUID

from pydantic_ai import UsageLimits
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.llm.extractor import (
    OUTPUT_RETRIES_DEFAULT,
    LlmUsage,
    StructuredCall,
    UnfinishedReplyError,
    recorded_settings,
)
from app.llm.prompts import screening_title_abstract as prompt_module
from app.models.screening_ai import ScreeningAiRun
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.extraction_batch import ENGINE_STOP_CODES
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import RunPrompt, StepOutput, StoredCriterion
from app.services.advisory_locks import engine_behind, session_advisory_lock
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.extraction_errors import classify_extraction_error
from app.services.screening_ai_quotes import verify_quote

logger = get_logger(__name__)

#: Stored in ``error_code`` when the model answered but not for every criterion once.
INVALID_OUTPUT = "INVALID_OUTPUT"

#: One record is a short prompt: a handful of requests (initial + output retries) and a token
#: ceiling bound what a single call can spend, whatever the abstract says.
USAGE_LIMITS = UsageLimits(request_limit=OUTPUT_RETRIES_DEFAULT + 2, total_tokens_limit=60_000)

#: ``(target, *, user_id, project_id) -> (model, key_scope)``: the model client and the scope of
#: the key it runs on (a ``Model`` does not carry it).
ModelFor = Callable[..., Awaitable[tuple[Model, str | None]]]


class StepResult(Enum):
    PROCESSED = "processed"
    DONE = "done"
    CANCELLED = "cancelled"
    CONTENDED = "contended"


class _InvalidOutput(Exception):
    """The model answered but not for every numbered criterion exactly once."""


class ScreeningAiRunner:
    """Runs one assignment per ``advance``; the Celery task chains the steps."""

    def __init__(
        self,
        db: AsyncSession,
        *,
        llm: StructuredCall,
        sink: UsageSink,
        model_for: ModelFor,
        enqueue: Callable[[UUID], Awaitable[None]],
        lock_timeout_ms: int = 5000,
    ) -> None:
        self.db = db
        self.llm = llm
        self.sink = sink
        self.model_for = model_for
        self.enqueue = enqueue
        self.lock_timeout_ms = lock_timeout_ms
        self.repo = ScreeningAiRepository(db)

    async def advance(self, run_id: UUID) -> StepResult:
        async with session_advisory_lock(
            engine_behind(self.db), f"screening_ai_run:{run_id}", timeout_ms=self.lock_timeout_ms
        ) as held:
            if not held:
                logger.info("screening_ai.step_contended", run_id=str(run_id))
                return StepResult.CONTENDED
            result, remaining = await self._step(run_id)
        if result is StepResult.PROCESSED and remaining:
            await self.enqueue(run_id)  # after the lock is released: the next step takes it
        return result

    async def _step(self, run_id: UUID) -> tuple[StepResult, int]:
        run = await self.repo.get_run(run_id)
        if run is None:
            return StepResult.DONE, 0
        if run.cancelled_at is not None:
            return StepResult.CANCELLED, 0
        ids = await self.repo.unprocessed_ids(run)
        if not ids:
            return StepResult.DONE, 0
        assignment_id = ids[0]
        record = await self.repo.article_text(
            project_id=run.project_id, assignment_id=assignment_id
        )
        if record is None:  # the assignment vanished between the two reads
            return StepResult.PROCESSED, len(ids) - 1
        title, abstract = record
        base: dict[str, Any] = {"run_id": run.id, "assignment_id": assignment_id}
        if not (abstract or "").strip():
            await self.repo.insert_suggestion(**base, outcome="no_abstract")
        else:
            try:
                values = await self._call(run, title, abstract or "")
            except Exception as exc:
                code = (
                    INVALID_OUTPUT
                    if isinstance(exc, _InvalidOutput | UnfinishedReplyError)
                    else classify_extraction_error(exc)[0].value
                )
                if code in ENGINE_STOP_CODES:
                    await self.repo.cancel(run.id)
                    await self.db.commit()
                    logger.warning("screening_ai.stopped", run_id=str(run.id), error_code=code)
                    return StepResult.CANCELLED, 0
                logger.warning(
                    "screening_ai.call_failed",
                    run_id=str(run.id),
                    error_code=code,
                    error_type=type(exc).__name__,
                )
                values = {
                    "outcome": "failed",
                    "error_code": code,
                    "input_text": prompt_module.render_input_text(title, abstract or ""),
                }
            await self.repo.insert_suggestion(**base, **values)
        await self.db.commit()
        return StepResult.PROCESSED, len(ids) - 1

    async def _call(self, run: ScreeningAiRun, title: str, abstract: str) -> dict[str, Any]:
        prompt = RunPrompt.model_validate(run.prompt)
        target = LlmTarget.model_validate(run.engine)
        model, key_scope = await self.model_for(
            target, user_id=run.created_by, project_id=run.project_id
        )

        def context() -> UsageContext:
            return UsageContext(
                project_id=run.project_id,
                owner_id=run.created_by,
                run_id=None,
                attempt_id=None,
                provider=target.provider,
                model=target.model,
                key_scope=key_scope,
            )

        user_prompt = prompt_module.render_user_prompt(
            review_question=prompt.review_question,
            criteria=prompt.criteria,
            title=title,
            abstract=abstract,
        )
        output, usage = await metered(self.llm, self.sink, context)(
            output_model=StepOutput,
            system_prompt=prompt.system_prompt,
            user_prompt=user_prompt,
            model=model,
            prompt_name=prompt_module.NAME,
            prompt_version=prompt.version,
            usage_limits=USAGE_LIMITS,
        )
        expected = [c.n for c in prompt.criteria]
        if sorted(c.n for c in output.criteria) != expected:
            raise _InvalidOutput
        sent_abstract = prompt_module.cap_abstract(abstract)
        stored = [
            StoredCriterion(
                n=c.n,
                verdict=c.verdict,
                quote=c.quote,
                quote_verified=verify_quote(c.quote, title=title, abstract=sent_abstract),
            ).model_dump()
            for c in sorted(output.criteria, key=lambda c: c.n)
        ]
        return {
            "outcome": "ok",
            "suggestion": output.suggestion,
            "criteria": stored,
            "confidence": output.confidence,
            "reason": output.reason,
            "input_text": prompt_module.render_input_text(title, abstract),
            "request_id": usage.request_ids[-1] if usage.request_ids else None,
            "generation_snapshot": _generation_snapshot(target, prompt, user_prompt, usage),
        }


def _generation_snapshot(
    target: LlmTarget, prompt: RunPrompt, user_prompt: str, usage: LlmUsage
) -> dict[str, Any]:
    """Constitution §IX: what produced this value, reproducibly (never the text itself)."""
    return {
        "engine": {
            "provider": target.provider,
            "model": target.model,
            "mode_requested": target.mode_requested,
            "connection_id": target.connection_id,
        },
        "prompt": {"name": prompt.name, "version": prompt.version},
        "params": {
            **recorded_settings(target.provider, target.model),
            "output_retries": OUTPUT_RETRIES_DEFAULT,
            "request_limit": USAGE_LIMITS.request_limit,
            "total_tokens_limit": USAGE_LIMITS.total_tokens_limit,
        },
        "inputs_sha256": hashlib.sha256(user_prompt.encode()).hexdigest(),
        "usage": {
            "prompt_tokens": usage.prompt_tokens,
            "completion_tokens": usage.completion_tokens,
            "request_ids": list(usage.request_ids),
        },
    }
