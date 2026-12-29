"""Reading, for each row of one table, what other tables say of it: one index lookup a row.

Statistics lie whenever a project is new: a vacuum in the middle of an import leaves "no rows" on
a table of thousands. Reading a whole index then costs as much, to Postgres, as one lookup in it,
so a join, or a subquery it may turn into one, can pair every row with every other (30 s for
10,000 answers). The shapes here leave it one table and one key at a time.

Knows no model; never import a repository here.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Collection
from contextlib import asynccontextmanager, suppress
from typing import Any, TypeVar
from uuid import UUID

from sqlalchemy import ColumnElement, TextClause, literal, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import DeclarativeBase, InstrumentedAttribute, aliased

_M = TypeVar("_M", bound=DeclarativeBase)


def _planner(seqscan: str, plan: str) -> TextClause:
    """Both settings in one statement, to the end of the transaction. NULL is the usual value."""
    return text(
        f"SELECT set_config('enable_seqscan', {seqscan}, true),"
        f" set_config('plan_cache_mode', {plan}, true)"
    )


_BY_INDEX = _planner("'off'", "'force_custom_plan'")
_USUAL = _planner("NULL", "NULL")

# So many rows may each read a whole table: 20 ms where it holds 20,000 verdicts.
_FEW = 20


def looked_up(*where: ColumnElement[bool]) -> ColumnElement[bool]:
    """An EXISTS run row by row: OFFSET 0 stops Postgres from turning it into a join, or into a
    set read whole.

    Ask it of ONE table, by the key that points at the outer row; what hangs on that row in turn
    is another ``looked_up`` inside. Where the table has an index on the project alone, compare
    the project with ``is_not_distinct_from``: the columns are never null, so it means equal, but
    no index serves it. That leaves the key's index, which finds a few rows, and not the
    project's, which finds every row of the project each time.
    """
    return select(literal(1)).where(*where).offset(0).exists()


def rows_of(model: type[_M], key: str, owner: InstrumentedAttribute[Any]) -> type[_M]:
    """The ``model`` rows whose ``key`` is the ``owner`` of the row they are joined to.

    ``.join(rows, true())`` it, and ask anything else in the WHERE: OFFSET 0 keeps that out of
    the lookup, so no other index is taken for it.
    """
    row = aliased(model)
    found = select(row).where(getattr(row, key) == owner).offset(0).lateral()
    return aliased(model, found)


@asynccontextmanager
async def by_index(
    db: AsyncSession, *, among: Collection[UUID] | None = None
) -> AsyncIterator[None]:
    """The statements inside look rows up by an index, never by reading the whole table each time.

    With statistics that expect a few rows in a large table, its index can seem dearer to
    Postgres than the table: 48 s for the 20,000 records of a check, under the project lock. It
    does not choose among the indexes: the shapes above do. Two statements more, so wrap a read
    of many rows, and do not nest it. A read of the rows ``among`` some ids says so: a few of
    them are read as usual.

    Each is planned for its own values too. The plan Postgres keeps for a statement it has seen
    five times compares every row with every id of an ``any_of`` list, one after the other.
    """
    if among is not None and len(among) <= _FEW:
        yield
        return
    await db.execute(_BY_INDEX)
    try:
        yield
    except Exception:
        # The caller may go on with the transaction. One that Postgres aborted takes no statement,
        # and its rollback undoes the setting.
        with suppress(SQLAlchemyError):
            await db.execute(_USUAL)
        raise
    await db.execute(_USUAL)
