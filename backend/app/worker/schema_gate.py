"""The worker starts to consume only when the database has the schema of its image.

Web migrates, the worker does not, and a deploy starts both at once. A worker on an
older schema can only fail the jobs it takes, so it waits, without a limit. On a schema
newer than its image it stops: the revision it knows will not come back. Either way the
messages stay in Redis.

It looks over the engine its tasks use, so it connects exactly when a task can.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from typing import Any

from app.core.config import settings
from app.core.logging import get_logger
from app.core.schema_version import current_revisions, image_revisions
from app.worker._runner import run_task
from app.worker._session import worker_engine

logger = get_logger(__name__)

LOOK_EVERY_S = 5.0
LOG_EVERY_S = 60.0
#: A server that does not answer must not hold back the next look. Only a name lookup
#: that hangs can: it runs in a thread, which asyncio.run joins for up to 5 minutes.
LOOK_TIMEOUT_S = 10.0
_STOP_HINTS = {
    "worker_schema_ahead": "a newer image migrated the database: deploy the worker of that version",
    "worker_schema_unreadable": "the Alembic scripts of this image cannot be read: build it again",
}


def read_revisions() -> frozenset[str]:
    """The revisions the database is at, over a connection of its own, closed on return."""

    async def run() -> frozenset[str]:
        async with (
            asyncio.timeout(LOOK_TIMEOUT_S),
            worker_engine() as engine,
            engine.connect() as connection,
        ):
            return await connection.run_sync(current_revisions)

    return run_task(run)


def _look() -> tuple[str | None, dict[str, Any]]:
    """The event that stops the worker, if one does, and why it cannot start: empty when it can.

    Of an error only its type is told: its text can hold the address.
    """
    try:
        image = image_revisions()
    except Exception as exc:
        return "worker_schema_unreadable", {"error_type": type(exc).__name__}
    try:
        version = image.compare(read_revisions())
    except Exception as exc:  # whatever it is, a task would meet it too
        return None, {"error_type": type(exc).__name__}
    if version.unknown:
        return "worker_schema_ahead", {"unknown_revisions": sorted(version.unknown)}
    if version.pending:
        return None, {"pending_revisions": sorted(version.pending)}
    return None, {}


def wait_for_schema(
    *,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Return once the database is at this image's Alembic head; behind it, wait.

    A connection that fails, for any reason, is waited for in the same way. Two things stop
    the worker (exit code 1): a database ahead of this image, and an image whose Alembic
    scripts cannot be read.

    With ``SUPABASE_ENV=local`` it looks once, warns and returns, whatever it found: the
    worktrees of a machine share one database, which another branch may have moved ahead,
    and nothing there migrates it while a worker waits.
    """
    started = clock()
    logged_at: float | None = None
    while True:
        stop, why = _look()
        if not why:
            if logged_at is not None:
                logger.info("worker_schema_ready", waited_s=round(clock() - started))
            return

        if settings.supabase_env == "local":
            logger.warning("worker_schema_not_ready_local", **why)
            return
        if stop:
            logger.error(stop, hint=_STOP_HINTS[stop], **why)
            raise SystemExit(1)
        now = clock()
        if logged_at is None or now - logged_at >= LOG_EVERY_S:
            logger.warning("worker_schema_waiting", waited_s=round(now - started), **why)
            logged_at = now
        sleep(LOOK_EVERY_S)
