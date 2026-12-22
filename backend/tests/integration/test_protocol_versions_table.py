"""``protocol_versions`` (migration 0105): insert-only, cascade-deleted, API-only.

Every statement is raw SQL on purpose: the table is the contract, not the model.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import project_delete_service
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project

_TABLE = "public.protocol_versions"

_INSERT = text(
    "INSERT INTO public.protocol_versions "
    "(id, project_id, number, origin, author_id, note, agent_connection_id, agent_name, "
    "restored_from, protocol_revision, snapshot, changed_fields) "
    "VALUES (gen_random_uuid(), :project_id, :number, :origin, :author_id, :note, "
    ":agent_connection_id, :agent_name, :restored_from, :protocol_revision, "
    "CAST(:snapshot AS jsonb), CAST(:changed_fields AS text[]))"
)


async def _insert(db: AsyncSession, project_id: UUID, **over: Any) -> None:
    """One raw row; defaults to a valid ``baseline`` number 1."""
    params: dict[str, Any] = {
        "project_id": str(project_id),
        "number": 1,
        "origin": "baseline",
        "author_id": None,
        "note": None,
        "agent_connection_id": None,
        "agent_name": None,
        "restored_from": None,
        "protocol_revision": 1,
        "snapshot": json.dumps({"picots_enabled": False}),
        "changed_fields": [],
    }
    params.update(over)
    await db.execute(_INSERT, params)
    await db.flush()


async def _count(db: AsyncSession, project_id: UUID) -> int:
    result = await db.execute(
        text(f"SELECT count(*) FROM {_TABLE} WHERE project_id = :p"), {"p": str(project_id)}
    )
    return int(result.scalar_one())


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE public.protocol_versions SET note = 'x' WHERE project_id = :p",
        "DELETE FROM public.protocol_versions WHERE project_id = :p",
    ],
    ids=["update", "delete"],
)
async def test_a_version_cannot_be_changed_even_by_the_owner_role(
    db_session: AsyncSession, sql: str
) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    before = (
        await db_session.execute(
            text(f"SELECT * FROM {_TABLE} WHERE project_id = :p"), {"p": str(project_id)}
        )
    ).one()

    with pytest.raises(DBAPIError, match="protocol_versions is insert-only"):
        async with db_session.begin_nested():
            await db_session.execute(text(sql), {"p": str(project_id)})

    after = (
        await db_session.execute(
            text(f"SELECT * FROM {_TABLE} WHERE project_id = :p"), {"p": str(project_id)}
        )
    ).one()
    assert after == before


@pytest.mark.asyncio
async def test_deleting_the_project_removes_its_versions(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    await _insert(
        db_session, project_id, number=2, origin="edit", author_id=str(SEED.primary_profile)
    )
    assert await _count(db_session, project_id) == 2

    await project_delete_service.delete_project_row(db_session, project_id)

    assert await _count(db_session, project_id) == 0


@pytest.mark.asyncio
async def test_a_number_is_unique_per_project(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    other_id = await make_project(db_session)
    await _insert(db_session, project_id)

    with pytest.raises(IntegrityError, match="uq_protocol_versions_project_number"):
        async with db_session.begin_nested():
            await _insert(db_session, project_id)

    await _insert(db_session, other_id)
    assert await _count(db_session, other_id) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("over", "constraint"),
    [
        (
            {"number": 2, "origin": "approved", "author_id": str(SEED.primary_profile)},
            "ck_protocol_versions_origin",
        ),
        ({"number": 2}, "ck_protocol_versions_baseline_first"),
        ({"author_id": str(SEED.primary_profile)}, "ck_protocol_versions_author_shape"),
        (
            {
                "number": 2,
                "origin": "edit",
                "author_id": str(SEED.primary_profile),
                "note": "x" * 501,
            },
            "ck_protocol_versions_note_len",
        ),
        (
            {"number": 2, "origin": "agent", "author_id": str(SEED.primary_profile)},
            "ck_protocol_versions_agent_shape",
        ),
        (
            {"number": 2, "origin": "restore", "author_id": str(SEED.primary_profile)},
            "ck_protocol_versions_restored_shape",
        ),
    ],
    ids=["origin", "baseline_first", "author_shape", "note_len", "agent_shape", "restored_shape"],
)
async def test_shape_checks(
    db_session: AsyncSession, over: dict[str, Any], constraint: str
) -> None:
    project_id = await make_project(db_session)

    with pytest.raises(IntegrityError, match=constraint):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, **over)


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["authenticated", "anon"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
async def test_clients_hold_no_privilege(
    db_session: AsyncSession, role: str, privilege: str
) -> None:
    granted = (
        await db_session.execute(
            text("SELECT has_table_privilege(:role, :table, :privilege)"),
            {"role": role, "table": _TABLE, "privilege": privilege},
        )
    ).scalar_one()
    assert granted is False, f"{role} holds {privilege} on {_TABLE}"


@pytest.mark.asyncio
async def test_policy_floor_denies_a_manager_even_with_select_granted(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    owner_count = (await db_session.execute(text(f"SELECT count(*) FROM {_TABLE}"))).scalar_one()
    assert owner_count >= 1, "the fixture row must be visible to the table owner"
    await db_session.commit()

    try:
        await db_session.execute(text(f"GRANT SELECT ON {_TABLE} TO authenticated"))
        await db_session.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(SEED.primary_profile), "role": "authenticated"})},
        )
        await db_session.execute(text("SET LOCAL ROLE authenticated"))
        seen = (await db_session.execute(text(f"SELECT count(*) FROM {_TABLE}"))).scalar_one()
    finally:
        await db_session.rollback()

    assert seen == 0, "deny_all is not the floor: a manager JWT read protocol_versions"
