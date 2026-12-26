"""The worker starts to consume only when the database has the schema of its image.

Web migrates, the worker does not, and a deploy starts both at once. A worker on an
older schema can only fail the jobs it takes, so it waits, without a limit. On a schema
newer than its image it stops: the revision it knows will not come back. Either way the
messages stay in Redis.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

from sqlalchemy.exc import OperationalError

from app.core.config import settings
from app.core.logging import get_logger
from app.core.schema_version import read_schema_version

logger = get_logger(__name__)

LOOK_EVERY_S = 5.0
LOG_EVERY_S = 60.0
_STOP_HINTS = {
    "worker_schema_ahead": "a newer image migrated the database: deploy the worker of that version",
    "worker_schema_unreadable": "waiting cannot heal this: check the image and DATABASE_URL",
}


def wait_for_schema(
    *,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Return once the database is at this image's Alembic head; behind it, wait.

    A database out of reach is waited for in the same way. What waiting cannot heal stops
    the worker (exit code 1): a database ahead of this image, or an error of the image or
    of its configuration.

    With ``SUPABASE_ENV=local`` it looks once, warns and returns, whatever it found: the
    worktrees of a machine share one database, which another branch may have moved ahead,
    and nothing there migrates it while a worker waits.
    """
    started = clock()
    logged_at: float | None = None
    while True:
        stop: str | None = None
        why: dict[str, Any]
        try:
            # The URL its tasks use: the worker may have no direct one.
            version = read_schema_version(str(settings.DATABASE_URL))
        except Exception as exc:  # only its type: its text can hold the address
            why = {"error_type": type(exc).__name__}
            if not isinstance(exc, OperationalError):
                stop = "worker_schema_unreadable"
        else:
            if version.unknown:
                why = {"unknown_revisions": sorted(version.unknown)}
                stop = "worker_schema_ahead"
            elif version.pending:
                why = {"pending_revisions": sorted(version.pending)}
            else:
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
