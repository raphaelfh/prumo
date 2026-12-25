"""search_runs (migration 0109): constraints, the same-project link, cascade, RLS and privileges."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from typing import Any, NamedTuple
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.services.project_delete_service import delete_project_row
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
MEMBER = SEED.reviewer_profile
_TABLE = "public.search_runs"

Factory = async_sessionmaker[AsyncSession]


async def _search(db: AsyncSession, project_id: UUID, **fields: Any) -> SearchRun:
    values: dict[str, Any] = {
        "source": "pubmed",
        "kind": "database",
        "searched_on": date(2026, 1, 2),
        "query_origin": "not_recorded",
        "created_by": MANAGER,
    } | fields
    row = SearchRun(project_id=project_id, **values)
    db.add(row)
    await db.flush()
    return row


def _run(project_id: UUID, search_run_id: UUID) -> ArticleSyncRun:
    return ArticleSyncRun(
        project_id=project_id,
        requested_by_user_id=MANAGER,
        started_at=datetime.now(UTC),
        source="ris",
        search_run_id=search_run_id,
    )


# ----------------------------- constraints -----------------------------


@pytest.mark.parametrize(
    ("constraint", "bad", "good"),
    [
        ("source", {"source": "google"}, {"source": "embase"}),
        ("label_with_other", {"source": "other"}, {"source": "other", "source_label": "OpenGrey"}),
        ("label_with_other", {"source": "embase", "source_label": "x"}, {"source": "embase"}),
        ("kind", {"source": "embase", "kind": "register"}, {"source": "embase"}),
        ("kind", {"source": "ictrp"}, {"source": "ictrp", "kind": "register"}),
        ("kind", {"source": "clinicaltrials"}, {"source": "clinicaltrials", "kind": "register"}),
        (
            "kind",
            {"source": "other", "source_label": "x", "kind": "website"},
            {"source": "other", "source_label": "x", "kind": "register"},
        ),
        (
            "label_len",
            {"source": "other", "source_label": "  "},
            {"source": "other", "source_label": "x" * 200},
        ),
        (
            "label_len",
            {"source": "other", "source_label": "x" * 201},
            {"source": "other", "source_label": "x", "kind": "database"},
        ),
        ("query_origin", {"query_origin": "guessed"}, {"query_origin": "as_copied"}),
        ("query_text", {"query_origin": "pasted"}, {"query_origin": "pasted", "query_text": "q"}),
        (
            "query_text",
            {"query_origin": "changed", "query_text": "  "},
            {"query_origin": "changed", "query_text": "q"},
        ),
        (
            "query_text",
            {"query_origin": "run_here"},
            {"query_origin": "run_here", "query_text": "q"},
        ),
        ("reported_count", {"reported_count": -1}, {"reported_count": 0}),
        ("corrections", {"corrections": {}}, {"corrections": [{"field": "platform"}]}),
        (
            "withdrawn_pair",
            {"withdrawn_at": datetime.now(UTC)},
            {"withdrawn_at": datetime.now(UTC), "withdrawn_by": MANAGER},
        ),
        ("withdrawn_pair", {"withdrawn_by": MANAGER}, {}),
    ],
)
async def test_each_check_refuses_a_bad_row_and_accepts_a_good_one(
    db_session: AsyncSession, constraint: str, bad: dict[str, Any], good: dict[str, Any]
) -> None:
    project_id = await make_project(db_session)
    with pytest.raises(IntegrityError, match=f'"ck_search_runs_{constraint}"'):
        async with db_session.begin_nested():
            await _search(db_session, project_id, **bad)
    assert (await _search(db_session, project_id, **good)).id is not None


async def test_a_document_that_is_none_is_stored_as_null(db_session: AsyncSession) -> None:
    documents = ("source_detail", "strategy_snapshot", "found_ids")
    project_id = await make_project(db_session)
    search = await _search(db_session, project_id, **dict.fromkeys(documents))

    query = text(f"SELECT num_nulls({', '.join(documents)}) FROM {_TABLE} WHERE id = :id")
    assert await db_session.scalar(query, {"id": search.id}) == 3


async def test_a_run_cannot_point_to_the_search_of_another_project(
    session_factory: Factory,
) -> None:
    """Deferred: the insert passes and the commit fails."""
    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as other,
        session_factory() as session,
    ):
        search = await _search(session, other)
        session.add(_run(pid, search.id))
        await session.flush()
        with pytest.raises(IntegrityError, match="article_sync_runs_search_run_fkey"):
            await session.commit()


async def test_deleting_the_project_deletes_the_search_and_its_run(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid, session_factory() as session:
        search = await _search(session, pid)
        session.add(_run(pid, search.id))
        await session.commit()

        await delete_project_row(session, pid)
        await session.commit()

        for model in (SearchRun, ArticleSyncRun):
            query = select(func.count()).select_from(model).where(model.project_id == pid)
            assert (await session.execute(query)).scalar_one() == 0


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


async def _seeded(db: AsyncSession, role: str = "viewer") -> UUID:
    """A project with one search, and ``MEMBER`` in it under ``role``."""
    project_id = await make_project(db)
    await db.execute(
        text(
            "INSERT INTO public.project_members (id, project_id, user_id, role) "
            "VALUES (gen_random_uuid(), :p, :u, CAST(:r AS project_member_role))"
        ),
        {"p": str(project_id), "u": str(MEMBER), "r": role},
    )
    await _search(db, project_id)
    return project_id


_COUNT = f"SELECT count(*) FROM {_TABLE} WHERE project_id = :p"


async def test_a_viewer_reads_the_search_and_an_outsider_reads_nothing(
    db_session: AsyncSession,
) -> None:
    params = {"p": str(await _seeded(db_session))}
    viewer = await _attempt(db_session, user_id=MEMBER, sql=_COUNT, params=params)
    outsider = await _attempt(db_session, user_id=SEED.outsider_profile, sql=_COUNT, params=params)
    assert viewer == Outcome(rows=1, error=None)
    assert outsider == Outcome(rows=0, error=None)


async def test_anon_is_refused(db_session: AsyncSession) -> None:
    params = {"p": str(await _seeded(db_session))}
    outcome = await _attempt(db_session, user_id=MEMBER, sql=_COUNT, params=params, role="anon")
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


_WRITES = {
    "INSERT": f"INSERT INTO {_TABLE} "
    "(project_id, source, kind, searched_on, query_origin, created_by) "
    "VALUES (:p, 'pubmed', 'database', '2026-01-02', 'not_recorded', :u)",
    "UPDATE": f"UPDATE {_TABLE} SET limits_note = 'forged' WHERE project_id = :p",
    "DELETE": f"DELETE FROM {_TABLE} WHERE project_id = :p",
}


@pytest.mark.parametrize("privilege", list(_WRITES))
@pytest.mark.parametrize("role", ["viewer", "reviewer", "manager"])
async def test_client_writes_are_refused_even_with_the_grant_back(
    db_session: AsyncSession, role: str, privilege: str
) -> None:
    project_id = await _seeded(db_session, "viewer" if role == "manager" else role)
    user_id = MANAGER if role == "manager" else MEMBER
    params = {"p": str(project_id), "u": str(user_id)}
    sql = _WRITES[privilege]

    refused = await _attempt(db_session, user_id=user_id, sql=sql, params=params)
    regranted = await _attempt(
        db_session, user_id=user_id, sql=sql, params=params, regrant=privilege
    )

    assert refused.error is not None and "permission denied" in refused.error, refused
    if privilege == "INSERT":
        assert regranted.error is not None and "row-level security" in regranted.error, regranted
    else:
        assert regranted == Outcome(rows=0, error=None)
