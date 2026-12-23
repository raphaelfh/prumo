"""The exact bytes sent to every model that is not a newer Claude.

``build_anthropic`` treats the newer Claude models in a way of their own; this holds
everybody else to what they were sent before it did. The fixture was recorded from the code
of 2026-12-23 before that change. A new model, or a library that writes its requests
differently, changes it on purpose; a change for Claude never should.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pydantic_ai.models
import pytest
from pydantic import BaseModel

from app.llm.catalog import CATALOG
from app.llm.extractor import CallOptions, extract_structured
from app.llm.provider import build_model

RECORDED: dict[str, str] = json.loads(
    (Path(__file__).parents[2] / "fixtures/llm/other_models_requests.json").read_text("utf-8")
)
NEWER_CLAUDE = {
    "anthropic:claude-sonnet-5",
    "anthropic:claude-opus-5",
    "anthropic:claude-sonnet-5-6",
}
# A deployment's default model may be one of these; the catalogue never offered them.
OLDER_CLAUDE = {
    "anthropic:claude-haiku-4-5-20251001",
    "anthropic:claude-sonnet-4-5",
    "anthropic:claude-sonnet-4-5-20250929",
    "anthropic:claude-sonnet-4-6",
    "anthropic:claude-opus-4-1",
    "anthropic:claude-opus-4-8",
}


class Demo(BaseModel):
    answer: str | None = None


def test_every_other_model_of_the_catalogue_is_recorded() -> None:
    catalogue = {f"{entry.provider}:{entry.model}" for entry in CATALOG}
    others = {"openai_compatible:llama3", *OLDER_CLAUDE}
    assert set(RECORDED) == catalogue - NEWER_CLAUDE | others


@pytest.mark.parametrize("engine", RECORDED)
async def test_the_request_is_byte_for_byte_what_it_was(
    monkeypatch: pytest.MonkeyPatch, engine: str
) -> None:
    provider, model = engine.split(":", 1)
    host = "http://localhost:11434/v1" if provider == "openai_compatible" else None
    sent: list[bytes] = []

    async def time_out(_transport: Any, request: httpx.Request) -> httpx.Response:
        sent.append(request.content)
        raise httpx.ReadTimeout("no answer", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", time_out)
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)

    with pytest.raises(Exception, match=r"(?i)time|connection|no answer"):
        await extract_structured(
            output_model=Demo,
            system_prompt="s",
            user_prompt="u",
            model=build_model(provider, model, api_key="test-key", base_url=host),
            prompt_name="demo",
            prompt_version="abcdefabcdef",
            options=CallOptions(sdk_retries=False),
        )

    assert sent == [RECORDED[engine].encode()]
