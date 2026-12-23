"""The typed LLM call.

A fresh tools-free Agent is built per call: the output type changes per
template, and per-run output_type is incompatible with agent-level
validators in pydantic-ai v1. Agents are cheap objects; this also keeps
BYOK fully state-free.

How structured output travels (json_schema ``response_format``,
tool-calling or a prompted schema) is the MODEL's fact, not this module's:
``build_model`` pins the registry row's ``output_mode`` — or the custom
host's probed one — into the model profile's
``default_structured_output_mode``, and pydantic-ai resolves the bare
``output_type`` against it per request. Nothing here names a provider.

Callers should catch ``pydantic_ai.exceptions.AgentRunError`` — it covers
both ``UnexpectedModelBehavior`` (reask budget exhausted) and
``UsageLimitExceeded`` (request ceiling hit). Either carries the usage the
call consumed before raising (:func:`failed_usage`), and so does the
``CancelledError`` of a cancelled call; under ``asyncio.timeout`` it is the
``TimeoutError``'s ``__cause__``."""

import asyncio
from collections.abc import Callable, Sequence
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass, field
from typing import Any, Protocol, TypeVar

import logfire
from pydantic import BaseModel
from pydantic_ai import Agent, ModelMessage, ModelResponse, UsageLimits, capture_run_messages
from pydantic_ai.capabilities import Hooks
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.models import Model
from pydantic_ai.models.instrumented import InstrumentationSettings
from pydantic_ai.settings import ModelSettings

from app.core.config import ClaudeEffort
from app.llm.adapters import (
    effort_for,
    effort_settings,
    is_newer_claude,
    reply_tokens,
    sdk_retries_for,
    takes_temperature,
    timeout_for,
    with_sdk_retries,
)
from app.llm.catalog import ceiling_for, output_ceiling

OutputT = TypeVar("OutputT", bound=BaseModel)

# Reask ceiling: the initial request plus output retries, with headroom.
# Under BYOK the key is the user's — a runaway reask loop is their bill.
# Note: this caps the REQUESTS the agent makes per call, not tokens; per-request
# token spend is bounded by the model's context window and visible per-span in
# Logfire. It does not count what an SDK re-sends on its own: the OpenAI and
# Anthropic clients try a failed or timed-out request up to 3 times, unseen and
# possibly billed (CallOptions.sdk_retries turns that off; Google's sends once).
# LLM_TIMEOUT_SECONDS (below) bounds each HTTP attempt, so the worst-case
# wall-clock for one call is ~ request_limit × 3 × LLM_TIMEOUT_SECONDS. The newer
# Claude models get a longer attempt and one re-send (adapters.timeout_for).
DEFAULT_USAGE_LIMITS = UsageLimits(request_limit=5)

# Generation params — single source of truth so run provenance records the
# exact settings used (extraction_runs.results["provenance"].params). Keep these
# the ONLY definition; both the Agent config below and the provenance snapshot
# import them, so the recorded params can never drift from what was sent. The
# temperature is read through temperature_for: some models take none.
LLM_TEMPERATURE = 0.1
OUTPUT_RETRIES_DEFAULT = 2


def temperature_for(provider: str, model_name: str) -> float | None:
    """The temperature a call to this model sends; ``None`` when it takes none."""
    return LLM_TEMPERATURE if takes_temperature(provider, model_name) else None


@dataclass
class LlmUsage:
    """Token accounting for one or more model calls, plus the provider's id
    of every response received (every attempt, output-validator retries
    included) so a snapshot pass or a ledger row resolves to the provider's
    own records. Adding two usages sums the tokens and concatenates the ids
    in order."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    request_ids: list[str] = field(default_factory=list)

    @property
    def total_tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens

    def __add__(self, other: "LlmUsage") -> "LlmUsage":
        return LlmUsage(
            prompt_tokens=self.prompt_tokens + other.prompt_tokens,
            completion_tokens=self.completion_tokens + other.completion_tokens,
            request_ids=self.request_ids + other.request_ids,
        )


#: The attribute a raised call's consumed usage rides on (``failed_usage``).
_FAILED_USAGE_ATTR = "llm_usage"


def attach_failed_usage(exc: BaseException, usage: LlmUsage) -> None:
    """Record on ``exc`` what the call consumed before it raised, so the
    metering wrapper can bill a failed call with its real tokens and ids."""
    setattr(exc, _FAILED_USAGE_ATTR, usage)


def failed_usage(exc: BaseException) -> LlmUsage:
    """The usage a raised call consumed; zero when none was attached."""
    usage = getattr(exc, _FAILED_USAGE_ATTR, None)
    return usage if isinstance(usage, LlmUsage) else LlmUsage()


class UnfinishedReplyError(UnexpectedModelBehavior):
    """The provider answered, but the model did not finish: it refused, ran out of
    room, or stopped for a reason this code does not know. Carries the response so
    its tokens are billed; the message names no content."""

    def __init__(self, response: ModelResponse) -> None:
        super().__init__("The model stopped before its reply was complete.")
        self.response = response


#: The ways a reply can end that mean the model said all it meant to.
_FINISHED = frozenset({"stop", "tool_call"})


async def _refuse_unfinished(_ctx: Any, /, *, response: ModelResponse, **_request: Any) -> Any:
    """Runs before the reply is parsed: a tool call cut in the middle can still be
    valid (every field may be optional), and a refusal would be asked again."""
    raw = (response.provider_details or {}).get("finish_reason")
    if response.finish_reason not in _FINISHED and (response.finish_reason or raw):
        raise UnfinishedReplyError(response)
    return response


class UsageLedgerWriteError(Exception):
    """A model call answered but its usage-ledger row could not be written.

    Raised by the metering wrapper with the sink's error as ``__cause__``. The
    passes that degrade on a model failure (verify, the entailment judge)
    re-raise it: a lost ledger row fails the section, it never degrades it.
    """


def _usage_of(messages: Sequence[ModelMessage]) -> LlmUsage:
    """Tokens and response ids summed over every response in ``messages``."""
    responses = [m for m in messages if isinstance(m, ModelResponse)]
    return LlmUsage(
        prompt_tokens=sum(r.usage.input_tokens or 0 for r in responses),
        completion_tokens=sum(r.usage.output_tokens or 0 for r in responses),
        request_ids=[r.provider_response_id for r in responses if r.provider_response_id],
    )


@dataclass(frozen=True, slots=True)
class CallOptions:
    """What one call changes from the defaults; an unset field changes nothing."""

    max_output_tokens: int | None = None  # None: the model's default (adapters)
    timeout_seconds: float | None = None  # None: the model's own (adapters.timeout_for)
    private: bool = False  # no prompt, reply or error text in any span
    sdk_retries: bool = True  # False: the provider's SDK sends each request once
    # True: a reply the model did not finish fails the call. The newer Claude models
    # are always held to it.
    complete_only: bool = False
    effort: ClaudeEffort | None = None  # None: medium; only the newer Claude models take one


def recorded_settings(
    provider: str, model_name: str, options: CallOptions | None = None
) -> dict[str, float | int | str]:
    """What a call to this model sends with the prompt, as a generation snapshot records
    it: a setting the request leaves out is absent."""
    asked = options.max_output_tokens if options else None
    sent = {
        "temperature": temperature_for(provider, model_name),
        "effort": effort_for(provider, model_name, options.effort if options else None),
        "max_output_tokens": reply_tokens(provider, model_name)
        if asked is None
        else ceiling_for(provider, model_name, asked),
    }
    return {key: value for key, value in sent.items() if value is not None}


class StructuredCall(Protocol):
    """The typed LLM call as a seam.

    :func:`extract_structured` is the production adapter (pydantic-ai); tests
    pass a recorded fake (``tests/fakes/recorded_llm.py``). Every model call
    the AI-extraction pipeline makes — field extraction, entry identification,
    the verify pass, the entailment judge — goes through one of these, so a
    test swaps ONE seam to drive the whole pipeline.
    """

    async def __call__(
        self,
        *,
        output_model: type[OutputT],
        system_prompt: str,
        user_prompt: str,
        model: Model,
        prompt_name: str,
        prompt_version: str,
        validators: Sequence[Callable[..., Any]] = (),
        output_retries: int = ...,
        usage_limits: UsageLimits | None = None,
        options: CallOptions | None = None,
    ) -> tuple[OutputT, LlmUsage]: ...


async def extract_structured(
    *,
    output_model: type[OutputT],
    system_prompt: str,
    user_prompt: str,
    model: Model,
    prompt_name: str,
    prompt_version: str,
    validators: Sequence[Callable[..., Any]] = (),
    output_retries: int = OUTPUT_RETRIES_DEFAULT,
    usage_limits: UsageLimits | None = None,
    options: CallOptions | None = None,
) -> tuple[OutputT, LlmUsage]:
    options = options or CallOptions()
    model_settings: ModelSettings = {
        "timeout": timeout_for(model.system, model.model_name),
        **effort_settings(model.system, model.model_name, options.effort),
    }
    temperature = temperature_for(model.system, model.model_name)
    if temperature is not None:
        model_settings["temperature"] = temperature
    if options.timeout_seconds is not None:
        model_settings["timeout"] = options.timeout_seconds
    if options.max_output_tokens is not None:
        ceiling = output_ceiling(model, options.max_output_tokens)
        if ceiling is not None:
            model_settings["max_tokens"] = ceiling
    resends = sdk_retries_for(model.system, model.model_name) if options.sdk_retries else 0
    agent: Agent[None, OutputT] = Agent(
        model if resends is None else with_sdk_retries(model, resends),
        output_type=output_model,
        instructions=system_prompt,
        retries={"output": output_retries},
        model_settings=model_settings,
        capabilities=[Hooks(after_model_request=_refuse_unfinished)]
        if options.complete_only or is_newer_claude(model.system, model.model_name)
        else None,
    )
    for validator in validators:
        agent.output_validator(validator)
    span: AbstractContextManager[object]
    if options.private:
        # The agent's own spans keep their shape without any content. The span
        # below is left out: it records the raised exception with its cause
        # chain, which can quote the prompt or the reply.
        agent.instrument = InstrumentationSettings(include_content=False)
        span = nullcontext()
    else:
        span = logfire.span(
            "llm_extraction",
            **{"prompt.name": prompt_name, "prompt.version": prompt_version},
        )
    with span, capture_run_messages() as messages:
        try:
            result = await agent.run(user_prompt, usage_limits=usage_limits or DEFAULT_USAGE_LIMITS)
        except (Exception, asyncio.CancelledError) as exc:
            # Every attempt the provider answered before the raise (reask
            # budget, request ceiling, cancellation) is billed: metering
            # records it.
            answered = list(messages)
            if isinstance(exc, UnfinishedReplyError):
                answered.append(exc.response)  # refused before it joined the history
            attach_failed_usage(exc, _usage_of(answered))
            raise
    return result.output, LlmUsage(
        prompt_tokens=result.usage.input_tokens or 0,
        completion_tokens=result.usage.output_tokens or 0,
        request_ids=_usage_of(result.all_messages()).request_ids,
    )
