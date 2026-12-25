"""A generation snapshot says what the request really carried, for every model on offer.

Real adapters and SDKs, replaced transport: the bytes of the request are compared with the
params of each of the three snapshots.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

import httpx
import pydantic_ai.models
import pytest
from pydantic import BaseModel

from app.llm.catalog import CATALOG
from app.llm.extractor import CallOptions, LlmUsage, extract_structured
from app.llm.provider import build_model
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import RunPrompt
from app.services import protocol_draft_question, protocol_draft_runner, screening_ai_runner
from app.services.ai_usage_metering import UsageContext
from app.services.proposal_generation_read import _snapshot
from app.services.run_engine_freeze import build_run_provenance
from tests.fakes.usage_sink import RecordingUsageSink

# A host of the user's own may give its model any name, OpenAI's and Claude's too.
HOSTED = ["llama3", "gpt-5.6-luna", "gpt-5.2", "o3", "claude-sonnet-5-6"]
ENGINES = [(entry.provider, entry.model) for entry in CATALOG] + [
    ("openai_compatible", name) for name in HOSTED
]
# Outside the catalogue; the library drops the temperature of the last by itself.
ENGINES += [("anthropic", "claude-haiku-4-5-20251001"), ("anthropic", "claude-opus-4-8")]
SENT = ("temperature", "effort", "max_output_tokens")


class Demo(BaseModel):
    answer: str | None = None


def _said(body: Mapping[str, Any]) -> dict[str, Any]:
    """The settings of a request, whatever each provider calls them."""
    google = body.get("generationConfig", {})
    said = {
        "temperature": body.get("temperature", google.get("temperature")),
        "effort": body.get("output_config", {}).get("effort", body.get("reasoning_effort")),
        "max_output_tokens": body.get("max_tokens")
        or body.get("max_completion_tokens")
        or google.get("maxOutputTokens"),
    }
    return {key: value for key, value in said.items() if value is not None}


def _snapshots(target: LlmTarget) -> dict[str, dict[str, Any]]:
    return {
        "extraction": build_run_provenance(
            ran_by_user_id="u", engine=target, key_scope=None, prompt_name="n", prompt_version="v"
        ),
        "screening": screening_ai_runner._generation_snapshot(
            target, RunPrompt.model_construct(name="n", version="v"), "u", LlmUsage()
        ),
        "draft": protocol_draft_runner._generation_snapshot(
            target, {"name": "n", "version": "v"}, Demo, "u", 300, LlmUsage()
        ),
    }


@pytest.mark.parametrize("feature", ["extraction", "screening", "draft", "question"])
@pytest.mark.parametrize(("provider", "model"), ENGINES)
async def test_the_snapshot_holds_what_was_sent(
    monkeypatch: pytest.MonkeyPatch, provider: str, model: str, feature: str
) -> None:
    sent: list[dict[str, Any]] = []

    async def time_out(_transport: Any, request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        raise httpx.ReadTimeout("no answer", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", time_out)
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)
    host = "http://localhost:11434/v1" if provider == "openai_compatible" else None
    target = LlmTarget(provider=provider, model=model)
    built = build_model(provider, model, api_key="test-key", base_url=host)

    if feature == "question":
        asked = await protocol_draft_question.ask_question(
            text="u",
            target=target,
            model=built,
            context=UsageContext(None, None, None, None, provider, model, None),
            llm=extract_structured,
            sink=RecordingUsageSink(),
            seconds=30,
        )
        assert asked.ending == "timeout"
        params = asked.record["params"]
    else:
        options = (
            protocol_draft_runner.OPTIONS if feature == "draft" else CallOptions(sdk_retries=False)
        )
        with pytest.raises(Exception, match=r"(?i)time|connection|no answer"):
            await extract_structured(
                output_model=Demo,
                system_prompt="s",
                user_prompt="u",
                model=built,
                prompt_name="demo",
                prompt_version="abcdefabcdef",
                options=options,
            )
        params = _snapshots(target)[feature]["params"]

    (body,) = sent
    assert {key: params[key] for key in SENT if key in params} == _said(body)


def test_only_drafts_run_at_their_own_effort() -> None:
    newest = _snapshots(LlmTarget(provider="anthropic", model="claude-sonnet-5-6"))
    haiku = _snapshots(LlmTarget(provider="anthropic", model="claude-haiku-4-5"))

    efforts = {feature: raw["params"]["effort"] for feature, raw in newest.items()}
    assert efforts == {"extraction": "medium", "screening": "medium", "draft": "low"}
    assert not any("effort" in raw["params"] for raw in haiku.values())


def test_the_reader_of_a_proposal_keeps_the_new_facts() -> None:
    raw = _snapshots(LlmTarget(provider="anthropic", model="claude-sonnet-5-6"))["extraction"]

    read = _snapshot(raw)

    assert read is not None
    assert read["params"] == raw["params"]
    assert (read["params"]["effort"], read["params"]["max_output_tokens"]) == ("medium", 16_000)
