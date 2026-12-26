"""The worker starts to consume only when the database has the schema of its image.

Web migrates, the worker does not, and a deploy starts both at once. A worker on an
older schema can only fail the jobs it takes, so it waits, without a limit, and the
messages stay in Redis.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

from app.core.config import settings
from app.core.logging import get_logger
from app.core.schema_version import read_schema_version

logger = get_logger(__name__)

LOOK_EVERY_S = 5.0
LOG_EVERY_S = 60.0


def wait_for_schema(
    *,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Return once the database is at this image's Alembic head, or ahead of it.

    A database that cannot be read is waited for in the same way. With
    ``SUPABASE_ENV=local`` it looks once, warns and returns: nothing there migrates
    the database while a worker waits.
    """
    started = clock()
    logged_at: float | None = None
    while True:
        why: dict[str, Any]
        try:
            # The URL its tasks use: the worker may have no direct one.
            version = read_schema_version(str(settings.DATABASE_URL))
        except Exception as exc:  # its text can hold the address
            why = {"error_type": type(exc).__name__}
        else:
            waited_s = round(clock() - started)
            if version.unknown:
                logger.warning(
                    "worker_schema_ahead",
                    unknown_revisions=sorted(version.unknown),
                    waited_s=waited_s,
                )
                return
            if not version.pending:
                if logged_at is not None:
                    logger.info("worker_schema_ready", waited_s=waited_s)
                return
            why = {"pending_revisions": sorted(version.pending)}

        if settings.supabase_env == "local":
            logger.warning("worker_schema_not_ready_local", **why)
            return
        now = clock()
        if logged_at is None or now - logged_at >= LOG_EVERY_S:
            logger.warning("worker_schema_waiting", waited_s=round(now - started), **why)
            logged_at = now
        sleep(LOOK_EVERY_S)
