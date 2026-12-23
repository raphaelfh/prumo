"""``protocol_drafts`` and ``protocol_draft_uses`` (migration 0106): checked shapes, one open
draft, one per request, cascades, API-only.

Every statement is raw SQL on purpose: the table is the contract, not the model.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import project_delete_service
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project

_TABLE = "public.protocol_drafts"

_INSERT = text(
    "INSERT INTO public.protocol_drafts "
    "(id, project_id, created_by, request_id, source, input_text, engine, prompt, seen_version, deadline, "
    "finished_at, outcome, error_code, result, generation_snapshot) "
    "VALUES (gen_random_uuid(), :project_id, :created_by, :request_id, :source, :input_text, "
    "'{}'::jsonb, '{}'::jsonb, 0, clock_timestamp(), "
    "CASE WHEN :finished THEN clock_timestamp() END, :outcome, :error_code, "
    "CAST(:result AS jsonb), CAST(:snapshot AS jsonb))"
)


async def _insert(db: AsyncSession, project_id: UUID, **over: Any) -> None:
    """One raw row; defaults to a valid open draft."""
    params: dict[str, Any] = {
        "project_id": str(project_id),
        "created_by": str(SEED.primary_profile),
        "request_id": str(uuid4()),
        "source": "idea",
        "input_text": "a question",
        "finished": False,
        "outcome": None,
        "error_code": None,
        "result": None,
        "snapshot": None,
    }
    params.update(over)
    await db.execute(_INSERT, params)
    await db.flush()


async def _count(db: AsyncSession, project_id: UUID) -> int:
    result = await db.execute(
        text(f"SELECT count(*) FROM {_TABLE} WHERE project_id = :p"), {"p": str(project_id)}
    )
    return int(result.scalar_one())


_DONE = {"finished": True, "outcome": "done", "result": "{}", "snapshot": "{}"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("over", "constraint"),
    [
        ({"source": "email"}, "ck_protocol_drafts_source"),
        ({"input_text": ""}, "ck_protocol_drafts_input_len"),
        ({"input_text": "x" * 60_001}, "ck_protocol_drafts_input_len"),
        ({**_DONE, "outcome": "cancelled"}, "ck_protocol_drafts_outcome"),
        ({"finished": True}, "ck_protocol_drafts_finished_shape"),
        ({**_DONE, "finished": False}, "ck_protocol_drafts_finished_shape"),
        ({"finished": True, "outcome": "failed"}, "ck_protocol_drafts_error_shape"),
        ({**_DONE, "error_code": "TIMEOUT"}, "ck_protocol_drafts_error_shape"),
        ({"error_code": "TIMEOUT"}, "ck_protocol_drafts_error_shape"),
        ({**_DONE, "result": None}, "ck_protocol_drafts_trace_shape"),
        ({**_DONE, "outcome": "nothing", "snapshot": None}, "ck_protocol_drafts_trace_shape"),
    ],
    ids=[
        "source",
        "empty_text",
        "long_text",
        "outcome",
        "finished_without_outcome",
        "outcome_without_finished",
        "failed_without_code",
        "code_on_done",
        "code_on_open",
        "done_without_result",
        "nothing_without_snapshot",
    ],
)
async def test_each_check_refuses_its_bad_row(
    db_session: AsyncSession, over: dict[str, Any], constraint: str
) -> None:
    project_id = await make_project(db_session)

    with pytest.raises(IntegrityError, match=constraint):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, **over)


@pytest.mark.asyncio
async def test_the_longest_text_and_each_finished_shape_are_accepted(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)

    await _insert(db_session, project_id, **_DONE, input_text="x" * 60_000)
    await _insert(db_session, project_id, finished=True, outcome="failed", error_code="TIMEOUT")
    await _insert(db_session, project_id)

    assert await _count(db_session, project_id) == 3


@pytest.mark.asyncio
async def test_only_one_open_draft_per_project(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    other_id = await make_project(db_session)
    await _insert(db_session, project_id)

    with pytest.raises(IntegrityError, match="uq_protocol_drafts_one_open"):
        async with db_session.begin_nested():
            await _insert(db_session, project_id)

    await _insert(db_session, other_id)
    await _insert(db_session, project_id, **_DONE)
    assert await _count(db_session, project_id) == 2


@pytest.mark.asyncio
async def test_a_request_makes_one_draft_per_project_and_author(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    other_id = await make_project(db_session)
    same = {**_DONE, "request_id": str(uuid4())}
    await _insert(db_session, project_id, **same)

    with pytest.raises(IntegrityError, match="uq_protocol_drafts_request"):
        async with db_session.begin_nested():
            await _insert(db_session, project_id, **same)

    await _insert(db_session, project_id, **same, created_by=str(SEED.reviewer_profile))
    await _insert(db_session, other_id, **same)


@pytest.mark.asyncio
async def test_deleting_the_project_removes_its_drafts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)
    await _insert(db_session, project_id, **_DONE)
    assert await _count(db_session, project_id) == 2

    await project_delete_service.delete_project_row(db_session, project_id)

    assert await _count(db_session, project_id) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["authenticated", "anon"])
async def test_a_client_role_reads_nothing(db_session: AsyncSession, role: str) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)

    with pytest.raises(DBAPIError, match="permission denied for table protocol_drafts"):
        async with db_session.begin_nested():
            await db_session.execute(text(f"SET LOCAL ROLE {role}"))
            await db_session.execute(text(f"SELECT count(*) FROM {_TABLE}"))


async def _use(db: AsyncSession, user_id: UUID) -> None:
    await db.execute(
        text("INSERT INTO public.protocol_draft_uses (draft_id, user_id) VALUES (:d, :u)"),
        {"d": str(uuid4()), "u": str(user_id)},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["authenticated", "anon"])
async def test_a_client_role_reads_no_uses(db_session: AsyncSession, role: str) -> None:
    with pytest.raises(DBAPIError, match="permission denied for table protocol_draft_uses"):
        async with db_session.begin_nested():
            await db_session.execute(text(f"SET LOCAL ROLE {role}"))
            await db_session.execute(text("SELECT count(*) FROM public.protocol_draft_uses"))


@pytest.mark.asyncio
async def test_deleting_the_person_removes_their_uses(db_session: AsyncSession) -> None:
    person = uuid4()
    email = f"{person}@integration-test.prumo.local"
    for statement in (
        "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:id, :email, "
        "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
        "INSERT INTO public.profiles (id, email, full_name) VALUES (:id, :email, 'Gone soon') "
        "ON CONFLICT (id) DO NOTHING",
    ):
        await db_session.execute(text(statement), {"id": str(person), "email": email})
    await _use(db_session, person)

    await db_session.execute(
        text("DELETE FROM public.profiles WHERE id = :id"), {"id": str(person)}
    )

    left = await db_session.scalar(
        text("SELECT count(*) FROM public.protocol_draft_uses WHERE user_id = :id"),
        {"id": str(person)},
    )
    assert left == 0


@pytest.mark.asyncio
async def test_a_draft_may_not_use_the_deployment_key_unless_its_row_says_so(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await _insert(db_session, project_id)

    stored = await db_session.scalar(
        text(f"SELECT deployment_key FROM {_TABLE} WHERE project_id = :p"), {"p": str(project_id)}
    )
    assert stored is False
