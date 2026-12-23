"""``metered``: one sink record per model call, ok or failed, and a ledger
write failure that is surfaced, never swallowed. No database: the sink is the
recording fake or a raising stub."""

from __future__ import annotations

import asyncio
import contextlib
import gc
import json
from typing import Any
from uuid import uuid4

import pytest
from pydantic import BaseModel
from pydantic_ai import ModelResponse, ModelRetry, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.usage import RequestUsage
from structlog.testing import capture_logs

from app.llm import entailment, verify
from app.llm.extractor import (
    CallOptions,
    LlmUsage,
    UsageLedgerWriteError,
    attach_failed_usage,
    extract_structured,
    failed_usage,
)
from app.llm.prompts import section_extraction
from app.services import ai_usage_metering
from app.services.ai_usage_metering import UsageContext, metered
from tests.fakes.usage_sink import RecordingUsageSink


def _ctx(**overrides: Any) -> UsageContext:
    return UsageContext(
        **{
            "project_id": uuid4(),
            "owner_id": uuid4(),
            "run_id": uuid4(),
            "attempt_id": uuid4(),
            "provider": "openai",
            "model": "gpt-test",
            "key_scope": "user_byok",
            **overrides,
        }
    )


class _Llm:
    """A fake model call: answers ``usage``, or raises ``fail``."""

    def __init__(self, usage: LlmUsage | None = None, fail: BaseException | None = None) -> None:
        self.usage = usage or LlmUsage(10, 4, ["req-a", "req-b"])
        self.fail = fail
        self.calls = 0

    async def __call__(self, **_kwargs: Any) -> tuple[str, LlmUsage]:
        self.calls += 1
        if self.fail is not None:
            raise self.fail
        return "output", self.usage


class _RaisingSink:
    def __init__(self, error: BaseException) -> None:
        self.error = error

    async def record(self, *_args: Any, **_kwargs: Any) -> None:
        raise self.error


async def _call(llm: Any, prompt_name: str = section_extraction.NAME) -> tuple[Any, LlmUsage]:
    return await llm(
        output_model=object,
        system_prompt="sys",
        user_prompt="user",
        model=None,
        prompt_name=prompt_name,
        prompt_version="v-1",
    )


async def test_a_successful_call_records_one_ok_entry_and_returns_unchanged() -> None:
    sink, llm, ctx = RecordingUsageSink(), _Llm(), _ctx()

    output, usage = await _call(metered(llm, sink, lambda: ctx))

    assert (output, usage) == ("output", LlmUsage(10, 4, ["req-a", "req-b"]))
    (entry,) = sink.entries
    assert (entry.ctx, entry.pass_kind, entry.prompt_version, entry.outcome) == (
        ctx,
        "extract",
        "v-1",
        "ok",
    )
    assert entry.usage == LlmUsage(10, 4, ["req-a", "req-b"])


@pytest.mark.parametrize(
    ("prompt_name", "kind"),
    [(verify.NAME, "verify"), (entailment.NAME, "entailment")],
    ids=["verify", "entailment"],
)
async def test_the_pass_kind_comes_from_the_prompt_map(prompt_name: str, kind: str) -> None:
    sink = RecordingUsageSink()
    await _call(metered(_Llm(), sink, _ctx), prompt_name)
    assert [e.pass_kind for e in sink.entries] == [kind]


async def test_a_raising_call_records_one_failed_entry_with_zero_tokens_and_reraises() -> None:
    sink = RecordingUsageSink()

    with pytest.raises(ValueError, match="model down"):
        await _call(metered(_Llm(fail=ValueError("model down")), sink, _ctx))

    (entry,) = sink.entries
    assert entry.outcome == "failed"
    assert entry.usage == LlmUsage()


async def test_a_raising_call_records_the_usage_the_seam_attached() -> None:
    """The adapter attaches what a failed call consumed (every attempt's
    tokens and response ids) to the exception it raises."""
    error = ValueError("reask budget exhausted")
    attach_failed_usage(error, LlmUsage(30, 9, ["r1", "r2", "r3"]))
    sink = RecordingUsageSink()

    with pytest.raises(ValueError):
        await _call(metered(_Llm(fail=error), sink, _ctx))

    assert [(e.outcome, e.usage) for e in sink.entries] == [
        ("failed", LlmUsage(30, 9, ["r1", "r2", "r3"]))
    ]


async def test_an_unknown_prompt_name_raises_before_the_call() -> None:
    llm, sink = _Llm(), RecordingUsageSink()

    with pytest.raises(KeyError):
        await _call(metered(llm, sink, _ctx), "no_such_prompt")

    assert llm.calls == 0
    assert sink.entries == []


async def test_the_context_is_read_per_call() -> None:
    sink = RecordingUsageSink()
    first, second = uuid4(), uuid4()
    source = {"run_id": first}
    llm = metered(_Llm(), sink, lambda: _ctx(run_id=source["run_id"]))

    await _call(llm)
    source["run_id"] = second
    await _call(llm)

    assert [e.ctx.run_id for e in sink.entries] == [first, second]


async def test_a_sink_failure_on_a_successful_call_is_raised() -> None:
    sink_error = RuntimeError("sink down")
    llm = metered(_Llm(), _RaisingSink(sink_error), _ctx)

    with pytest.raises(UsageLedgerWriteError) as raised:
        await _call(llm)

    assert raised.value.__cause__ is sink_error
    # The answer was paid for: whoever records the failure can still say how much.
    assert failed_usage(raised.value) == LlmUsage(10, 4, ["req-a", "req-b"])


async def test_a_sink_failure_on_a_failing_call_keeps_the_model_error_primary() -> None:
    attempt_id, run_id = uuid4(), uuid4()
    llm = metered(
        _Llm(fail=ValueError("model down")),
        _RaisingSink(RuntimeError("sink down")),
        lambda: _ctx(attempt_id=attempt_id, run_id=run_id),
    )

    with capture_logs() as logs, pytest.raises(ValueError, match="model down") as raised:
        await _call(llm)

    assert any("sink down" in note for note in raised.value.__notes__)
    (event,) = [e for e in logs if e["event"] == "usage_ledger_write_failed"]
    assert event["log_level"] == "error"
    assert event["pass_kind"] == "extract"
    assert event["run_id"] == str(run_id)
    assert event["attempt_id"] == str(attempt_id)
    assert event["error_type"] == "RuntimeError"


async def test_metered_forwards_the_options() -> None:
    seen: list[Any] = []

    async def llm(**kwargs: Any) -> tuple[str, LlmUsage]:
        seen.append(kwargs["options"])
        return "output", LlmUsage()

    options = CallOptions(max_output_tokens=20_000, timeout_seconds=240, private=True)
    call = metered(llm, RecordingUsageSink(), _ctx)
    await _call(call)
    await call(
        output_model=object,
        system_prompt="sys",
        user_prompt="user",
        model=None,
        prompt_name=section_extraction.NAME,
        prompt_version="v-1",
        options=options,
    )

    assert seen == [None, options]


class _Answer(BaseModel):
    answer: str


def _refuse(_output: _Answer) -> _Answer:
    raise ModelRetry("try again")


async def test_a_call_under_a_timeout_writes_one_failed_ledger_entry() -> None:
    """The time runs out while the second request waits, however slowly the first began."""
    counter = {"n": 0}
    budget = asyncio.timeout(None)

    async def respond(messages, info: AgentInfo) -> ModelResponse:  # noqa: ARG001
        counter["n"] += 1
        if counter["n"] > 1:
            budget.reschedule(asyncio.get_running_loop().time())
            await asyncio.Event().wait()
        return ModelResponse(
            parts=[TextPart(json.dumps({"answer": "42"}))],
            usage=RequestUsage(input_tokens=100, output_tokens=7),
            provider_response_id="resp-1",
        )

    sink = RecordingUsageSink()

    with pytest.raises(TimeoutError):
        async with budget:
            await metered(extract_structured, sink, _ctx)(
                output_model=_Answer,
                system_prompt="sys",
                user_prompt="user",
                model=FunctionModel(respond),
                prompt_name=section_extraction.NAME,
                prompt_version="v-1",
                validators=[_refuse],
            )

    assert [(e.outcome, e.usage) for e in sink.entries] == [
        ("failed", LlmUsage(100, 7, ["resp-1"]))
    ]


class _StuckSink:
    """A ledger write that never returns; ``writing`` is set when it starts."""

    def __init__(self) -> None:
        self.writing = asyncio.Event()

    async def record(self, *_args: Any, **_kwargs: Any) -> None:
        self.writing.set()
        await asyncio.Event().wait()


class _HangingLlm:
    """A model call that never answers; ``calling`` is set when it starts."""

    def __init__(self) -> None:
        self.calling = asyncio.Event()

    async def __call__(self, **_kwargs: Any) -> tuple[str, LlmUsage]:
        self.calling.set()
        await asyncio.Event().wait()
        raise AssertionError("unreachable")


async def test_a_slow_ledger_does_not_hold_a_cancelled_call_for_ever(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    llm = _HangingLlm()
    task = asyncio.create_task(_call(metered(llm, _StuckSink(), _ctx)))

    with capture_logs() as logs:
        async with asyncio.timeout(5):
            await llm.calling.wait()
            task.cancel()
            await asyncio.wait([task])

    assert task.cancelled()
    (event,) = [e for e in logs if e["event"] == "usage_ledger_write_failed"]
    assert event["error_type"] == "TimeoutError"


async def test_a_cancellation_is_never_swallowed(monkeypatch: pytest.MonkeyPatch) -> None:
    """A second cancel, arriving while the ledger row of the first is being
    written, still ends the call as cancelled."""
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    llm, sink = _HangingLlm(), _StuckSink()
    task = asyncio.create_task(_call(metered(llm, sink, _ctx)))

    async with asyncio.timeout(5):
        await llm.calling.wait()
        task.cancel()
        await sink.writing.wait()
        task.cancel()
        await asyncio.wait([task])

    assert task.cancelled()


class _HeldSink(RecordingUsageSink):
    """A ledger write that finishes only once ``release`` is set; ``writes``
    counts how many were started."""

    def __init__(self) -> None:
        super().__init__()
        self.writing, self.release, self.writes = asyncio.Event(), asyncio.Event(), 0

    async def record(self, *args: Any, **kwargs: Any) -> None:
        self.writes += 1
        self.writing.set()
        await self.release.wait()
        await super().record(*args, **kwargs)


def _billed_failure() -> ValueError:
    error = ValueError("reask budget exhausted")
    attach_failed_usage(error, LlmUsage(100, 7, ["resp-1"]))
    return error


@pytest.mark.parametrize(
    ("llm", "outcome"),
    [
        (_Llm(LlmUsage(100, 7, ["resp-1"])), "ok"),
        (_Llm(fail=_billed_failure()), "failed"),
    ],
    ids=["ok", "failed"],
)
async def test_a_cancel_during_the_ledger_write_keeps_the_row_and_the_usage(
    llm: _Llm, outcome: str
) -> None:
    sink = _HeldSink()
    task = asyncio.create_task(_call(metered(llm, sink, _ctx)))

    async with asyncio.timeout(5):
        await sink.writing.wait()
        task.cancel()
        await asyncio.sleep(0.01)
        assert not task.done()  # it waits for the row
        sink.release.set()
        await asyncio.wait([task])

    assert task.cancelled()
    with pytest.raises(asyncio.CancelledError) as raised:
        task.result()
    assert failed_usage(raised.value) == LlmUsage(100, 7, ["resp-1"])
    assert sink.writes == 1
    assert [(e.outcome, e.usage) for e in sink.entries] == [(outcome, LlmUsage(100, 7, ["resp-1"]))]


async def test_a_second_cancel_does_not_cut_the_row_of_a_cancelled_call() -> None:
    llm, sink = _HangingLlm(), _HeldSink()
    task = asyncio.create_task(_call(metered(llm, sink, _ctx)))

    async with asyncio.timeout(5):
        await llm.calling.wait()
        task.cancel()
        await sink.writing.wait()
        task.cancel()
        await asyncio.sleep(0.01)
        sink.release.set()
        await asyncio.wait([task])

    assert task.cancelled()
    assert sink.writes == 1
    assert [e.outcome for e in sink.entries] == ["failed"]


async def test_a_stuck_row_of_an_answered_call_is_given_up_after_a_cancel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    sink = _StuckSink()
    task = asyncio.create_task(_call(metered(_Llm(), sink, _ctx)))

    with capture_logs() as logs:
        async with asyncio.timeout(5):
            await sink.writing.wait()
            task.cancel()
            await asyncio.wait([task])

    assert task.cancelled()
    (event,) = [e for e in logs if e["event"] == "usage_ledger_write_failed"]
    assert event["error_type"] == "TimeoutError"


class _ClosingSink(_StuckSink):
    """A stuck write whose clean-up takes a moment and then fails, like a
    connection being closed."""

    def __init__(self) -> None:
        super().__init__()
        self.closed = False

    async def record(self, *_args: Any, **_kwargs: Any) -> None:
        try:
            await super().record()
        except asyncio.CancelledError:
            await asyncio.sleep(0.01)
            self.closed = True
            raise RuntimeError("connection lost") from None


async def test_a_given_up_write_is_closed_before_the_call_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The caller disposes the engine next: the write must be off its connection."""
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    unhandled: list[dict[str, Any]] = []
    asyncio.get_running_loop().set_exception_handler(lambda _loop, ctx: unhandled.append(ctx))
    llm, sink = _HangingLlm(), _ClosingSink()
    task = asyncio.create_task(_call(metered(llm, sink, _ctx)))

    async with asyncio.timeout(5):
        await llm.calling.wait()
        task.cancel()
        await asyncio.wait([task])

    assert task.cancelled()
    assert sink.closed
    gc.collect()
    assert unhandled == []  # asyncio would log the error with its text


class _DeafSink(_StuckSink):
    """A write that ignores its cancel until ``release`` is set."""

    def __init__(self) -> None:
        super().__init__()
        self.release = asyncio.Event()

    async def record(self, *_args: Any, **_kwargs: Any) -> None:
        self.writing.set()
        while not self.release.is_set():
            with contextlib.suppress(asyncio.CancelledError):
                await self.release.wait()


async def test_the_wait_for_a_given_up_write_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    monkeypatch.setattr(ai_usage_metering, "LEDGER_CANCEL_SECONDS", 0.05)
    llm, sink = _HangingLlm(), _DeafSink()
    task = asyncio.create_task(_call(metered(llm, sink, _ctx)))

    async with asyncio.timeout(5):
        await llm.calling.wait()
        task.cancel()
        await asyncio.wait([task])

    assert task.cancelled()
    sink.release.set()


async def test_a_cancel_while_a_write_is_given_up_keeps_the_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ai_usage_metering, "LEDGER_GRACE_SECONDS", 0.05)
    calling, letting_go = asyncio.Event(), asyncio.Event()

    async def llm(**_kwargs: Any) -> tuple[str, LlmUsage]:
        calling.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError as cancel:
            attach_failed_usage(cancel, LlmUsage(100, 7, ["resp-1"]))
            raise
        raise AssertionError("unreachable")

    class Sink(_StuckSink):
        async def record(self, *_args: Any, **_kwargs: Any) -> None:
            try:
                await super().record()
            except asyncio.CancelledError:
                letting_go.set()
                await asyncio.sleep(0.05)
                raise

    task = asyncio.create_task(_call(metered(llm, Sink(), _ctx)))

    with capture_logs() as logs:
        async with asyncio.timeout(5):
            await calling.wait()
            task.cancel()
            await letting_go.wait()
            task.cancel()
            await asyncio.wait([task])

    assert task.cancelled()
    with pytest.raises(asyncio.CancelledError) as raised:
        task.result()
    assert failed_usage(raised.value) == LlmUsage(100, 7, ["resp-1"])
    assert [e["event"] for e in logs] == ["usage_ledger_write_failed"]
