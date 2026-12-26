"""What every AI job records of its call, and how its failure is read."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from typing import Any, Literal

import httpx
from pydantic import BaseModel
from pydantic_ai import UsageLimits

from app.llm.extractor import (
    OUTPUT_RETRIES_DEFAULT,
    CallOptions,
    LlmUsage,
    UsageLedgerWriteError,
    failed_usage,
    recorded_settings,
)
from app.schemas.llm_target import LlmTarget
from app.services.extraction_errors import classify_extraction_error
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError

#: What a job says when it is the engine that cannot run it.
EngineFailure = Literal["MISSING_API_KEY", "ENGINE_RETIRED", "LLM_ENDPOINT_UNAVAILABLE"]

_ENGINE_FAILURES: tuple[EngineFailure, ...] = (
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
)


def engine_failure(error: Exception) -> EngineFailure | None:
    """The engine problem that ended a job, or ``None`` when the failure is another."""
    code = classify_extraction_error(error)[0].value
    return next((failure for failure in _ENGINE_FAILURES if failure == code), None)


def engine_problem(
    error: MissingCredentialError | EngineRetiredError | ConnectionUnavailableError,
) -> EngineFailure | Literal["OWN_ENGINE_RETIRED"]:
    """Why a job cannot start now. ``OWN_ENGINE_RETIRED``: the caller's own choice is
    gone, not the project's."""
    if isinstance(error, MissingCredentialError):
        return "MISSING_API_KEY"
    if isinstance(error, EngineRetiredError):
        return "OWN_ENGINE_RETIRED" if error.own else "ENGINE_RETIRED"
    return "LLM_ENDPOINT_UNAVAILABLE"


def timed_out(error: Exception) -> bool:
    """The whole call ran out of time, or its request did: a provider's client wraps that
    one, and with the shorter limit it is the usual end of a slow engine."""
    cause: BaseException | None = error
    while cause is not None and not isinstance(cause, UsageLedgerWriteError):
        if isinstance(cause, (TimeoutError, httpx.TimeoutException)):
            return True
        cause = cause.__cause__
    return False


def spent_usage(error: Exception) -> LlmUsage:
    """What a failed call used; under ``asyncio.timeout`` the cause carries it."""
    usage = failed_usage(error)
    if usage == LlmUsage() and error.__cause__ is not None:
        return failed_usage(error.__cause__)
    return usage


def call_record(
    target: LlmTarget,
    prompt: Mapping[str, Any],
    schema: type[BaseModel],
    user_prompt: str,
    usage: LlmUsage,
    *,
    options: CallOptions,
    limits: UsageLimits,
    run_seconds: float,
) -> dict[str, Any]:
    """Constitution §IX: what produced a reply, reproducibly (never the text itself)."""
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
            **recorded_settings(target.provider, target.model, options),
            "output_retries": OUTPUT_RETRIES_DEFAULT,
            "request_limit": limits.request_limit,
            "total_tokens_limit": limits.total_tokens_limit,
            "timeout_seconds": options.timeout_seconds,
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
