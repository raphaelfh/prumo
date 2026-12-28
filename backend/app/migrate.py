"""``python -m app.migrate``: the upgrade ``prumo-web`` runs at every boot.

``alembic upgrade head``, tried again when a lock was in its way. A migration gives up
after its own ``lock_timeout``, and the worker of the previous version may hold a table
longer than that while it waits for an answer from outside. All pending migrations run in
one transaction, so a failed attempt leaves nothing behind. Any other error ends the boot
at once.
"""

from __future__ import annotations

import re
import sys
import time
import traceback
from collections.abc import Callable, Iterator

from sqlalchemy.exc import DBAPIError, StatementError

from alembic import command
from app.core.logging import configure_logging, get_logger
from app.core.schema_version import alembic_config

logger = get_logger(__name__)

#: lock_not_available (what ``lock_timeout`` raises) and deadlock_detected.
_LOCK_SQLSTATES = frozenset({"55P03", "40P01"})
MAX_ATTEMPTS = 6
#: With the 10 s each attempt waits for its lock, about 2 minutes in all: a new container
#: has a limited time to become healthy.
WAIT_S = 10.0
_PASSWORD_IN_URL = re.compile(r"(://[^:/@\s]*:)\S+(@)")


def _chain(exc: BaseException) -> Iterator[BaseException]:
    seen: set[int] = set()
    link: BaseException | None = exc
    while link is not None and id(link) not in seen:
        seen.add(id(link))
        yield link
        link = link.__cause__ or link.__context__


def _print_failure(exc: Exception) -> None:
    """The traceback, without the values of a statement or the password of an address."""
    for link in _chain(exc):
        if isinstance(link, StatementError):
            link.hide_parameters = True
    shown = "".join(traceback.format_exception(exc))
    print(_PASSWORD_IN_URL.sub(r"\1***\2", shown), file=sys.stderr)


def main(sleep: Callable[[float], None] = time.sleep) -> int:
    attempt = 1
    while True:
        try:
            command.upgrade(alembic_config(), "head")
            return 0
        except Exception as exc:
            sqlstate = getattr(exc.orig, "sqlstate", None) if isinstance(exc, DBAPIError) else None
            if sqlstate not in _LOCK_SQLSTATES:
                _print_failure(exc)
                return 1
        if attempt == MAX_ATTEMPTS:
            logger.error("migration_gave_up", attempt=attempt, sqlstate=sqlstate)
            return 1
        logger.warning(
            "migration_lock_busy",
            attempt=attempt,
            max_attempts=MAX_ATTEMPTS,
            sqlstate=sqlstate,
            next_attempt_in_s=WAIT_S,
        )
        sleep(WAIT_S)
        attempt += 1


if __name__ == "__main__":
    configure_logging(traced=False)
    sys.exit(main())
