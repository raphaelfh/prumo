"""One step of the AI's reading: the next record of a run gets exactly one row.

Before each call it asks again whether it may be made: the consent is open, the AI is on in the
choice in force, the person still manages the project, the limit is not met, the AI would be asked
the same as when the person consented, and the key is the one they consented to, never the
deployment's. A step holds the run's own lock, so a second kick finds a runner and leaves; it
holds no transaction and no lock on the project while the model answers. When a run has nothing
left, the next one is made (``queue_reading``) until there is nothing to read.

The record is untrusted text: a reply is accepted only as a ``MatchOutput`` that answers every
criterion once, and its quotes are looked up in the text. Neither the record, the prompt, the
result nor an error's message is ever logged.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import Enum
from typing import Any
from uuid import UUID

from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.models import Model
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.integrity import violates_constraint
from app.core.logging import get_logger
from app.llm.extractor import CallOptions, LlmUsage, StructuredCall
from app.llm.prompts import screening_match as prompt
from app.models.screening_ai import ScreeningAiConsent, ScreeningAiRun
from app.repositories.screening_ai_repository import ConsentEnd, ScreeningAiRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_match import MatchOutput, MatchRecord
from app.services.advisory_locks import engine_behind, only_runner
from app.services.ai_job import call_record, engine_failure, spent_usage, timed_out
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.extraction_errors import classify_extraction_error
from app.services.llm_connection_service import MissingCredentialError
from app.services.screening_ai_checks import (
    InvalidFindingsError,
    checked_findings,
    input_hash,
    scores_of,
)
from app.services.screening_ai_reading import Asked, asked_now, queue_reading
from app.services.screening_policy import load_policy
from app.services.screening_settings import screening_roles

logger = get_logger(__name__)

#: Stored in ``error_code`` when the reply cannot be used, and when the model took too long.
INVALID_OUTPUT, TIMEOUT = "INVALID_OUTPUT", "TIMEOUT"
#: After so many failed calls one after the other the run waits for Continue: a provider that
#: is down would use up the limit in minutes.
FAILURES_IN_A_ROW = 5

#: The whole call, a second request included.
CALL_SECONDS = 150
LIMITS = UsageLimits(request_limit=2, total_tokens_limit=60_000)
OPTIONS = CallOptions(
    max_output_tokens=16_000,
    timeout_seconds=90,
    private=True,
    sdk_retries=False,
    complete_only=True,
    effort=prompt.EFFORT,
)
#: The provider refuses the key, its credit or the model: no other record would do better.
_REFUSED = frozenset({401, 402, 403, 404, 410})
#: ``KeyScope`` of the key a call runs on, for each owner a consent can name.
_SCOPE = {"user": "user_byok", "project": "project_shared"}

#: ``(target, *, user_id, project_id) -> (model, key_scope)``: the model client and the scope of
#: the key it runs on (a ``Model`` does not carry it).
ModelFor = Callable[..., Awaitable[tuple[Model, str | None]]]


class StepResult(Enum):
    PROCESSED = "processed"
    DONE = "done"
    STOPPED = "stopped"
    CONTENDED = "contended"


class _KeyLostError(Exception):
    """The engine would run on another key than the one consented to."""


@dataclass(frozen=True, slots=True)
class _Next:
    """The record to read and everything its call needs, as plain values: they outlive a
    rollback, the rows do not."""

    run_id: UUID
    project_id: UUID
    person_id: UUID
    consent_id: UUID
    key_owner: str
    target: LlmTarget
    asked: Asked
    assignment_id: UUID
    record: MatchRecord

    @property
    def user_prompt(self) -> str:
        return prompt.render_user_prompt(
            question=self.asked.question, criteria=self.asked.criteria, record=self.record
        )


def _generation_snapshot(
    target: LlmTarget, user_prompt: str, usage: LlmUsage, key_scope: str | None
) -> dict[str, Any]:
    """Constitution §IX: what produced the result, and none of the texts."""
    record = call_record(
        target,
        {"name": prompt.NAME, "version": prompt.VERSION},
        MatchOutput,
        user_prompt,
        usage,
        options=OPTIONS,
        limits=LIMITS,
        run_seconds=CALL_SECONDS,
    )
    return {**record, "key_scope": key_scope}


class AiReadingRunner:
    """Reads one record per ``advance``; the Celery task chains the steps."""

    def __init__(
        self,
        db: AsyncSession,
        *,
        llm: StructuredCall,
        sink: UsageSink,
        model_for: ModelFor,
        enqueue: Callable[[UUID], Awaitable[None]],
    ) -> None:
        self.db = db
        self.llm = llm
        self.sink = sink
        self.model_for = model_for
        self.enqueue = enqueue
        self.repo = ScreeningAiRepository(db)

    async def advance(self, run_id: UUID) -> StepResult:
        async with only_runner(engine_behind(self.db), f"screening_ai_run:{run_id}") as alone:
            if not alone:
                logger.info("screening_ai.step_contended", run_id=str(run_id))
                return StepResult.CONTENDED
            result, next_run = await self._step(run_id)
        if next_run is not None:
            await self.enqueue(next_run)  # after the lock is released: the next step takes it
        return result

    async def _step(self, run_id: UUID) -> tuple[StepResult, UUID | None]:
        """What became of the step, and the run to go on with."""
        run = await self.repo.get_run(run_id)
        if run is None or run.consent_id is None:
            return StepResult.DONE, None
        project_id = run.project_id
        if run.cancelled_at is not None:
            return StepResult.STOPPED, None
        assignment_id = await self.repo.next_unread(run)
        if assignment_id is None:
            following = await queue_reading(self.db, project_id)
            await self.db.commit()
            return StepResult.DONE, following
        consent = await self.repo.get_consent(run.consent_id)
        asked = await self._still_allowed(run, consent) if consent is not None else None
        if consent is None or asked is None:
            await self.db.commit()
            return StepResult.STOPPED, None
        record = await self.repo.record(project_id=project_id, assignment_id=assignment_id)
        if record is None:  # it went away between the two reads
            await self.db.commit()
            return StepResult.PROCESSED, run_id
        reading = _Next(
            run_id=run_id,
            project_id=project_id,
            person_id=consent.created_by,
            consent_id=consent.id,
            key_owner=consent.key_owner,
            target=LlmTarget.model_validate(consent.engine),
            asked=asked,
            assignment_id=assignment_id,
            record=record,
        )
        if not (record.abstract or "").strip():
            await self._store(reading, {"outcome": "no_abstract"})
            return StepResult.PROCESSED, run_id
        return await self._read(reading)

    async def _still_allowed(
        self, run: ScreeningAiRun, consent: ScreeningAiConsent
    ) -> Asked | None:
        """What the model is asked, when this call may be made. Else the run ends here, and
        with the choice or the person's role the consent."""
        if consent.ended_at is None:
            roles = await screening_roles(self.db, run.project_id, consent.created_by)
            policy = await load_policy(self.db, run.project_id)
            if not policy.title_abstract.ai_match:
                await self._end(consent.id, "turned_off")
            elif roles.can_manage:
                asked = await asked_now(self.db, run.project_id)
                same = asked is not None and run.identity == asked.identity(
                    LlmTarget.model_validate(consent.engine)
                )
                if same and await self.repo.calls_made(consent.id) < consent.record_limit:
                    return asked
            else:
                await self._end(consent.id, "not_manager")
        await self.repo.cancel(run.id)
        logger.info("screening_ai.stopped", run_id=str(run.id))
        return None

    async def _read(self, reading: _Next) -> tuple[StepResult, UUID | None]:
        """One call and its row. The consent ends when its key does not answer for it."""
        key_scope: str | None = None
        try:
            model, key_scope = await self.model_for(
                reading.target, user_id=reading.person_id, project_id=reading.project_id
            )
            if key_scope != _SCOPE[reading.key_owner]:
                raise _KeyLostError
            await self.db.commit()  # nothing stays open while the model answers
            values = await self._call(reading, model, key_scope)
        except Exception as error:
            lost = _key_lost(error)
            code, error_type = _code_of(error), type(error).__name__
            snapshot = _generation_snapshot(
                reading.target, reading.user_prompt, spent_usage(error), key_scope
            )
        else:
            await self._store(reading, values)
            return StepResult.PROCESSED, reading.run_id
        # Outside the handler: an error raised here must not carry the first one along.
        await self.db.rollback()
        logger.warning(
            "screening_ai.call_failed",
            run_id=str(reading.run_id),
            error_code=code,
            error_type=error_type,
        )
        if lost:
            await self._end(reading.consent_id, "key_lost")
            await self.db.commit()
            return StepResult.STOPPED, None
        await self._store(
            reading,
            {
                "outcome": "failed",
                "error_code": code,
                "input_text": _sent_text(reading.record),
                "generation_snapshot": snapshot,
            },
        )
        failed = await self.repo.failures_in_a_row(reading.run_id)
        paused = failed > 0 and failed % FAILURES_IN_A_ROW == 0
        return StepResult.PROCESSED, None if paused else reading.run_id

    async def _call(self, reading: _Next, model: Model, key_scope: str | None) -> dict[str, Any]:
        context = UsageContext(
            project_id=reading.project_id,
            owner_id=reading.person_id,
            run_id=None,
            attempt_id=None,
            provider=reading.target.provider,
            model=reading.target.model,
            key_scope=key_scope,
        )
        async with asyncio.timeout(CALL_SECONDS):
            output, usage = await metered(self.llm, self.sink, lambda: context)(
                output_model=MatchOutput,
                system_prompt=prompt.SYSTEM_PROMPT,
                user_prompt=reading.user_prompt,
                model=model,
                prompt_name=prompt.NAME,
                prompt_version=prompt.VERSION,
                usage_limits=LIMITS,
                options=OPTIONS,
            )
        criteria = reading.asked.criteria
        findings = checked_findings(output, criteria=criteria, record=reading.record)
        scores = scores_of(output, findings, criteria)
        return {
            "outcome": "read",
            "criteria": [finding.model_dump() for finding in findings],
            "reason": output.sentence,
            "side": output.side,
            "match": scores.match,
            "input_text": _sent_text(reading.record),
            "request_id": usage.request_ids[-1] if usage.request_ids else None,
            "generation_snapshot": _generation_snapshot(
                reading.target, reading.user_prompt, usage, key_scope
            )
            | {"scores": scores.model_dump()},
        }

    async def _store(self, reading: _Next, values: dict[str, Any]) -> None:
        """The record's row, committed. A record or project deleted meanwhile needs none."""
        try:
            await self.repo.insert_suggestion(
                run_id=reading.run_id,
                assignment_id=reading.assignment_id,
                input_hash=input_hash(reading.record),
                **values,
            )
            await self.db.commit()
        except IntegrityError as error:
            await self.db.rollback()
            if not any(violates_constraint(error, name) for name in _DELETED):
                raise

    async def _end(self, consent_id: UUID, why: ConsentEnd) -> None:
        await self.repo.end_consent(consent_id, why)
        logger.warning("screening_ai.consent_ended", consent_id=str(consent_id), why=why)


_DELETED = (
    "screening_ai_suggestions_assignment_id_fkey",
    "screening_ai_suggestions_run_id_fkey",
)


def _sent_text(record: MatchRecord) -> str:
    return "\n".join(f"{part.label}{part.value}" for part in prompt.sent_parts(record))


def _key_lost(error: Exception) -> bool:
    if isinstance(error, ModelHTTPError):
        return error.status_code in _REFUSED
    return (
        isinstance(error, (_KeyLostError, MissingCredentialError))
        or engine_failure(error) is not None
    )


def _code_of(error: Exception) -> str:
    if isinstance(error, (InvalidFindingsError, UnexpectedModelBehavior, UsageLimitExceeded)):
        return INVALID_OUTPUT
    if timed_out(error):
        return TIMEOUT
    return classify_extraction_error(error)[0].value
