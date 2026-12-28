"""Publishing to a queue that hangs: bounded, off the event loop, in a fixed number of threads.

The broker of these tests answers PING and then says nothing. No test measures time: another
request answers *while* a publish waits, which the broker itself says (``stalled``).
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Awaitable, Callable, Generator
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from types import ModuleType
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import pytest
from celery._state import _task_stack
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from kombu import Connection
from kombu.exceptions import EncodeError, OperationalError

from app.core.config import settings
from app.worker import off_loop as off_loop_module
from app.worker import publish as publish_module
from app.worker import queue_health
from app.worker.celery_app import celery_app
from app.worker.off_loop import CALL_THREADS, QueueNotAnsweringError, off_loop
from app.worker.publish import publish, publish_now, read_job, revoke_job
from app.worker.tasks import (
    duplicate_tasks,
    extraction_batch_tasks,
    protocol_draft_tasks,
    screening_ai_tasks,
    screening_order_tasks,
)
from app.worker.tasks.export_tasks import export_articles_task
from app.worker.tasks.protocol_draft_tasks import kick_protocol_draft, run_protocol_draft_task
from tests.fakes.silent_broker import SilentBroker, silent_broker


@pytest.fixture
def broker(monkeypatch: pytest.MonkeyPatch) -> Generator[SilentBroker, None, None]:
    with silent_broker() as silent:
        monkeypatch.setattr(settings, "REDIS_URL", silent.url)
        monkeypatch.setattr(
            celery_app,
            "connection_for_write",
            lambda **options: Connection(silent.url, **options),
        )
        yield silent


@pytest.fixture
def no_time_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    """The broker waits until the test lets go: nothing here depends on a clock."""
    monkeypatch.setattr(off_loop_module, "CALL_SECONDS", 120)
    monkeypatch.setitem(publish_module._ONE_TRY, "socket_timeout", 120)


@pytest.fixture
def in_a_worker(monkeypatch: pytest.MonkeyPatch) -> Generator[None, None, None]:
    """The code under test is called from a task that a worker runs."""
    monkeypatch.setattr(publish_module, "_WORKER_PAUSES", (0, 0))
    run_protocol_draft_task.push_request(called_directly=False)
    _task_stack.push(run_protocol_draft_task)
    try:
        yield
    finally:
        _task_stack.pop()
        run_protocol_draft_task.pop_request()


@pytest.mark.usefixtures("no_time_limit")
async def test_another_request_answers_while_a_publish_waits(broker: SilentBroker) -> None:
    app = FastAPI()

    @app.post("/kick")
    async def kick() -> dict[str, bool]:
        return {"queued": await kick_protocol_draft(uuid4())}

    @app.get("/other")
    async def other() -> dict[str, bool]:
        return {"ok": True}

    assert queue_health.is_queue_available() is True  # the probe is no protection
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        waiting = asyncio.create_task(client.post("/kick"))
        assert await asyncio.to_thread(broker.stalled.wait, 60)

        assert (await client.get("/other")).json() == {"ok": True}
        assert not waiting.done()

        broker.close()
        assert (await waiting).json() == {"queued": False}


async def test_a_silent_broker_ends_the_publish_by_itself(broker: SilentBroker) -> None:
    """The socket's limit, with no help from the waiter: the thread is free again."""
    with pytest.raises(Exception, match="(?i)time"):
        await asyncio.to_thread(publish_now, run_protocol_draft_task, ("x",))
    assert broker.unanswered.count(b"EXEC") <= 1  # tried once


@pytest.mark.usefixtures("broker")
async def test_a_publish_never_subscribes_to_the_result() -> None:
    """Celery would, over a connection whose limits are its own, and not publish until then."""
    assert export_articles_task.ignore_result is not True
    subscribed = AsyncMock()
    with (
        patch("celery.backends.redis.ResultConsumer.consume_from", subscribed),
        pytest.raises(Exception, match="(?i)time"),
    ):
        await asyncio.to_thread(publish_now, export_articles_task, ("p", [], [], "none", "u"))
    subscribed.assert_not_called()


@pytest.mark.usefixtures("broker")
async def test_reading_or_cancelling_a_job_that_cannot_be_reached_is_503() -> None:
    with pytest.raises(QueueNotAnsweringError) as cancelled:
        await revoke_job(str(uuid4()))
    with (
        patch("celery.result.AsyncResult", side_effect=ConnectionError("down")),
        pytest.raises(QueueNotAnsweringError) as read,
    ):
        await read_job(str(uuid4()))
    assert cancelled.value.status_code == read.value.status_code == 503


async def test_a_silent_broker_ends_a_cancel_by_itself(broker: SilentBroker) -> None:
    """As a publish does, and it is tried once: Celery's own mailbox would try again."""
    with pytest.raises(Exception, match="(?i)time"):
        await asyncio.to_thread(publish_module._revoke_now, "job-1")
    assert broker.unanswered == [b"PUBLISH"]


async def test_a_cancel_stops_a_job_that_already_runs() -> None:
    with patch("app.worker.publish.Control.revoke") as revoke:
        await revoke_job("job-1")
    assert revoke.call_args.args == ("job-1",)
    assert revoke.call_args.kwargs["terminate"] is True


@pytest.mark.parametrize(("state", "result"), [("SUCCESS", {"a": 1}), ("STARTED", None)])
async def test_a_job_has_its_result_once_it_is_over(state: str, result: object) -> None:
    with patch("celery.result.AsyncResult") as found:
        found.return_value.state = state
        found.return_value.result = {"a": 1}
        job = await read_job("job-1")
    assert (job.state, job.result) == (state, result)


def test_the_result_store_has_time_limits() -> None:
    assert celery_app.conf.redis_socket_connect_timeout == 1.0
    assert celery_app.conf.redis_socket_timeout == 5.0


async def test_a_publish_is_one_try_with_an_id_of_its_own() -> None:
    with patch.object(run_protocol_draft_task, "apply_async") as apply_async:
        job_id = await publish(run_protocol_draft_task, ("draft",))
        named = await publish(run_protocol_draft_task, kwargs={"a": 1}, task_id="job-1")
    first, second = (call.kwargs for call in apply_async.call_args_list)
    assert (first["args"], first["kwargs"], first["task_id"]) == (("draft",), {}, job_id)
    assert UUID(job_id)
    assert (second["args"], second["kwargs"], second["task_id"]) == ((), {"a": 1}, "job-1")
    assert named == "job-1"
    for options in (first, second):
        assert options["retry"] is False
        assert options["connection"].transport_options == {
            "socket_connect_timeout": 1.0,
            "socket_timeout": 1.0,
            "max_retries": 0,
        } | dict(celery_app.conf.broker_transport_options or {})


async def test_the_synchronous_publish_refuses_the_event_loop() -> None:
    with (
        patch.object(run_protocol_draft_task, "apply_async") as apply_async,
        pytest.raises(RuntimeError, match="await publish"),
    ):
        publish_now(run_protocol_draft_task, ("draft",))
    apply_async.assert_not_called()


async def test_a_kick_that_was_given_up_answers_false(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        protocol_draft_tasks, "publish", AsyncMock(side_effect=QueueNotAnsweringError)
    )
    assert await kick_protocol_draft(uuid4()) is False


@pytest.mark.parametrize(
    ("module", "kick"),
    [
        (duplicate_tasks, lambda: duplicate_tasks.kick_duplicate_check(uuid4())),
        (extraction_batch_tasks, lambda: extraction_batch_tasks.kick_batch(uuid4())),
        (screening_ai_tasks, lambda: screening_ai_tasks.kick_screening_ai_run(uuid4())),
        (screening_order_tasks, lambda: screening_order_tasks.kick_sorting(uuid4(), uuid4())),
    ],
)
async def test_a_kick_that_fails_logs_no_traceback(
    monkeypatch: pytest.MonkeyPatch, module: ModuleType, kick: Callable[[], Awaitable[None]]
) -> None:
    """The broker's is some eighty frames, drawn on the event loop, and says nothing more."""
    log = MagicMock()
    monkeypatch.setattr(module, "logger", log)
    monkeypatch.setattr(module, "publish", AsyncMock(side_effect=OperationalError("away")))
    await kick()
    log.exception.assert_not_called()
    assert log.error.call_args.kwargs["error_type"] == "OperationalError"


async def test_a_hung_broker_holds_no_more_than_its_threads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """More calls than threads: the rest is given up and never runs."""
    pool = ThreadPoolExecutor(max_workers=CALL_THREADS)
    monkeypatch.setattr(off_loop_module, "_pool", pool)
    monkeypatch.setattr(off_loop_module, "CALL_SECONDS", 0.05)
    release, started = threading.Event(), []

    def hang(number: int) -> None:
        started.append(number)
        release.wait(60)

    asked = CALL_THREADS * 3
    try:
        answers = await asyncio.gather(
            *(off_loop(hang, n) for n in range(asked)), return_exceptions=True
        )
        assert [type(answer) for answer in answers] == [QueueNotAnsweringError] * asked
    finally:
        release.set()
        pool.shutdown(wait=True)
    assert len(started) <= CALL_THREADS


async def test_the_call_sees_the_context_and_its_own_errors_come_through() -> None:
    who: ContextVar[str] = ContextVar("who")
    who.set("me")
    assert await off_loop(who.get) == "me"

    def refuse(**_: Any) -> None:
        raise TimeoutError("its own")

    with pytest.raises(TimeoutError, match="its own"):
        await off_loop(refuse, reason="x")


async def test_a_request_that_is_cancelled_still_queues_its_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Its row is committed, and nobody is left to say that the work was not queued."""
    pool = ThreadPoolExecutor(max_workers=1)
    monkeypatch.setattr(off_loop_module, "_pool", pool)
    monkeypatch.setattr(off_loop_module, "CALL_SECONDS", 120)
    release, queued = threading.Event(), threading.Event()
    try:
        pool.submit(release.wait, 60)  # every thread is busy
        request = asyncio.create_task(off_loop(queued.set))
        await asyncio.sleep(0)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
    finally:
        release.set()
        pool.shutdown(wait=True)
    assert queued.is_set()


@pytest.mark.usefixtures("in_a_worker")
@pytest.mark.parametrize("error", [OperationalError("restarting"), QueueNotAnsweringError()])
async def test_a_worker_outlives_a_short_outage_of_the_queue(error: Exception) -> None:
    """No request waits there, and a lost message stops a whole batch until somebody looks."""
    with patch.object(
        run_protocol_draft_task, "apply_async", side_effect=[error, error, None]
    ) as apply_async:
        job_id = await publish(run_protocol_draft_task, ("draft",))
    assert [call.kwargs["task_id"] for call in apply_async.call_args_list] == [job_id] * 3


@pytest.mark.usefixtures("in_a_worker")
async def test_a_worker_gives_up_too() -> None:
    with (
        patch.object(
            run_protocol_draft_task, "apply_async", side_effect=OperationalError("away")
        ) as apply_async,
        pytest.raises(OperationalError),
    ):
        await publish(run_protocol_draft_task, ("draft",))
    assert apply_async.call_count == 3


@pytest.mark.usefixtures("in_a_worker")
async def test_a_message_that_cannot_be_written_is_not_tried_again() -> None:
    with (
        patch.object(
            run_protocol_draft_task, "apply_async", side_effect=EncodeError("a set")
        ) as apply_async,
        pytest.raises(EncodeError),
    ):
        await publish(run_protocol_draft_task, ("draft",))
    apply_async.assert_called_once()


async def test_a_request_tries_once() -> None:
    with (
        patch.object(
            run_protocol_draft_task, "apply_async", side_effect=OperationalError("away")
        ) as apply_async,
        pytest.raises(OperationalError),
    ):
        await publish(run_protocol_draft_task, ("draft",))
    apply_async.assert_called_once()
