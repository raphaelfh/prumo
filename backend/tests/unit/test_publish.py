"""Publishing to a queue that hangs: bounded, off the event loop, in a fixed number of threads.

The broker of these tests answers PING and then says nothing. No test measures time: another
request answers *while* a publish waits, which the broker itself says (``stalled``).
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from kombu import Connection

from app.core.config import settings
from app.worker import off_loop as off_loop_module
from app.worker import publish as publish_module
from app.worker import queue_health
from app.worker.celery_app import celery_app
from app.worker.off_loop import CALL_THREADS, QueueNotAnsweringError, off_loop
from app.worker.publish import publish, publish_now, read_job, revoke_job
from app.worker.tasks import protocol_draft_tasks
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
