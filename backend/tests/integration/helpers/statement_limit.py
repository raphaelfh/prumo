"""A limit on the time of each statement of a read, which only a bad plan runs into."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from typing import TypeVar

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

_CANCELLED = "57014"

T = TypeVar("T")


async def read_within(
    db: AsyncSession,
    limit: str,
    read: Callable[[], Awaitable[T]],
    *,
    pauses: Sequence[float] = (5, 35),
) -> T:
    """What ``read`` gives, when none of its statements takes longer than ``limit``.

    A shared runner stands still for 5 to 37 s now and then, and the limit then cancels a good
    query. So a cancelled read is tried again, each time in a savepoint, after ``pauses``
    seconds, which outlast such a stall. A bad plan is cancelled every time, and its error is
    raised. Nothing outside ``read`` has the limit.
    """

    async def attempt() -> T:
        async with db.begin_nested():
            await db.execute(text(f"SET LOCAL statement_timeout = '{limit}'"))
            found = await read()
            await db.execute(text("SET LOCAL statement_timeout TO DEFAULT"))
            return found

    for pause in pauses:
        try:
            return await attempt()
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) != _CANCELLED:
                raise
        await asyncio.sleep(pause)
    return await attempt()
