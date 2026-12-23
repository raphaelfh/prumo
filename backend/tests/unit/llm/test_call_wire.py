"""What a call puts on the wire through the real model builders: the output
ceiling, the SDK's own retries, and what the SDKs log. The transport is
replaced, so nothing leaves the process."""

from __future__ import annotations

import json
import logging
from typing import Any

import anthropic
import httpx
import openai
import pydantic_ai.models
import pytest
import structlog
from pydantic import BaseModel

from app.core.config import settings
from app.core.logging import configure_logging
from app.llm.adapters import sdk_retries_for, timeout_for
from app.llm.extractor import DEFAULT_USAGE_LIMITS, CallOptions, extract_structured
from app.llm.provider import build_model
from app.worker.celery_app import celery_app

HOST = "http://localhost:11434/v1"

MODELS = {
    "openai": ("gpt-4o-mini", None),
    "anthropic": ("claude-haiku-4-5", None),
    "google": ("gemini-3.8-flash", None),
    "ollama": ("gpt-oss:20b", None),
    "openai_compatible": ("gpt-4o-mini", HOST),
}


class Demo(BaseModel):
    answer: str


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Every request body sent; each request then times out."""
    sent: list[dict[str, Any]] = []

    async def time_out(_transport: Any, request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        raise httpx.ReadTimeout("no answer", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", time_out)
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)
    # The SDKs' backoff between their retries.
    for sdk in (openai, anthropic):
        monkeypatch.setattr(
            sdk._base_client.BaseClient, "_calculate_retry_timeout", lambda *_args: 0
        )
    return sent


def _model(provider: str, name: str | None = None) -> Any:
    default, base_url = MODELS[provider]
    return build_model(provider, name or default, api_key="test-key", base_url=base_url)


async def _fail(model: Any, options: CallOptions | None = None) -> None:
    with pytest.raises(Exception, match=r"(?i)time|connection|no answer"):
        await extract_structured(
            output_model=Demo,
            system_prompt="MARKER-SYS",
            user_prompt="MARKER-IN",
            model=model,
            prompt_name="demo",
            prompt_version="abcdefabcdef",
            options=options,
        )


def _ceiling(body: dict[str, Any]) -> int | None:
    return (
        body.get("max_completion_tokens")
        or body.get("max_tokens")
        or body.get("generationConfig", {}).get("maxOutputTokens")
    )


@pytest.mark.parametrize(
    ("provider", "name", "asked", "sent"),
    [
        ("openai", "gpt-4o-mini", 20_000, 16_384),
        ("openai", "gpt-4o-mini", 1_000, 1_000),
        ("openai", "gpt-5.6-luna", 20_000, 20_000),
        ("anthropic", "claude-haiku-4-5", 20_000, 20_000),
        ("google", "gemini-3.8-flash", 20_000, 20_000),
        ("ollama", "gpt-oss:20b", 20_000, 20_000),
        ("openai_compatible", "gpt-4o-mini", 20_000, None),
        ("openai_compatible", "llama3", 20_000, None),
    ],
)
async def test_the_ceiling_sent_is_one_the_model_accepts(
    wire: list[dict[str, Any]], provider: str, name: str, asked: int, sent: int | None
):
    await _fail(_model(provider, name), CallOptions(max_output_tokens=asked, sdk_retries=False))

    assert _ceiling(wire[0]) == sent


@pytest.mark.parametrize("provider", MODELS)
async def test_without_sdk_retries_a_timed_out_request_is_sent_once(
    wire: list[dict[str, Any]], provider: str
):
    model = _model(provider)
    once = CallOptions(sdk_retries=False)

    await _fail(model, once)
    assert len(wire) == 1
    # The same model, used again, still reaches the wire.
    await _fail(model, once)
    assert len(wire) == 2


@pytest.mark.parametrize("provider", MODELS)
async def test_by_default_the_sdk_retries_as_before(wire: list[dict[str, Any]], provider: str):
    # google-genai does not retry unless asked.
    today = 1 if provider == "google" else 3
    model = _model(provider)

    await _fail(model)
    assert len(wire) == today
    await _fail(model, CallOptions(sdk_retries=False))
    assert len(wire) == today + 1
    await _fail(model)
    assert len(wire) == 2 * today + 1


async def test_a_newer_claude_is_asked_again_only_once(wire: list[dict[str, Any]]):
    model = _model("anthropic", "claude-sonnet-5-6")

    await _fail(model)
    assert len(wire) == 2
    await _fail(model, CallOptions(sdk_retries=False))
    assert len(wire) == 3


@pytest.mark.parametrize(
    ("provider", "name", "seconds"),
    [
        ("anthropic", "claude-sonnet-5-6", 300),
        ("anthropic", "claude-haiku-4-5", 120),
        ("openai", "gpt-5.6-luna", 120),
    ],
)
def test_the_time_a_request_may_take(provider: str, name: str, seconds: float):
    assert timeout_for(provider, name) == seconds


def test_a_longer_time_the_deployment_sets_holds_for_every_model(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "LLM_TIMEOUT_SECONDS", 600.0)

    assert timeout_for("anthropic", "claude-sonnet-5-6") == 600
    assert timeout_for("openai", "gpt-5.6-luna") == 600


def test_the_longest_single_claude_call_is_shorter_than_the_visibility_timeout():
    name = ("anthropic", "claude-sonnet-5-6")
    requests = DEFAULT_USAGE_LIMITS.request_limit or 0
    longest = requests * (1 + (sdk_retries_for(*name) or 0)) * timeout_for(*name)

    assert longest < celery_app.conf.broker_transport_options["visibility_timeout"]


@pytest.fixture
def debug_logging(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture):
    """The app's logging as a DEBUG deployment configures it."""
    before = structlog.get_config()
    levels = {name: logging.getLogger(name).level for name in ("openai", "anthropic")}
    monkeypatch.setattr(settings, "DEBUG", True)
    caplog.set_level(logging.DEBUG)
    configure_logging()
    yield caplog
    structlog.configure(**before)
    for name, level in levels.items():
        logging.getLogger(name).setLevel(level)


@pytest.mark.parametrize("provider", MODELS)
async def test_debug_logging_never_carries_the_prompt(
    wire: list[dict[str, Any]], debug_logging: pytest.LogCaptureFixture, provider: str
):
    await _fail(_model(provider), CallOptions(private=True, sdk_retries=False))

    assert wire
    assert "MARKER" not in debug_logging.text
