"""external_selections (migration 0098): constraints, cascade, RLS and privilege probes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, NamedTuple
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.external_selection import ExternalSelection
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
_TABLE = "public.external_selections"


async def _selection(
    db: AsyncSession, project_id: UUID, article_id: UUID, **fields: Any
) -> ExternalSelection:
    fields.setdefault("source", "Hand search")
    row = ExternalSelection(
        project_id=project_id, article_id=article_id, created_by=MANAGER, **fields
    )
    db.add(row)
    await db.flush()
    return row


async def _seeded(db: AsyncSession) -> tuple[UUID, UUID]:
    project_id = await make_project(db)
    return project_id, await make_screening_article(db, project_id, title="Selected outside")


# ----------------------------- constraints -----------------------------


async def test_one_row_per_article_in_a_project(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    with pytest.raises(IntegrityError, match="uq_external_selections_article"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id)


@pytest.mark.parametrize("source", ["", "   ", "x" * 201])
async def test_source_must_be_one_to_two_hundred_characters(
    db_session: AsyncSession, source: str
) -> None:
    project_id, article_id = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_external_selections_source_len"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, source=source)


async def test_note_is_at_most_two_thousand_characters(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_external_selections_note_len"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, note="n" * 2001)


@pytest.mark.parametrize("fields", ["removed_at", "removed_by"])
async def test_the_removal_columns_travel_together(db_session: AsyncSession, fields: str) -> None:
    project_id, article_id = await _seeded(db_session)
    half = {"removed_at": datetime.now(UTC)} if fields == "removed_at" else {"removed_by": MANAGER}
    with pytest.raises(IntegrityError, match="ck_external_selections_removed_pair"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, **half)


async def test_a_complete_removal_is_accepted(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    row = await _selection(
        db_session, project_id, article_id, removed_at=datetime.now(UTC), removed_by=MANAGER
    )
    assert row.removed_by == MANAGER


async def test_deleting_the_article_deletes_its_selection(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    await db_session.execute(delete(Article).where(Article.id == article_id))
    count = (
        await db_session.execute(
            select(func.count())
            .select_from(ExternalSelection)
            .where(ExternalSelection.project_id == project_id)
        )
    ).scalar_one()
    assert count == 0


# ----------------------------- RLS and privileges -----------------------------


class Outcome(NamedTuple):
    rows: int
    error: str | None


async def _attempt(
    db: AsyncSession,
    *,
    user_id: UUID,
    sql: str,
    params: dict[str, Any] | None = None,
    role: str = "authenticated",
    regrant: str | None = None,
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back.

    ``regrant`` restores one privilege inside the rolled-back transaction so the
    statement reaches the POLICY floor instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant is not None:
            await db.execute(text(f"GRANT {regrant} ON {_TABLE} TO {role}"))
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": role})},
        )
        await db.execute(text(f"SET LOCAL ROLE {role}"))
        result = await db.execute(text(sql), params or {})
        rows = result.scalar_one() if result.returns_rows else result.rowcount
        return Outcome(rows=int(rows), error=None)
    except DBAPIError as exc:
        return Outcome(rows=0, error=str(exc.orig))
    finally:
        await db.rollback()


_COUNT = f"SELECT count(*) FROM {_TABLE} WHERE article_id = :a"


async def test_a_member_reads_the_selection_and_an_outsider_reads_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    params = {"a": str(article_id)}
    member = await _attempt(db_session, user_id=MANAGER, sql=_COUNT, params=params)
    outsider = await _attempt(db_session, user_id=SEED.outsider_profile, sql=_COUNT, params=params)
    assert member == Outcome(rows=1, error=None)
    assert outsider == Outcome(rows=0, error=None)


@pytest.mark.parametrize(
    "sql",
    [
        f"INSERT INTO {_TABLE} (project_id, article_id, source, created_by) "
        "VALUES (:p, :a, 'x', :u)",
        f"UPDATE {_TABLE} SET source = 'forged'",
        f"DELETE FROM {_TABLE}",
    ],
    ids=["insert", "update", "delete"],
)
async def test_client_writes_are_denied_by_the_missing_grant(
    db_session: AsyncSession, sql: str
) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=sql,
        params={"p": str(project_id), "a": str(article_id), "u": str(MANAGER)},
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


async def test_the_policy_floor_has_no_insert_policy(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=f"INSERT INTO {_TABLE} (project_id, article_id, source, created_by) "
        "VALUES (:p, :a, 'x', :u)",
        params={"p": str(project_id), "a": str(article_id), "u": str(MANAGER)},
        regrant="INSERT",
    )
    assert outcome.error is not None and "row-level security" in outcome.error, outcome


async def test_anon_holds_no_privilege(db_session: AsyncSession) -> None:
    for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
        granted = (
            await db_session.execute(
                text("SELECT has_table_privilege('anon', :t, :p)"),
                {"t": _TABLE, "p": privilege},
            )
        ).scalar_one()
        assert granted is False, f"anon holds {privilege} on {_TABLE}"
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=f"SELECT count(*) FROM {_TABLE}",
        role="anon",
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


async def test_a_removed_selection_is_invisible_to_members(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(
        db_session, project_id, article_id, removed_at=datetime.now(UTC), removed_by=MANAGER
    )
    outcome = await _attempt(db_session, user_id=MANAGER, sql=_COUNT, params={"a": str(article_id)})
    assert outcome == Outcome(rows=0, error=None)
