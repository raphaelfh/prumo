"""``by_index`` leaves no setting behind for the statements that come after it."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.row_lookup import by_index


async def _setting(db: AsyncSession) -> str:
    return str(await db.scalar(text("SHOW enable_seqscan")))


async def _nothing_wrong(db: AsyncSession) -> None:
    async with by_index(db):
        assert await _setting(db) == "off"


async def _python_error(db: AsyncSession) -> None:
    with pytest.raises(LookupError):
        async with by_index(db):
            raise LookupError


async def _statement_undone_inside(db: AsyncSession) -> None:
    with pytest.raises(DBAPIError):
        async with by_index(db):
            async with db.begin_nested():
                await db.execute(text("SELECT 1 / 0"))


async def _statement_undone_outside(db: AsyncSession) -> None:
    with pytest.raises(DBAPIError, match="division by zero"):
        async with db.begin_nested(), by_index(db):
            await db.execute(text("SELECT 1 / 0"))


@pytest.mark.parametrize(
    "read", [_nothing_wrong, _python_error, _statement_undone_inside, _statement_undone_outside]
)
async def test_the_setting_ends_with_the_block(
    db_session: AsyncSession, read: Callable[[AsyncSession], Awaitable[None]]
) -> None:
    """The transaction goes on after each of these, and its next statements plan as usual."""
    await read(db_session)
    assert await _setting(db_session) == "on"
