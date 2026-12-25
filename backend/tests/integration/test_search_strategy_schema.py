"""search_strategies (migration 0112): constraints, one per project, cascade, RLS and privileges."""

from __future__ import annotations

import json
from typing import Any, NamedTuple
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.search_strategy import SearchStrategy
from app.services.project_delete_service import delete_project_row
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
MEMBER = SEED.reviewer_profile
_TABLE = "public.search_strategies"

Factory = async_sessionmaker[AsyncSession]


async def _strategy(db: AsyncSession, project_id: UUID, **fields: Any) -> SearchStrategy:
    values: dict[str, Any] = {"document": {}, "created_by": MANAGER, "updated_by": MANAGER} | fields
    row = SearchStrategy(project_id=project_id, **values)
    db.add(row)
    await db.flush()
    return row


# ----------------------------- constraints -----------------------------


@pytest.mark.parametrize(
    ("constraint", "bad", "good"),
    [
        ("row_version", {"row_version": 0}, {"row_version": 1}),
        ("document", {"document": []}, {"document": {}}),
    ],
)
async def test_each_check_refuses_a_bad_row_and_accepts_a_good_one(
    db_session: AsyncSession, constraint: str, bad: dict[str, Any], good: dict[str, Any]
) -> None:
    project_id = await make_project(db_session)
    with pytest.raises(IntegrityError, match=f'"ck_search_strategies_{constraint}"'):
        async with db_session.begin_nested():
            await _strategy(db_session, project_id, **bad)
    assert (await _strategy(db_session, project_id, **good)).row_version == 1


async def test_a_project_has_one_strategy(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _strategy(db_session, project_id)
    with pytest.raises(IntegrityError, match="search_strategies_project_id_key"):
        async with db_session.begin_nested():
            await _strategy(db_session, project_id)


async def test_deleting_the_project_deletes_its_strategy(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid, session_factory() as session:
        await _strategy(session, pid)
        await session.commit()

        await delete_project_row(session, pid)
        await session.commit()

        query = select(func.count()).select_from(SearchStrategy)
        assert await session.scalar(query.where(SearchStrategy.project_id == pid)) == 0


# ----------------------------- RLS and privileges -----------------------------


class Outcome(NamedTuple):
    rows: int
    error: str | None


async def _attempt(
    db: AsyncSession,
    *,
    user_id: UUID,
    sql: str,
    params: dict[str, Any],
    role: str = "authenticated",
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back."""
    await db.commit()
    try:
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": role})},
        )
        await db.execute(text(f"SET LOCAL ROLE {role}"))
        result = await db.execute(text(sql), params)
        rows = result.scalar_one() if result.returns_rows else result.rowcount
        return Outcome(rows=int(rows), error=None)
    except DBAPIError as exc:
        return Outcome(rows=0, error=str(exc.orig))
    finally:
        await db.rollback()


async def _seeded(db: AsyncSession, role: str = "viewer") -> UUID:
    """A project with its strategy, and ``MEMBER`` in it under ``role``."""
    project_id = await make_project(db)
    await db.execute(
        text(
            "INSERT INTO public.project_members (id, project_id, user_id, role) "
            "VALUES (gen_random_uuid(), :p, :u, CAST(:r AS project_member_role))"
        ),
        {"p": str(project_id), "u": str(MEMBER), "r": role},
    )
    await _strategy(db, project_id)
    return project_id


_COUNT = f"SELECT count(*) FROM {_TABLE} WHERE project_id = :p"


async def test_a_member_reads_and_a_stranger_does_not(db_session: AsyncSession) -> None:
    params = {"p": str(await _seeded(db_session))}
    member = await _attempt(db_session, user_id=MEMBER, sql=_COUNT, params=params)
    stranger = await _attempt(db_session, user_id=SEED.outsider_profile, sql=_COUNT, params=params)
    assert member == Outcome(rows=1, error=None)
    assert stranger == Outcome(rows=0, error=None)


_WRITES = {
    "INSERT": f"INSERT INTO {_TABLE} (project_id, document, created_by, updated_by) "
    "VALUES (:p, '{}', :u, :u)",
    "UPDATE": f"UPDATE {_TABLE} SET row_version = 2 WHERE project_id = :p",
    "DELETE": f"DELETE FROM {_TABLE} WHERE project_id = :p",
}


@pytest.mark.parametrize(
    ("role", "sql"),
    [("authenticated", sql) for sql in _WRITES.values()] + [("anon", _COUNT)],
    ids=[*_WRITES, "anon SELECT"],
)
async def test_no_client_role_writes(db_session: AsyncSession, role: str, sql: str) -> None:
    project_id = await _seeded(db_session, "reviewer")
    params = {"p": str(project_id), "u": str(MEMBER)}
    outcome = await _attempt(db_session, user_id=MEMBER, sql=sql, params=params, role=role)
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


async def test_there_is_one_select_policy(db_session: AsyncSession) -> None:
    rows = await db_session.execute(
        text(
            "SELECT policyname, cmd, roles::text[] FROM pg_policies "
            "WHERE schemaname = 'public' AND tablename = 'search_strategies'"
        )
    )
    assert [tuple(row) for row in rows] == [
        ("search_strategies_select", "SELECT", ["authenticated"])
    ]
