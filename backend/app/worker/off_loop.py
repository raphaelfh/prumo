"""Where a blocking call to the queue runs: off the event loop, and waited for a bounded time.

The pool is the calls' own and has a fixed size, so a broker that hangs can hold
``CALL_THREADS`` threads and no more. A call that finds no free thread in time is dropped
before it starts.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from functools import partial
from typing import ParamSpec, TypeVar

from fastapi import status

from app.core.error_handler import AppError
from app.schemas.common import ApiErrorCode

P = ParamSpec("P")
T = TypeVar("T")

CALL_THREADS = 8
#: How long a request waits. Above the socket timeouts of ``publish``, so that a broker
#: that says nothing is usually reported by its own error.
CALL_SECONDS = 3.0

_pool = ThreadPoolExecutor(max_workers=CALL_THREADS, thread_name_prefix="queue-call")


class QueueNotAnsweringError(AppError):
    """The queue did not answer in time. What was asked of it may still happen."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.SERVICE_UNAVAILABLE.value,
            message="The background queue is unavailable. Please try again later.",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


async def off_loop(call: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """The answer of ``call``, run in the queue's threads; its own errors come through.

    Raises ``QueueNotAnsweringError`` after ``CALL_SECONDS``. The thread is not stopped:
    a publish that was given up may still arrive. A caller that is cancelled leaves the call
    where it is, even one that waits for a thread: what it queues is for a committed row.
    """
    in_context = partial(copy_context().run, partial(call, *args, **kwargs))
    running = asyncio.get_running_loop().run_in_executor(_pool, in_context)
    limit = asyncio.timeout(CALL_SECONDS)
    try:
        async with limit:
            return await asyncio.shield(running)
    except TimeoutError as exc:
        if limit.expired():
            running.cancel()
            raise QueueNotAnsweringError from exc
        raise
