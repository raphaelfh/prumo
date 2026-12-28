"""The one queue availability probe every enqueueing endpoint asks."""

from __future__ import annotations

import threading
from unittest.mock import AsyncMock, patch

import pytest
from celery.signals import heartbeat_sent

from app.worker import celery_app as worker
from app.worker import queue_health
from app.worker.off_loop import QueueNotAnsweringError


def test_queue_is_available_when_the_ping_answers() -> None:
    with patch.object(queue_health, "Redis") as redis_cls:
        redis_cls.from_url.return_value.ping.return_value = True
        assert queue_health.is_queue_available() is True
    kwargs = redis_cls.from_url.call_args.kwargs
    assert kwargs == {"socket_connect_timeout": 0.25, "socket_timeout": 0.25}


def test_queue_is_unavailable_when_the_ping_raises() -> None:
    with patch.object(queue_health, "Redis") as redis_cls:
        redis_cls.from_url.return_value.ping.side_effect = ConnectionError("down")
        assert queue_health.is_queue_available() is False


def test_a_worker_heartbeat_leaves_a_sign_that_expires() -> None:
    assert worker is not None  # imported for its signal handler
    with patch.object(queue_health, "Redis") as redis_cls:
        heartbeat_sent.send(sender=None)
    redis_cls.from_url.return_value.set.assert_called_once_with(
        queue_health._ALIVE_KEY, "1", ex=queue_health.ALIVE_SECONDS
    )


def test_a_worker_is_alive_while_its_sign_is_there() -> None:
    with patch.object(queue_health, "Redis") as redis_cls:
        redis_cls.from_url.return_value.exists.return_value = 1
        assert queue_health.is_worker_alive() is True
        redis_cls.from_url.return_value.exists.return_value = 0
        assert queue_health.is_worker_alive() is False


def test_a_broker_that_is_down_means_no_worker_and_never_stops_one() -> None:
    with patch.object(queue_health, "Redis") as redis_cls:
        redis_cls.from_url.side_effect = ConnectionError("down")
        assert queue_health.is_worker_alive() is False
        queue_health.mark_worker_alive()


@pytest.mark.parametrize(
    ("ask", "blocking"),
    [("queue_available", "is_queue_available"), ("worker_alive", "is_worker_alive")],
)
@pytest.mark.parametrize("answer", [True, False])
async def test_async_code_asks_off_the_event_loop(
    monkeypatch: pytest.MonkeyPatch, ask: str, blocking: str, answer: bool
) -> None:
    threads: list[int] = []

    def probe() -> bool:
        threads.append(threading.get_ident())
        return answer

    monkeypatch.setattr(queue_health, blocking, probe)

    assert await getattr(queue_health, ask)() is answer
    assert threads != [threading.get_ident()]


@pytest.mark.parametrize("ask", ["queue_available", "worker_alive"])
async def test_a_probe_without_a_free_thread_says_no(
    monkeypatch: pytest.MonkeyPatch, ask: str
) -> None:
    monkeypatch.setattr(queue_health, "off_loop", AsyncMock(side_effect=QueueNotAnsweringError))

    assert await getattr(queue_health, ask)() is False
