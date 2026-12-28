"""The queue probes: every endpoint that enqueues asks the first one before it writes.

Async code awaits ``queue_available`` and ``worker_alive``; the calls they make block.

The broker answering says nothing about who consumes: with the worker down, a
message waits in Redis unseen. The worker leaves a sign of life there while it
runs, and work that expires in the queue asks for it too.
"""

from __future__ import annotations

from redis import Redis

from app.core.config import settings
from app.worker.off_loop import QueueNotAnsweringError, off_loop

_ALIVE_KEY = "prumo:worker:alive"
# Longer than a restart or a redeploy of the worker, during which the queue may fill.
ALIVE_SECONDS = 180


class QueueUnavailableError(Exception):
    """The queue did not answer the probe; nothing was written."""


def _redis() -> Redis:
    return Redis.from_url(settings.REDIS_URL, socket_connect_timeout=0.25, socket_timeout=0.25)


def is_queue_available() -> bool:
    """True when the broker answers a ping within a quarter second."""
    try:
        _redis().ping()
        return True
    except Exception:
        return False


def is_worker_alive() -> bool:
    """True when the broker answers and a worker gave a sign of life in the last minutes."""
    try:
        return bool(_redis().exists(_ALIVE_KEY))
    except Exception:
        return False


async def queue_available() -> bool:
    """``is_queue_available`` without holding the event loop."""
    try:
        return await off_loop(is_queue_available)
    except QueueNotAnsweringError:
        return False


async def worker_alive() -> bool:
    """``is_worker_alive`` without holding the event loop."""
    try:
        return await off_loop(is_worker_alive)
    except QueueNotAnsweringError:
        return False


def mark_worker_alive() -> None:
    """The worker's sign of life. A broker that does not answer is the worker's to report."""
    try:
        _redis().set(_ALIVE_KEY, "1", ex=ALIVE_SECONDS)
    except Exception:
        return
