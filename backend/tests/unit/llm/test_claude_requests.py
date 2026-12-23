"""What a call to each Claude model puts on the wire, and how it ends when Claude
stops early. Real adapter, real SDK, replaced transport: nothing leaves the process."""

from __future__ import annotations

import json
import warnings
from collections.abc import Callable
from typing import Any

import httpx
import pydantic_ai.models
import pytest
from pydantic import BaseModel
from pydantic_ai.exceptions import UnexpectedModelBehavior

from app.llm.catalog import CATALOG
from app.llm.extractor import (
    CallOptions,
    LlmUsage,
    extract_structured,
    failed_usage,
    temperature_for,
)
from app.llm.provider import build_model
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import RunPrompt
from app.services import protocol_draft_runner, screening_ai_runner
from app.services.run_engine_freeze import build_run_provenance

CLAUDE = [entry.model for entry in CATALOG if entry.provider == "anthropic"]
HAIKU = "claude-haiku-4-5"
NEWEST = "claude-opus-5-6"
DRAFT = CallOptions(
    max_output_tokens=20_000,
    timeout_seconds=240,
    private=True,
    sdk_retries=False,
    complete_only=True,
)

Reply = Callable[[dict[str, Any]], dict[str, Any]]


class Demo(BaseModel):
    answer: str | None = None


def _message(body: dict[str, Any], stop: str | None, content: list[dict[str, Any]]) -> Any:
    return {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "model": body["model"],
        "content": content,
        "stop_reason": stop,
        "stop_sequence": None,
        "usage": {"input_tokens": 100, "output_tokens": 7},
    }


def _tool_call(body: dict[str, Any], **args: Any) -> dict[str, Any]:
    return {"type": "tool_use", "id": "toolu_1", "name": body["tools"][0]["name"], "input": args}


def _answers(stop: str | None = "tool_use") -> Reply:
    """A usable tool call, whatever the reason the model gives for stopping."""
    return lambda body: _message(body, stop, [_tool_call(body, answer="REPLY-MARKER")])


@pytest.fixture
def claude(monkeypatch: pytest.MonkeyPatch) -> Callable[[Reply], list[dict[str, Any]]]:
    """Install a reply; every request body sent is kept."""
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)

    def install(reply: Reply) -> list[dict[str, Any]]:
        sent: list[dict[str, Any]] = []

        async def answer(_transport: Any, request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            sent.append(body)
            return httpx.Response(200, json=reply(body), request=request)

        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", answer)
        return sent

    return install


async def _call(name: str, options: CallOptions | None = None) -> tuple[Demo, LlmUsage]:
    return await extract_structured(
        output_model=Demo,
        system_prompt="s",
        user_prompt="PROMPT-MARKER",
        model=build_model("anthropic", name, api_key="test-key"),
        prompt_name="demo",
        prompt_version="abcdefabcdef",
        options=options,
    )


@pytest.mark.parametrize("options", [None, DRAFT], ids=["extraction", "draft"])
@pytest.mark.parametrize("name", CLAUDE)
async def test_each_claude_model_gets_a_request_it_accepts(
    claude: Callable[[Reply], list[dict[str, Any]]], name: str, options: CallOptions | None
) -> None:
    sent = claude(_answers())

    with warnings.catch_warnings():
        warnings.simplefilter("error")  # a setting the library drops would warn here
        output, _ = await _call(name, options)

    assert output.answer == "REPLY-MARKER"
    (body,) = sent
    assert body["model"] == name
    assert "thinking" not in body
    assert "strict" not in body["tools"][0]
    assert "output_format" not in body
    if name == HAIKU:
        assert body["tool_choice"]["type"] == "any"
        assert body["temperature"] == 0.1
        assert "output_config" not in body
    else:
        assert body["tool_choice"]["type"] == "auto"
        assert not {"temperature", "top_p", "top_k"} & body.keys()
        assert body["output_config"] == {"effort": "medium"}


def test_the_recorded_temperature_is_the_one_sent() -> None:
    assert {name: temperature_for("anthropic", name) for name in CLAUDE} == {
        name: 0.1 if name == HAIKU else None for name in CLAUDE
    }
    assert temperature_for("openai", "gpt-4o-mini") == 0.1
    # A host of the user's own may give its model any name.
    assert temperature_for("openai_compatible", NEWEST) == 0.1


@pytest.mark.parametrize(("model", "sent"), [(NEWEST, None), (HAIKU, 0.1)])
def test_a_snapshot_names_no_temperature_that_was_not_sent(model: str, sent: float | None) -> None:
    target = LlmTarget(provider="anthropic", model=model)
    extraction = build_run_provenance(
        ran_by_user_id="u", engine=target, key_scope=None, prompt_name="n", prompt_version="v"
    )
    screening = screening_ai_runner._generation_snapshot(
        target, RunPrompt.model_construct(name="n", version="v"), "u", LlmUsage()
    )
    draft = protocol_draft_runner._generation_snapshot(
        target, {"name": "n", "version": "v"}, Demo, "u", 300, LlmUsage()
    )

    for snapshot in (extraction, screening, draft):
        assert snapshot["params"].get("temperature") == sent
        assert ("temperature" in snapshot["params"]) is (sent is not None)


@pytest.mark.parametrize(
    "stop",
    ["refusal", "max_tokens", "model_context_window_exceeded", "a_reason_nobody_knows"],
)
async def test_a_reply_claude_did_not_finish_fails_once_and_is_billed(
    claude: Callable[[Reply], list[dict[str, Any]]], stop: str
) -> None:
    sent = claude(_answers(stop))

    with pytest.raises(UnexpectedModelBehavior) as caught:
        await _call(NEWEST, DRAFT)

    assert len(sent) == 1  # asking again would be paid for again
    assert failed_usage(caught.value) == LlmUsage(100, 7, ["msg_1"])
    assert "MARKER" not in repr(caught.value) + str(caught.value.__cause__)


async def test_a_refusal_with_no_content_fails_the_same_way(
    claude: Callable[[Reply], list[dict[str, Any]]],
) -> None:
    sent = claude(lambda body: _message(body, "refusal", []))

    with pytest.raises(UnexpectedModelBehavior) as caught:
        await _call(NEWEST, DRAFT)

    assert (len(sent), failed_usage(caught.value)) == (1, LlmUsage(100, 7, ["msg_1"]))


async def test_an_unfinished_second_reply_bills_both(
    claude: Callable[[Reply], list[dict[str, Any]]],
) -> None:
    """The first reply is text and is asked again; the second is cut."""
    replies = iter(["end_turn", "max_tokens"])

    def reply(body: dict[str, Any]) -> dict[str, Any]:
        stop = next(replies)
        text = [{"type": "text", "text": "REPLY-MARKER"}]
        return _message(body, stop, text if stop == "end_turn" else [_tool_call(body)])

    sent = claude(reply)

    with pytest.raises(UnexpectedModelBehavior) as caught:
        await _call(NEWEST, DRAFT)

    assert len(sent) == 2
    assert failed_usage(caught.value) == LlmUsage(200, 14, ["msg_1", "msg_1"])


async def test_a_call_that_does_not_ask_for_it_takes_the_reply_as_before(
    claude: Callable[[Reply], list[dict[str, Any]]],
) -> None:
    claude(_answers("max_tokens"))

    output, _ = await _call(NEWEST)

    assert output.answer == "REPLY-MARKER"
