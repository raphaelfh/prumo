"""Claude's side of the wire, for tests that keep the real adapter and the real SDK:
only the HTTP transport is a stand-in, so nothing leaves the process."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pydantic_ai.models
import pytest

from tests.fakes.recorded_llm import NOT_FOUND

Reply = Callable[[dict[str, Any]], dict[str, Any]]


def message(body: dict[str, Any], stop: str | None, content: list[dict[str, Any]]) -> Any:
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


def tool_call(body: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
    return {"type": "tool_use", "id": "toolu_1", "name": body["tools"][0]["name"], "input": args}


def nothing_found(body: dict[str, Any]) -> dict[str, Any]:
    """Arguments the extraction schema accepts: every field asked for, not found."""
    schema = body["tools"][0]["input_schema"]
    args = {}
    for name, field in schema["properties"].items():
        result = schema["$defs"][field["$ref"].rsplit("/", 1)[-1]]
        args[name] = {
            **NOT_FOUND,
            **({"absent_reason": None} if "absent_reason" in result["properties"] else {}),
        }
    return args


def answering(args: dict[str, Any], stop: str | None = "tool_use") -> Reply:
    """A usable tool call, whatever the reason the model gives for stopping."""
    return lambda body: message(body, stop, [tool_call(body, args)])


def install(monkeypatch: pytest.MonkeyPatch, reply: Reply) -> list[dict[str, Any]]:
    """Every request is answered with ``reply``; the bodies sent are kept."""
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)
    sent: list[dict[str, Any]] = []

    async def answer(_transport: Any, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        sent.append(body)
        return httpx.Response(200, json=reply(body), request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", answer)
    return sent
