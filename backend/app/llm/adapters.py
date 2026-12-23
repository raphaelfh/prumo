"""Per-provider adapters the registry rows point at (§1).

Two callables per provider, both referenced from its :class:`ProviderSpec`
in ``app.llm.registry`` so that adding a provider is one row there plus
its adapters here, and nothing else learns the provider's name:

* ``build(model_name, api_key, base_url, output_mode) -> Model`` — the
  pydantic-ai model instance for already-resolved credentials. The key is
  always a string by the time it arrives (``build_model`` resolves the
  global fallback for hosted providers and the ``"no-key-required"``
  placeholder for a keyless host); hosted providers ignore ``base_url``.
  The resolved ``output_mode`` is written into the model profile's
  ``default_structured_output_mode`` — the one place pydantic-ai reads how
  structured output travels for this model — so the extractor needs no
  provider knowledge of its own.
* ``probe(client, api_key) -> Outcome`` — one cheap authenticated call
  per HOSTED provider (§4 verify). A transport smoke test, never a quality
  gate: 200 and 429 are ``ok`` (a rate-limited key is a real key), 401/403
  (400 for Google) are ``unauthorized``, anything else is ``http_<status>``.
  The key travels in a header — httpx embeds the URL in transport-error
  text, so a query-string key would leak into logs. A host-bearing
  provider has no key probe: its connections run the endpoint ladder
  (``app.services.llm_endpoint_probe``) instead.

pydantic-ai imports are lazy inside each builder: a provider's SDK is only
loaded on its own path, and the registry (imported by the ORM model for
its CHECK literals) stays light.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import TYPE_CHECKING, Any, Literal, cast
from urllib.parse import urlsplit

from app.core.config import ClaudeEffort, settings

if TYPE_CHECKING:
    import httpx
    from pydantic_ai.models import Model
    from pydantic_ai.providers import Provider
    from pydantic_ai.settings import ModelSettings

OutputMode = Literal["native", "tool", "prompted"]
Outcome = tuple[Literal["ok", "failed"], str | None]

_TIMEOUT_S = 10.0


def _pinned(
    model_cls: Callable[..., Model],
    provider: Provider[Any],
    model_name: str,
    output_mode: OutputMode,
    *,
    settings: ModelSettings | None = None,
    **profile_facts: Any,
) -> Model:
    """``model_cls`` on ``provider`` with the output mode (and any
    ``profile_facts`` the library does not know yet) pinned into the provider's
    own profile — ``replace`` keeps the provider-specific subclass (its
    JSON-schema transformer, reasoning flags) intact. ``settings`` go with every
    request this model sends."""
    from pydantic_ai.profiles import DEFAULT_PROFILE

    base = provider.model_profile(model_name) or DEFAULT_PROFILE
    profile = replace(base, default_structured_output_mode=output_mode, **profile_facts)
    return model_cls(model_name, provider=provider, profile=profile, settings=settings)


def build_openai(
    model_name: str, api_key: str, base_url: str | None, output_mode: OutputMode
) -> Model:
    """OpenAI itself (``base_url`` None) and any OpenAI-compatible host. For
    a host, ``output_mode`` is what the endpoint probe measured on this
    connection (``build_model`` passes it in), never a guess from the host
    name — the same ``ollama.com`` URL can serve both."""
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.providers.openai import OpenAIProvider

    provider = OpenAIProvider(api_key=api_key, base_url=base_url)
    return _pinned(OpenAIChatModel, provider, model_name, output_mode)


def is_custom_host(model: Model) -> bool:
    """Whether ``model`` answers from a host of the user's own: the OpenAI
    client pointed anywhere but at OpenAI. Its model names are the host's, so
    the catalogue says nothing about them."""
    return model.system == "openai" and urlsplit(model.base_url or "").hostname != "api.openai.com"


def with_sdk_retries(model: Model, retries: int) -> Model:
    """``model`` on a copy of its SDK client that re-sends a request ``retries`` times.

    The OpenAI and Anthropic clients otherwise re-send a failed or timed-out
    request twice by themselves. Google's does not unless asked, so that model (and
    one with no SDK client) is returned as it is. The copy shares the original's
    HTTP client.
    """
    client: Any = getattr(model, "client", None)
    if model.provider is None or not hasattr(client, "with_options"):
        return model
    option = "anthropic_client" if model.system == "anthropic" else "openai_client"
    provider = type(model.provider)(**{option: client.with_options(max_retries=retries)})
    rebuild = cast("Callable[..., Model]", type(model))
    return rebuild(
        model.model_name, provider=provider, profile=model.profile, settings=model.settings
    )


#: The Claude models of the catalogue asked the older way: a forced tool call, a
#: temperature, no effort.
_CLAUDE_FORCED_TOOL = frozenset({"claude-haiku-4-5"})


#: Room for one reply of a newer Claude model when the call names none. Its thinking
#: counts in it, so the library's 4,096 would cut answers in the middle.
_CLAUDE_REPLY_TOKENS = 16_000
#: What the library asks for when nobody says: the older ones are still sent this.
_CLAUDE_LIBRARY_TOKENS = 4_096
_CLAUDE_EFFORT: ClaudeEffort = "medium"


def is_newer_claude(provider: str, model_name: str) -> bool:
    """Whether this is a Claude model asked the newer way (``build_anthropic``): every
    one of the catalogue but Haiku 4.5. It answers a request that carries a temperature
    with a 400, and a reply it did not finish is never a result. A name outside the
    catalogue (a deployment's own default, such as a dated id) is an older model's."""
    from app.llm.catalog import find_entry  # the catalogue reads the registry, which reads us

    return (
        provider == "anthropic"
        and model_name not in _CLAUDE_FORCED_TOOL
        and find_entry(provider, model_name) is not None
    )


def takes_temperature(provider: str, model_name: str) -> bool:
    """Whether a request to this model carries a temperature. The library's adapters drop it
    for a model they know to refuse one, by its name, also on a user's own host."""
    if provider in ("openai", "openai_compatible"):
        from pydantic_ai.profiles.openai import OpenAIModelProfile, openai_model_profile

        profile = OpenAIModelProfile.from_profile(openai_model_profile(model_name))
        return (
            not profile.openai_supports_reasoning or profile.openai_supports_reasoning_effort_none
        )
    if provider == "anthropic":
        from pydantic_ai.profiles.anthropic import AnthropicModelProfile, anthropic_model_profile

        known = AnthropicModelProfile.from_profile(anthropic_model_profile(model_name))
        return not (
            is_newer_claude(provider, model_name) or known.anthropic_disallows_sampling_settings
        )
    return True


def effort_for(
    provider: str, model_name: str, asked: ClaudeEffort | None = None
) -> ClaudeEffort | None:
    """The effort a request to this model names, ``asked`` or medium; ``None`` when the
    model takes none."""
    return (asked or _CLAUDE_EFFORT) if is_newer_claude(provider, model_name) else None


def effort_settings(provider: str, model_name: str, asked: ClaudeEffort | None) -> ModelSettings:
    """What a call adds to say its effort: nothing when it asks for none (the model's own
    settings hold the default) or the model takes none."""
    from pydantic_ai.models.anthropic import AnthropicModelSettings

    effort = effort_for(provider, model_name, asked)
    if asked is None or effort is None:
        return {}
    return AnthropicModelSettings(anthropic_effort=effort)


def reply_tokens(provider: str, model_name: str) -> int | None:
    """The output maximum sent when the call names none: Claude's API demands one, the
    others are sent none."""
    from app.llm.catalog import within_maximum  # the catalogue reads the registry, which reads us

    if provider != "anthropic":
        return None
    if not is_newer_claude(provider, model_name):
        return _CLAUDE_LIBRARY_TOKENS
    return within_maximum(provider, model_name, _CLAUDE_REPLY_TOKENS)


#: The least a newer Claude model may take over one reply: ``_CLAUDE_REPLY_TOKENS`` do
#: not fit the default. With one re-send, the longest single call stays under the
#: queue's visibility timeout (celery_app). A task makes many calls, so this bounds none.
_CLAUDE_TIMEOUT_S = 300.0
_CLAUDE_SDK_RETRIES = 1


def timeout_for(provider: str, model_name: str) -> float:
    """The seconds one request to this model may take when the call names none."""
    if is_newer_claude(provider, model_name):
        return max(_CLAUDE_TIMEOUT_S, settings.LLM_TIMEOUT_SECONDS)
    return settings.LLM_TIMEOUT_SECONDS


def sdk_retries_for(provider: str, model_name: str) -> int | None:
    """How often the SDK may re-send a request to this model; ``None``: its own default."""
    return _CLAUDE_SDK_RETRIES if is_newer_claude(provider, model_name) else None


def build_anthropic(
    model_name: str, api_key: str, _base_url: str | None, output_mode: OutputMode
) -> Model:
    """Claude. The one place that says how its models want to be asked.

    From Claude 5 on they refuse a temperature and a thinking budget, and the
    newest also refuse a forced tool call; the installed pydantic-ai has no
    profile for them, so it would send all three. They get ``tool_choice: auto``
    (the reask covers a reply that calls no tool), no ``thinking`` (it is on by
    default) and an effort, ``medium`` unless the call names one, said out loud
    because the default differs between models. The output tool is not strict: a
    strict schema can end in a stop reason of its own, and the reply is validated
    here anyway. A call that names no output maximum gets
    ``_CLAUDE_REPLY_TOKENS``. Haiku 4.5, and any name outside the catalogue, keeps
    the request the library makes by itself.
    """
    from pydantic_ai.models.anthropic import AnthropicModel, AnthropicModelSettings
    from pydantic_ai.providers.anthropic import AnthropicProvider

    provider = AnthropicProvider(api_key=api_key)
    effort, max_tokens = effort_for("anthropic", model_name), reply_tokens("anthropic", model_name)
    if effort is None or max_tokens is None:  # the older way: the library's own settings
        return _pinned(AnthropicModel, provider, model_name, output_mode)
    return _pinned(
        AnthropicModel,
        provider,
        model_name,
        output_mode,
        settings=AnthropicModelSettings(
            anthropic_effort=effort,
            max_tokens=max_tokens,
        ),
        anthropic_supports_forced_tool_choice=False,
        anthropic_disallows_sampling_settings=True,
        anthropic_disallows_budget_thinking=True,
        anthropic_supports_adaptive_thinking=True,
        anthropic_supports_effort=True,
    )


def build_google(
    model_name: str, api_key: str, _base_url: str | None, output_mode: OutputMode
) -> Model:
    from pydantic_ai.models.google import GoogleModel
    from pydantic_ai.providers.google import GoogleProvider

    return _pinned(GoogleModel, GoogleProvider(api_key=api_key), model_name, output_mode)


def build_ollama(
    model_name: str, api_key: str, _base_url: str | None, output_mode: OutputMode
) -> Model:
    """Ollama Cloud: the hosted ``ollama.com`` endpoint. It accepts a
    json_schema ``response_format`` without enforcing it (pydantic-ai#4917,
    ollama/ollama#12362), which is why its registry row says ``tool``."""
    from pydantic_ai.models.ollama import OllamaModel
    from pydantic_ai.providers.ollama import OllamaProvider

    provider = OllamaProvider(base_url="https://ollama.com/v1", api_key=api_key)
    return _pinned(OllamaModel, provider, model_name, output_mode)


def _outcome(status: int, *, unauthorized: tuple[int, ...]) -> Outcome:
    if status in (200, 429):
        return ("ok", None)
    if status in unauthorized:
        return ("failed", "unauthorized")
    return ("failed", f"http_{status}")


async def probe_openai(client: httpx.AsyncClient, api_key: str) -> Outcome:
    r = await client.get(
        "https://api.openai.com/v1/models",
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=_TIMEOUT_S,
    )
    return _outcome(r.status_code, unauthorized=(401,))


async def probe_anthropic(client: httpx.AsyncClient, api_key: str) -> Outcome:
    # Names no model: once a model is retired, a probe that calls it fails every key.
    r = await client.get(
        "https://api.anthropic.com/v1/models",
        headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        timeout=_TIMEOUT_S,
    )
    return _outcome(r.status_code, unauthorized=(401, 403))


async def probe_google(client: httpx.AsyncClient, api_key: str) -> Outcome:
    r = await client.get(
        "https://generativelanguage.googleapis.com/v1/models",
        headers={"x-goog-api-key": api_key},
        timeout=_TIMEOUT_S,
    )
    return _outcome(r.status_code, unauthorized=(400, 401, 403))


async def probe_ollama(client: httpx.AsyncClient, api_key: str) -> Outcome:
    # /api/me, not /v1/models: the model listings answer 200 to any key.
    r = await client.post(
        "https://ollama.com/api/me",
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=_TIMEOUT_S,
    )
    return _outcome(r.status_code, unauthorized=(401, 403))


async def probe_llama_cloud(client: httpx.AsyncClient, api_key: str) -> Outcome:
    r = await client.get(
        "https://api.cloud.llamaindex.ai/api/v1/parsing/supported_file_extensions",
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=_TIMEOUT_S,
    )
    return _outcome(r.status_code, unauthorized=(401, 403))
