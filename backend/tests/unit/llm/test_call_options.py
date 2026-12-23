"""Per-call options of ``extract_structured``: output ceiling, request timeout,
and the private mode that keeps every text out of the spans. No network."""

from __future__ import annotations

from typing import Any

import pytest
from logfire.testing import CaptureLogfire
from pydantic import BaseModel, ConfigDict
from pydantic_ai import Agent, ModelRetry
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.core.config import settings
from app.llm.extractor import CallOptions, extract_structured


class Demo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: str


@pytest.fixture
def spans(capfire: CaptureLogfire, monkeypatch: pytest.MonkeyPatch) -> Any:
    """Every exported span as one JSON text each, instrumented as in production."""
    import logfire

    # monkeypatch puts the process-wide instrumentation back at teardown.
    monkeypatch.setattr(Agent, "_instrument_default", Agent._instrument_default)
    logfire.instrument_pydantic_ai()
    return lambda: [span.to_json() for span in capfire.exporter.exported_spans]


def _reply(info: AgentInfo, **args: Any) -> ModelResponse:
    return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, args)])


def _recording(seen: list[Any], answer: str = "42") -> FunctionModel:
    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:  # noqa: ARG001
        seen.append(info.model_settings)
        return _reply(info, answer=answer)

    return FunctionModel(respond)


async def _call(model: FunctionModel, **kwargs: Any) -> Any:
    return await extract_structured(
        output_model=Demo,
        system_prompt="MARKER-SYS",
        user_prompt="MARKER-IN",
        model=model,
        prompt_name="demo",
        prompt_version="abcdefabcdef",
        **kwargs,
    )


@pytest.mark.parametrize("options", [None, CallOptions()], ids=["none", "empty"])
async def test_a_call_without_options_sends_what_it_sent_before(options: CallOptions | None):
    seen: list[Any] = []

    await _call(_recording(seen), options=options)

    assert seen == [{"temperature": 0.1, "timeout": settings.LLM_TIMEOUT_SECONDS}]


async def test_options_set_the_output_ceiling_and_the_timeout():
    seen: list[Any] = []

    await _call(
        _recording(seen), options=CallOptions(max_output_tokens=20_000, timeout_seconds=240)
    )

    assert seen == [{"temperature": 0.1, "timeout": 240, "max_tokens": 20_000}]


async def test_a_private_call_leaves_no_text_in_any_span(spans: Any):
    await _call(_recording([], answer="MARKER-OUT"), options=CallOptions(private=True))

    exported = "\n".join(spans())
    assert '"chat ' in exported  # the call is still traced
    assert "MARKER" not in exported


async def test_a_call_that_is_not_private_is_traced_with_its_text(spans: Any):
    await _call(_recording([], answer="MARKER-OUT"))

    exported = "\n".join(spans())
    assert "llm_extraction" in exported
    assert all(marker in exported for marker in ("MARKER-SYS", "MARKER-IN", "MARKER-OUT"))


def _refused_by_the_schema() -> FunctionModel:
    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:  # noqa: ARG001
        return _reply(info, answer="MARKER-OUT", extra="MARKER-EXTRA")

    return FunctionModel(respond)


def _echoed_by_the_provider() -> FunctionModel:
    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:  # noqa: ARG001
        raise ModelHTTPError(status_code=400, model_name="demo", body={"echo": "MARKER-IN"})

    return FunctionModel(respond)


def _reject(output: Demo) -> Demo:
    raise ModelRetry(f"not this: {output.answer}")


@pytest.mark.parametrize(
    ("model", "validators", "error"),
    [
        (_refused_by_the_schema(), [], UnexpectedModelBehavior),
        (_recording([], answer="MARKER-OUT"), [_reject], UnexpectedModelBehavior),
        (_echoed_by_the_provider(), [], ModelHTTPError),
    ],
    ids=["schema", "validator", "provider_error"],
)
async def test_a_private_call_that_fails_leaves_no_text_either(
    spans: Any, model: FunctionModel, validators: list[Any], error: type[Exception]
):
    with pytest.raises(error):
        await _call(model, validators=validators, options=CallOptions(private=True))

    exported = "\n".join(spans())
    assert '"chat ' in exported
    assert "MARKER" not in exported
