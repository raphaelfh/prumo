"""``by_index`` leaves no setting behind for the statements that come after it."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.row_lookup import by_index


async def _settings(db: AsyncSession) -> list[str]:
    names = ("enable_seqscan", "plan_cache_mode")
    return [str(await db.scalar(text(f"SHOW {name}"))) for name in names]


async def _nothing_wrong(db: AsyncSession) -> None:
    async with by_index(db):
        assert await _settings(db) == ["off", "force_custom_plan"]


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
async def test_the_settings_end_with_the_block(
    db_session: AsyncSession, read: Callable[[AsyncSession], Awaitable[None]]
) -> None:
    """The transaction goes on after each of these, and its next statements plan as usual."""
    await read(db_session)
    assert await _settings(db_session) == ["on", "auto"]


@pytest.mark.parametrize(("ids", "seqscan"), [(1, "on"), (20, "on"), (21, "off")])
async def test_a_read_among_a_few_ids_is_planned_as_usual(
    db_session: AsyncSession, ids: int, seqscan: str
) -> None:
    async with by_index(db_session, among=[uuid4() for _ in range(ids)]):
        assert (await _settings(db_session))[0] == seqscan
