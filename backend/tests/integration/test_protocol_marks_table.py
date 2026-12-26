"""``protocol_marks`` (migration 0113): insert-only, cascade-deleted, API-only.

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
from tests.integration.helpers.shared_fixtures import make_project

_TABLE = "public.protocol_marks"
_SELECT = text(f"SELECT * FROM {_TABLE} WHERE project_id = :p ORDER BY number")

_INSERT = text(
    "INSERT INTO public.protocol_marks "
    "(id, project_id, number, kind, version, reason, author_id, screening_begun, open_fields) "
    "VALUES (gen_random_uuid(), :project_id, :number, :kind, :version, :reason, :author_id, "
    ":screening_begun, CAST(:open_fields AS text[]))"
)


async def _project(db: AsyncSession, versions: int = 1) -> UUID:
    """A project with protocol versions 1..``versions``."""
    project_id = await make_project(db)
    for number in range(1, versions + 1):
        baseline = number == 1
        await db.execute(
            text(
                "INSERT INTO public.protocol_versions (id, project_id, number, origin, "
                "author_id, protocol_revision, snapshot, changed_fields) VALUES "
                "(gen_random_uuid(), :p, :n, :origin, :author, 1, '{}', '{}')"
            ),
            {
                "p": str(project_id),
                "n": number,
                "origin": "baseline" if baseline else "edit",
                "author": None if baseline else str(SEED.primary_profile),
            },
        )
    return project_id


async def _insert(db: AsyncSession, project_id: UUID, **over: Any) -> None:
    """One raw row; defaults to a valid ``final`` mark number 1 of version 1."""
    params: dict[str, Any] = {
        "project_id": str(project_id),
        "number": 1,
        "kind": "final",
        "version": 1,
        "reason": None,
        "author_id": str(SEED.primary_profile),
        "screening_begun": False,
        "open_fields": [],
    }
    params.update(over)
    await db.execute(_INSERT, params)
    await db.flush()


async def _marks(db: AsyncSession, project_id: UUID) -> list[Any]:
    return list((await db.execute(_SELECT, {"p": str(project_id)})).all())


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE public.protocol_marks SET screening_begun = true WHERE project_id = :p",
        "DELETE FROM public.protocol_marks WHERE project_id = :p",
    ],
    ids=["update", "delete"],
)
async def test_a_mark_cannot_be_changed_or_deleted(
    db_session: AsyncSession, statement: str
) -> None:
    project_id = await _project(db_session)
    await _insert(db_session, project_id)
    before = await _marks(db_session, project_id)

    with pytest.raises(DBAPIError, match="protocol_marks is insert-only") as refused:
        async with db_session.begin_nested():
            await db_session.execute(text(statement), {"p": str(project_id)})

    assert refused.value.orig.sqlstate == "42501"
    assert len(before) == 1
    assert await _marks(db_session, project_id) == before


@pytest.mark.asyncio
async def test_deleting_the_project_takes_its_marks(db_session: AsyncSession) -> None:
    project_id = await _project(db_session)
    await _insert(db_session, project_id)
    await _insert(db_session, project_id, number=2, kind="amendment")
    assert len(await _marks(db_session, project_id)) == 2

    await project_delete_service.delete_project_row(db_session, project_id)

    assert await _marks(db_session, project_id) == []


@pytest.mark.asyncio
async def test_one_number_once_per_project(db_session: AsyncSession) -> None:
    project_id = await _project(db_session)
    other_id = await _project(db_session)
    await _insert(db_session, project_id)

    with pytest.raises(IntegrityError, match="uq_protocol_marks_project_number"):
        async with db_session.begin_nested():
            await _insert(db_session, project_id)

    await _insert(db_session, other_id)
    assert len(await _marks(db_session, other_id)) == 1


@pytest.mark.asyncio
async def test_a_mark_needs_a_version_of_its_own_project(db_session: AsyncSession) -> None:
    project_id = await _project(db_session)
    other_id = await _project(db_session, versions=2)

    # Version 2 exists, but only in the other project.
    with pytest.raises(IntegrityError, match="protocol_marks_version_fkey"):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, version=2)
    with pytest.raises(IntegrityError, match="protocol_marks_version_fkey"):
        async with db_session.begin_nested():
            await _insert(db_session, other_id, version=3)

    await _insert(db_session, other_id, version=2)
    assert len(await _marks(db_session, other_id)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("row", "constraint"),
    [
        ({"number": 2, "kind": "approved"}, "ck_protocol_marks_kind"),
        ({"number": 0}, "ck_protocol_marks_number_positive"),
        ({"kind": "amendment"}, "ck_protocol_marks_first_final"),
        ({"reason": "why"}, "ck_protocol_marks_reason_kind"),
        ({"number": 2, "kind": "amendment", "reason": ""}, "ck_protocol_marks_reason_len"),
        (
            {"number": 2, "kind": "amendment", "reason": "x" * 2001},
            "ck_protocol_marks_reason_len",
        ),
        (
            {"number": 2, "kind": "withdrawn", "open_fields": ["registration"]},
            "ck_protocol_marks_withdrawn_shape",
        ),
        (
            {"number": 2, "kind": "withdrawn", "screening_begun": True},
            "ck_protocol_marks_withdrawn_shape",
        ),
    ],
    ids=[
        "unknown_kind",
        "number_zero",
        "first_not_final",
        "reason_on_final",
        "reason_empty",
        "reason_too_long",
        "withdrawn_open_fields",
        "withdrawn_screening_begun",
    ],
)
async def test_what_the_table_refuses(
    db_session: AsyncSession, row: dict[str, Any], constraint: str
) -> None:
    project_id = await _project(db_session)

    with pytest.raises(IntegrityError, match=constraint):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, **row)


@pytest.mark.asyncio
async def test_what_the_table_takes(db_session: AsyncSession) -> None:
    """The other side of every check: the limits themselves pass."""
    project_id = await _project(db_session)
    open_at_the_time = {"screening_begun": True, "open_fields": ["registration"]}

    await _insert(db_session, project_id, **open_at_the_time)
    await _insert(db_session, project_id, number=2, kind="amendment", reason="x")
    await _insert(db_session, project_id, number=3, kind="amendment", reason="x" * 2000)
    await _insert(db_session, project_id, number=4, kind="amendment", **open_at_the_time)
    await _insert(db_session, project_id, number=5, kind="withdrawn")

    assert len(await _marks(db_session, project_id)) == 5


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["authenticated", "anon"])
async def test_nobody_but_the_backend_reads_it(db_session: AsyncSession, role: str) -> None:
    with pytest.raises(DBAPIError, match="permission denied for table protocol_marks"):
        async with db_session.begin_nested():
            await db_session.execute(text(f"SET LOCAL ROLE {role}"))
            await db_session.execute(text(f"SELECT 1 FROM {_TABLE}"))
