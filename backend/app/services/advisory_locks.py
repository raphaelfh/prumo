"""Transaction-scoped Postgres advisory locks shared across services.

Lives in its own module (not ``hitl_session_service``) so that
``run_lifecycle_service`` — which the session service imports — can take the
SAME (article_id, project_template_id) lock without a circular import. Every
run creator/resolver for a coordinate MUST use the same key derivation, or
they stop serializing against each other and the one-live-run invariant races.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

_LOCK_SQL = "SELECT pg_advisory_lock(hashtextextended(:k, 0))"
_TRY_LOCK_SQL = "SELECT pg_try_advisory_lock(hashtextextended(:k, 0))"
_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtextextended(:k, 0))"
#: Postgres ``lock_not_available`` — what ``lock_timeout`` raises on a wait.
_LOCK_NOT_AVAILABLE = "55P03"


async def take_advisory_xact_lock(db: AsyncSession, left: UUID, right: UUID) -> None:
    """Take a transaction-scoped advisory lock keyed by (left, right).

    Uses Postgres' built-in ``hashtextextended`` to derive a bigint
    fingerprint from the UUID pair — Postgres treats the result as a
    signed bigint, which is exactly what ``pg_advisory_xact_lock(bigint)``
    wants. The lock is released automatically on commit/rollback.
    """
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"{left}:{right}"},
    )


def engine_behind(db: AsyncSession) -> AsyncEngine:
    """The engine behind ``db`` — a session may be bound to either an engine or a connection."""
    bind = db.bind
    if isinstance(bind, AsyncConnection):
        return bind.engine
    return bind


@asynccontextmanager
async def only_runner(engine: AsyncEngine, key: str) -> AsyncIterator[bool]:
    """Whether nobody else runs ``key``, asked without waiting; held for the whole block.

    On a connection of its own that commits each statement, so that no transaction stays
    open however long the block takes. The lock belongs to the connection: a process that
    dies gives it back.
    """
    params = {"k": key}
    async with engine.connect() as conn:
        await conn.execution_options(isolation_level="AUTOCOMMIT")
        alone = bool((await conn.execute(text(_TRY_LOCK_SQL), params)).scalar_one())
        try:
            yield alone
        finally:
            if alone:
                await conn.execute(text(_UNLOCK_SQL), params)


@asynccontextmanager
async def session_advisory_lock(
    engine: AsyncEngine, key: str, *, timeout_ms: int
) -> AsyncIterator[bool]:
    """Hold the session advisory lock ``key`` for the whole block, on one pinned backend.

    Yields whether the lock was taken. The connection is never committed,
    so its backend session — and the lock with it — survives every commit
    the caller's own session makes. Closing the connection would release the lock on
    its own; the explicit unlock keeps a POOLED connection from going back to
    the pool still holding it, and runs only on the path that acquired it.
    """
    params = {"k": key}
    async with engine.connect() as lock_conn:
        # Bounded wait. `lock_timeout` does apply to advisory locks.
        await lock_conn.execute(text(f"SET lock_timeout = {int(timeout_ms)}"))
        try:
            await lock_conn.execute(text(_LOCK_SQL), params)
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) != _LOCK_NOT_AVAILABLE:
                raise
            yield False
            return
        try:
            yield True
        finally:
            await lock_conn.execute(text(_UNLOCK_SQL), params)
