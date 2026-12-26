"""The question step of a draft: one bounded call, and which candidates are usable.

:func:`ask_question` turns the call into an ending and the record of it. What a call of
a protocol draft records (:func:`call_record`), and how its failure is read, are here
for the draft's call too.

The reply schema bounds nothing: each candidate is checked alone afterwards, and a
wrongly typed value is read as left out, so one bad value never costs the rest of a
paid call. A validation error here would carry the author's text, so it hides it.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)
from pydantic_ai import UsageLimits
from pydantic_ai.models import Model

from app.core.config import settings
from app.llm.extractor import (
    OUTPUT_RETRIES_DEFAULT,
    CallOptions,
    LlmUsage,
    StructuredCall,
    UsageLedgerWriteError,
    failed_usage,
    recorded_settings,
)
from app.llm.prompts import protocol_question as prompt_module
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import (
    CANDIDATE_KEYWORDS,
    CandidateCondition,
    CandidateKeyword,
    ProtocolDraftCandidate,
)
from app.services.ai_usage_metering import UsageContext, UsageSink, metered

#: How long the call may take; its ledger row may take LEDGER_GRACE_SECONDS more.
QUESTION_SECONDS = 30
QUESTION_LIMITS = UsageLimits(request_limit=2, total_tokens_limit=30_000)
QUESTION_OPTIONS = CallOptions(
    max_output_tokens=6_000,
    timeout_seconds=QUESTION_SECONDS,
    private=True,
    sdk_retries=False,
    complete_only=True,
    effort=settings.PROTOCOL_DRAFT_EFFORT,
)

Ending = Literal["clear", "vague", "unusable", "failed", "timeout", "limit", "skipped"]

_OFFERED_MAX = 3
_OFFERED_MIN = 2

_CONDITION: TypeAdapter[str] = TypeAdapter(CandidateCondition)
_KEYWORD: TypeAdapter[str] = TypeAdapter(CandidateKeyword)


class RawCandidate(BaseModel):
    """One candidate as the model wrote it. A field it left out drops only this one."""

    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    question: str = ""
    review_type: str = ""
    choose_if: str = ""
    assumes: str = ""
    condition: str = ""
    keywords: list[str] = Field(default_factory=list)

    @field_validator("question", "review_type", "choose_if", "assumes", "condition", mode="before")
    @classmethod
    def _text_or_nothing(cls, value: Any) -> str:
        return value if isinstance(value, str) else ""

    @field_validator("keywords", mode="before")
    @classmethod
    def _the_words_among(cls, value: Any) -> list[str]:
        return [word for word in value if isinstance(word, str)] if isinstance(value, list) else []


class QuestionReply(BaseModel):
    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    # Strict: it decides the ending, so only a boolean says it.
    answerable: bool = Field(strict=True)
    candidates: list[RawCandidate] = Field(default_factory=list)

    @field_validator("candidates", mode="before")
    @classmethod
    def _the_objects_among(cls, value: Any) -> list[Any]:
        if not isinstance(value, list | tuple):
            return []
        return [item for item in value if isinstance(item, dict | RawCandidate)]


def _passes(adapter: TypeAdapter[str], value: str) -> str | None:
    try:
        return adapter.validate_python(value)
    except ValidationError:
        return None


def _checked(raw: RawCandidate) -> ProtocolDraftCandidate | None:
    """``raw`` as it may be offered; a bad condition or keyword goes alone."""
    keywords = [word for item in raw.keywords if (word := _passes(_KEYWORD, item))]
    try:
        return ProtocolDraftCandidate.model_validate(
            {
                "question": raw.question,
                "review_type": raw.review_type,
                "choose_if": raw.choose_if,
                "assumes": raw.assumes,
                "condition": _passes(_CONDITION, raw.condition) or "",
                "keywords": keywords[:CANDIDATE_KEYWORDS],
            }
        )
    except ValidationError:
        return None


def _same(question: str) -> str:
    """``question`` as two are compared: case and spaces aside."""
    return " ".join(question.split()).casefold()


def usable_candidates(
    reply: QuestionReply, *, without: str | None = None
) -> list[ProtocolDraftCandidate]:
    """The first three candidates that pass the checks, each question once, and never the
    question ``without``."""
    kept: dict[str, ProtocolDraftCandidate] = {}
    for raw in reply.candidates:
        if candidate := _checked(raw):
            kept.setdefault(_same(candidate.question), candidate)
    if without is not None:
        kept.pop(_same(without), None)
    return list(kept.values())[:_OFFERED_MAX]


def read_reply(
    reply: QuestionReply,
) -> tuple[Literal["clear", "vague", "unusable"], list[ProtocolDraftCandidate]]:
    """How the reply ends the step; candidates are offered only when the idea is vague."""
    if reply.answerable:
        return "clear", []
    return _offer(usable_candidates(reply))


def _offer(
    candidates: list[ProtocolDraftCandidate],
) -> tuple[Literal["vague", "unusable"], list[ProtocolDraftCandidate]]:
    if len(candidates) < _OFFERED_MIN:
        return "unusable", []
    return "vague", candidates


@dataclass(frozen=True, slots=True)
class Asked:
    """How the question step ended."""

    ending: Ending
    candidates: list[ProtocolDraftCandidate]  # empty unless vague
    record: dict[str, Any]  # what goes in protocol_drafts.question

    @classmethod
    def without_a_call(cls, ending: Ending) -> Asked:
        return cls(ending, [], {"ending": ending})


async def ask_question(
    *,
    text: str,
    target: LlmTarget,
    model: Model,
    context: UsageContext,
    llm: StructuredCall,
    sink: UsageSink,
    seconds: float,
    current: str | None = None,
) -> Asked:
    """Ask which question is meant, within ``seconds``; call it with no transaction open.

    ``current``: the question the protocol has now; then the reply is read as suggestions:
    others than that one, whatever it says of ``answerable``.

    Never raises an ``Exception``: it is an ending. A cancellation leaves it. The record
    holds neither the text nor an error's message, which can quote it.
    """
    if current is None:
        version, system = prompt_module.VERSION, prompt_module.system_prompt()
        user_prompt = prompt_module.render_user_prompt(text)
    else:
        version, system = prompt_module.SUGGEST_VERSION, prompt_module.suggest_system_prompt()
        user_prompt = prompt_module.render_suggest_prompt(text, current)
    prompt = {"name": prompt_module.NAME, "version": version, "system_prompt": system}
    ending: Ending
    candidates: list[ProtocolDraftCandidate] = []
    failure: dict[str, str] = {}
    try:
        async with asyncio.timeout(seconds):
            reply, usage = await metered(llm, sink, lambda: context)(
                output_model=QuestionReply,
                system_prompt=prompt["system_prompt"],
                user_prompt=user_prompt,
                model=model,
                prompt_name=prompt["name"],
                prompt_version=prompt["version"],
                usage_limits=QUESTION_LIMITS,
                options=QUESTION_OPTIONS,
            )
        ending, candidates = (
            read_reply(reply)
            if current is None
            else _offer(usable_candidates(reply, without=current))
        )
    except Exception as error:
        usage = spent_usage(error)
        ending = "timeout" if timed_out(error) else "failed"
        failure = {"error_type": type(error).__name__}
    record = call_record(
        target,
        prompt,
        QuestionReply,
        user_prompt,
        usage,
        options=QUESTION_OPTIONS,
        limits=QUESTION_LIMITS,
        run_seconds=seconds,
    )
    return Asked(
        ending,
        candidates,
        {
            "ending": ending,
            **record,
            "prompt": prompt,
            "candidates": [candidate.model_dump(mode="json") for candidate in candidates],
            **failure,
        },
    )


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
