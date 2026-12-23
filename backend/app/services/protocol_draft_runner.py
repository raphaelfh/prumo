"""One run of an AI protocol draft: claim, one model call, one write.

The claim is committed before anything else and succeeds once, so a second delivery of
the task finds nothing to do. The version, the filled fields and the draft's result are
one transaction, under the project row lock every protocol writer takes: only a field
that is empty there, and that nobody changed since the start, is written. A process that dies after the claim leaves an open
draft, which reads as stopped at its deadline; nobody runs it again.

A counted draft that ends before its request was made gives its use back, in the
transaction that closes it. From the moment the call begins the use stays taken.

The pasted text and the reply are private. An error can quote both, so a failure is
logged by its type and its code only.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from functools import partial
from typing import Any, cast
from uuid import UUID

import httpx
from pydantic import BaseModel
from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging import get_logger
from app.llm.extractor import (
    OUTPUT_RETRIES_DEFAULT,
    CallOptions,
    LlmUsage,
    StructuredCall,
    UsageLedgerWriteError,
    failed_usage,
    recorded_settings,
)
from app.llm.prompts import protocol_draft as prompt_module
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol import ProtocolFieldValue
from app.schemas.protocol_draft import DraftErrorCode
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.extraction_errors import classify_extraction_error
from app.services.llm_engine_service import viewer_is_manager
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_fields import (
    DraftSource,
    SkippedField,
    accepted_values,
    output_model,
)
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values, merged_columns
from app.services.protocol_history import field_is_empty
from app.services.protocol_page_service import LiveState, live_state
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from app.services.screening_ai_runner import ModelFor

logger = get_logger(__name__)

RUN_SECONDS = 300
LIMITS = UsageLimits(request_limit=3, total_tokens_limit=200_000)
# 20,000 covers the largest draft plus the thinking that counts in it. Every field is
# optional, so a reply cut in the middle would still parse: complete_only refuses it.
OPTIONS = CallOptions(
    max_output_tokens=20_000,
    timeout_seconds=240,
    private=True,
    sdk_retries=False,
    complete_only=True,
    effort=settings.PROTOCOL_DRAFT_EFFORT,
)

_ENGINE_PROBLEMS: tuple[DraftErrorCode, ...] = (
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
)
#: What a choice holds in a project where nobody made it, when that is not blank. For
#: ``review_type``: the column's default and that of ``create_project_with_member``.
_UNCHOSEN: Mapping[str, tuple[ProtocolFieldValue, ...]] = {
    "review_type": (None, "interventional", "other")
}


class _GivenUpError(Exception):
    """The draft may not be written, for the reason ``code`` names."""

    def __init__(self, code: DraftErrorCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class _Request:
    """The claimed draft as plain values: they outlive a rollback, the row does not."""

    draft_id: UUID
    project_id: UUID
    user_id: UUID
    source: DraftSource
    text: str
    engine: Mapping[str, Any]
    prompt: Mapping[str, Any]
    deployment_key: bool  # what the start promised: False, never the deployment's key
    seen_version: int  # the latest protocol version at the start


@dataclass(slots=True)
class _Trace:
    """What is known of the call so far, for the record of a success or a failure."""

    # Set just before the call: once it is, a request may have left.
    snapshot: Callable[[LlmUsage], dict[str, Any]] | None = None
    usage: LlmUsage | None = None  # set once it answered

    @property
    def calling(self) -> bool:
        return self.snapshot is not None and self.usage is None


async def run_protocol_draft(
    db: AsyncSession,
    draft_id: UUID,
    *,
    llm: StructuredCall,
    sink: UsageSink,
    model_for: ModelFor,
    run_seconds: float = RUN_SECONDS,
) -> None:
    """Run the draft if it is still waiting. Raises only when its end cannot be stored."""
    draft = await ProtocolDraftRepository(db).claim(draft_id, run_seconds)
    await db.commit()
    if draft is None:
        logger.info("protocol_draft.not_waiting", draft_id=str(draft_id))
        return
    request = _Request(
        draft_id=draft.id,
        project_id=draft.project_id,
        user_id=draft.created_by,
        source=cast("DraftSource", draft.source),
        text=draft.input_text,
        engine=draft.engine,
        prompt=draft.prompt,
        deployment_key=draft.deployment_key,
        seen_version=draft.seen_version,
    )
    trace = _Trace()
    try:
        output = await _ask(
            db, request, trace, llm=llm, sink=sink, model_for=model_for, run_seconds=run_seconds
        )
        values, skipped = accepted_values(request.source, request.text, output)
        filled = await _write(db, request, trace, values, skipped)
        await db.commit()
    except Exception as error:
        code, error_type, spent = _code_of(error, trace), type(error).__name__, _spent(error)
    else:
        logger.info(
            "protocol_draft.finished",
            draft_id=str(draft_id),
            filled=len(filled),
            skipped=len(skipped),
        )
        return
    # Outside the handler: an error raised here must not carry the first one along.
    await db.rollback()
    logger.warning(
        "protocol_draft.failed", draft_id=str(draft_id), error_code=code, error_type=error_type
    )
    closed = await ProtocolDraftRepository(db).finish(
        request.project_id,
        request.draft_id,
        outcome="failed",
        error_code=code,
        seen_version=await latest_version_number(db, request.project_id) or 0,
        snapshot=trace.snapshot(trace.usage or spent) if trace.snapshot else None,
    )
    if closed and trace.snapshot is None:
        # No request was made, and this draft can make none any more.
        await ProtocolDraftUseRepository(db).remove(request.draft_id)
    await db.commit()


async def _ask(
    db: AsyncSession,
    request: _Request,
    trace: _Trace,
    *,
    llm: StructuredCall,
    sink: UsageSink,
    model_for: ModelFor,
    run_seconds: float,
) -> BaseModel:
    """The one model call, made with no transaction open."""
    if not await viewer_is_manager(db, request.project_id, request.user_id):
        raise _GivenUpError("ACCESS_LOST")
    target = LlmTarget.model_validate(request.engine)
    model: Model
    model, key_scope = await model_for(
        target,
        user_id=request.user_id,
        project_id=request.project_id,
        deployment_key=request.deployment_key,
    )
    await db.commit()
    schema = output_model(request.source, prompt_module.FIELD_HINTS)
    user_prompt = prompt_module.render_user_prompt(request.text)
    context = UsageContext(
        project_id=request.project_id,
        owner_id=request.user_id,
        run_id=None,
        attempt_id=None,
        provider=target.provider,
        model=target.model,
        key_scope=key_scope,
    )
    trace.snapshot = partial(
        _generation_snapshot, target, request.prompt, schema, user_prompt, run_seconds
    )
    async with asyncio.timeout(run_seconds):
        output, trace.usage = await metered(llm, sink, lambda: context)(
            output_model=schema,
            system_prompt=request.prompt["system_prompt"],
            user_prompt=user_prompt,
            model=model,
            prompt_name=prompt_module.NAME,
            prompt_version=request.prompt["version"],
            usage_limits=LIMITS,
            options=OPTIONS,
        )
    return output


async def _write(
    db: AsyncSession,
    request: _Request,
    trace: _Trace,
    values: Mapping[str, ProtocolFieldValue],
    skipped: list[SkippedField],
) -> list[str]:
    """Write what is still empty and close the draft; the caller commits both at once."""
    drafts = ProtocolDraftRepository(db)

    async def write() -> list[str]:
        if await drafts.lock_open(request.draft_id) is None:
            raise _GivenUpError("STOPPED")
        if not await viewer_is_manager(db, request.project_id, request.user_id):
            raise _GivenUpError("ACCESS_LOST")
        state = await live_state(db, request.project_id)
        edits = _still_empty(state, values, request.seen_version)
        if edits:
            await write_project_columns(
                db, state.project, columns=merged_columns(state.snapshot, edits)
            )
        return list(edits)

    filled = await versioned_write(
        db,
        request.project_id,
        actor=VersionActor(user_id=request.user_id, origin="ai_draft"),
        write=write,
    )
    assert trace.snapshot is not None and trace.usage is not None  # the call answered
    await drafts.finish(
        request.project_id,
        request.draft_id,
        outcome="done" if filled else "nothing",
        seen_version=await latest_version_number(db, request.project_id) or 0,
        filled=filled,
        # Also the values a colleague's text kept out.
        result={"values": dict(values), "skipped": [asdict(item) for item in skipped]},
        snapshot=trace.snapshot(trace.usage),
    )
    return filled


def _still_empty(
    state: LiveState, values: Mapping[str, ProtocolFieldValue], seen_version: int
) -> dict[str, ProtocolFieldValue]:
    """The ``values`` whose field is empty in ``state`` and that would change it.

    A field changed after ``seen_version``, or outside the versions, is left as it is:
    somebody who emptied it meanwhile meant it to be empty.

    A choice can hold a value nobody chose, so it is empty only while nothing says
    somebody did: no version changed it, and a new project starts with that value.
    """
    current = field_values(state.snapshot)
    changed = {key for version in state.history for key in version.changed_fields}
    meanwhile = {
        key
        for version in state.history
        if version.number > seen_version
        for key in version.changed_fields
    }.union(state.stale)
    edits: dict[str, ProtocolFieldValue] = {}
    for field in PROTOCOL_FIELDS:
        stored = current[field.key]
        if field.key not in values or field.key in meanwhile or values[field.key] == stored:
            continue
        chosen = field.key in changed or stored not in _UNCHOSEN.get(field.key, ("",))
        if field_is_empty(field, stored, was_set=chosen):
            edits[field.key] = values[field.key]
    return edits


def _code_of(error: Exception, trace: _Trace) -> DraftErrorCode:
    if isinstance(error, _GivenUpError):
        return error.code
    if isinstance(error, (UnexpectedModelBehavior, UsageLimitExceeded)):
        return "INVALID_OUTPUT"
    if trace.calling and _timed_out(error):  # not a slow database before or after it
        return "TIMEOUT"
    code = classify_extraction_error(error)[0].value
    return next((problem for problem in _ENGINE_PROBLEMS if problem == code), "DRAFT_FAILED")


def _timed_out(error: Exception) -> bool:
    """The whole run ran out of time, or its request did: a provider's client wraps that
    one, and with the shorter limit it is the usual end of a slow engine."""
    cause: BaseException | None = error
    while cause is not None and not isinstance(cause, UsageLedgerWriteError):
        if isinstance(cause, (TimeoutError, httpx.TimeoutException)):
            return True
        cause = cause.__cause__
    return False


def _spent(error: Exception) -> LlmUsage:
    """What a failed call used; under ``asyncio.timeout`` the cause carries it."""
    usage = failed_usage(error)
    if usage == LlmUsage() and error.__cause__ is not None:
        return failed_usage(error.__cause__)
    return usage


def _generation_snapshot(
    target: LlmTarget,
    prompt: Mapping[str, Any],
    schema: type[BaseModel],
    user_prompt: str,
    run_seconds: float,
    usage: LlmUsage,
) -> dict[str, Any]:
    """Constitution §IX: what produced these values, reproducibly (never the text itself)."""
    canonical = json.dumps(schema.model_json_schema(), sort_keys=True, separators=(",", ":"))
    return {
        "engine": {
            "provider": target.provider,
            "model": target.model,
            "mode_requested": target.mode_requested,
            "connection_id": target.connection_id,
        },
        "prompt": {"name": prompt["name"], "version": prompt["version"]},
        "params": {
            **recorded_settings(target.provider, target.model, OPTIONS),
            "output_retries": OUTPUT_RETRIES_DEFAULT,
            "request_limit": LIMITS.request_limit,
            "total_tokens_limit": LIMITS.total_tokens_limit,
            "timeout_seconds": OPTIONS.timeout_seconds,
            "run_seconds": run_seconds,
        },
        "schema_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
        "inputs_sha256": hashlib.sha256(user_prompt.encode()).hexdigest(),
        "usage": {
            "prompt_tokens": usage.prompt_tokens,
            "completion_tokens": usage.completion_tokens,
            "request_ids": list(usage.request_ids),
        },
    }
