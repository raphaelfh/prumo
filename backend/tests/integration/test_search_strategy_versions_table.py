"""``search_strategy_versions`` (migration 0116): insert-only, cascade-deleted, API-only.

Every statement is raw SQL on purpose: the table is the contract, not the model.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import project_delete_service
from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import attempt
from tests.integration.helpers.shared_fixtures import make_project

_TABLE = "public.search_strategy_versions"
_SELECT = text(f"SELECT * FROM {_TABLE} WHERE project_id = :p")
_INSERT = (
    f"INSERT INTO {_TABLE} (id, project_id, strategy_version, document, query_text, created_by) "
    "VALUES (gen_random_uuid(), :project_id, :strategy_version, CAST(:document AS jsonb), "
    ":query_text, :created_by)"
)


def _row(project_id: UUID, **over: Any) -> dict[str, Any]:
    """The parameters of one valid row."""
    params: dict[str, Any] = {
        "project_id": str(project_id),
        "strategy_version": 1,
        "document": "{}",
        "query_text": "asthma",
        "created_by": str(SEED.primary_profile),
    }
    params.update(over)
    return params


async def _insert(db: AsyncSession, project_id: UUID, **over: Any) -> None:
    await db.execute(text(_INSERT), _row(project_id, **over))
    await db.flush()


async def _rows(db: AsyncSession, project_id: UUID) -> list[Any]:
    return list((await db.execute(_SELECT, {"p": str(project_id)})).all())


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "statement",
    [
        f"UPDATE {_TABLE} SET query_text = 'other' WHERE project_id = :p",
        f"DELETE FROM {_TABLE} WHERE project_id = :p",
    ],
    ids=["update", "delete"],
)
async def test_a_row_is_never_changed_or_deleted(db_session: AsyncSession, statement: str) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    before = await _rows(db_session, project_id)

    with pytest.raises(DBAPIError, match="search_strategy_versions is insert-only") as refused:
        async with db_session.begin_nested():
            await db_session.execute(text(statement), {"p": str(project_id)})

    assert refused.value.orig.sqlstate == "42501"
    assert len(before) == 1
    assert await _rows(db_session, project_id) == before


@pytest.mark.asyncio
async def test_deleting_the_project_deletes_its_rows(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    await _insert(db_session, project_id, strategy_version=2)
    assert len(await _rows(db_session, project_id)) == 2

    await project_delete_service.delete_project_row(db_session, project_id)

    assert await _rows(db_session, project_id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("row", "constraint"),
    [
        ({"strategy_version": 0}, "ck_search_strategy_versions_strategy_version"),
        ({"document": "[]"}, "ck_search_strategy_versions_document"),
        ({"query_text": " \n\t "}, "ck_search_strategy_versions_query_text"),
    ],
    ids=["version_0", "array_document", "blank_query"],
)
async def test_a_bad_row_is_refused(
    db_session: AsyncSession, row: dict[str, Any], constraint: str
) -> None:
    project_id = await make_project(db_session)

    with pytest.raises(IntegrityError, match=constraint):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, **row)


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["anon", "authenticated"])
async def test_clients_cannot_reach_it(db_session: AsyncSession, role: str) -> None:
    project_id = await make_project(db_session)
    refusal = "permission denied for table search_strategy_versions"

    read = await attempt(
        db_session,
        user_id=SEED.primary_profile,
        role=role,
        sql=f"SELECT count(*) FROM {_TABLE}",
    )
    write = await attempt(
        db_session,
        user_id=SEED.primary_profile,
        role=role,
        sql=_INSERT,
        params=_row(project_id),
    )

    assert read.error is not None and refusal in read.error
    assert write.error is not None and refusal in write.error
