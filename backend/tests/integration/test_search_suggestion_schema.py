"""search_suggestion_runs and _decisions (migration 0115): constraints, deletes, RLS, privileges."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.search_suggestion import SearchSuggestionDecision, SearchSuggestionRun
from app.services.project_delete_service import delete_project_row
from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import Outcome, attempt
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
RUNS = "search_suggestion_runs"
DECISIONS = "search_suggestion_decisions"
TABLES = [RUNS, DECISIONS]
NOW = func.clock_timestamp()
CANDIDATE = {"term": {"kind": "word", "text": "sepsis"}, "count": None}

Factory = async_sessionmaker[AsyncSession]


async def _run(db: AsyncSession, project_id: UUID, **fields: Any) -> SearchSuggestionRun:
    values: dict[str, Any] = {
        "created_by": MANAGER,
        "request_id": uuid4(),
        "concept_id": "population",
        "strategy_version": 1,
        "sends_question": True,
        "engine": {},
        "prompt": {},
        "deadline": NOW,
    } | fields
    run = SearchSuggestionRun(project_id=project_id, **values)
    db.add(run)
    await db.flush()
    return run


async def _decision(
    db: AsyncSession, run: SearchSuggestionRun, **fields: Any
) -> SearchSuggestionDecision:
    values: dict[str, Any] = {
        "candidate": 0,
        "verdict": "accepted",
        "decided_by": MANAGER,
    } | fields
    decision = SearchSuggestionDecision(project_id=run.project_id, run_id=run.id, **values)
    db.add(decision)
    await db.flush()
    return decision


# ----------------------------- constraints -----------------------------

_DONE = {"finished_at": NOW, "outcome": "done"}
_FAILED = {"finished_at": NOW, "outcome": "failed", "error_code": "TIMEOUT"}


@pytest.mark.parametrize(
    ("constraint", "bad", "good"),
    [
        ("outcome", _DONE | {"outcome": "other"}, _DONE),
        ("finished_shape", {"finished_at": NOW}, _DONE | {"outcome": "nothing"}),
        ("finished_shape", {"outcome": "done"}, {}),
        ("error_shape", _FAILED | {"error_code": None}, _FAILED),
        ("error_shape", _DONE | {"error_code": "TIMEOUT"}, _DONE),
        ("error_shape", {"error_code": "TIMEOUT"}, {}),
        ("candidates", {"candidates": {}}, {"candidates": []}),
        ("candidates", {"candidates": [CANDIDATE] * 21}, {"candidates": [CANDIDATE] * 20}),
        ("concept_id", {"concept_id": ""}, {"concept_id": "a"}),
        ("concept_id", {"concept_id": "a" * 37}, {"concept_id": "a" * 36}),
    ],
)
async def test_each_check_refuses_a_bad_row_and_accepts_a_good_one(
    db_session: AsyncSession, constraint: str, bad: dict[str, Any], good: dict[str, Any]
) -> None:
    project_id = await make_project(db_session)
    with pytest.raises(IntegrityError, match=f'"ck_{RUNS}_{constraint}"'):
        async with db_session.begin_nested():
            await _run(db_session, project_id, **bad)
    await _run(db_session, project_id, **good)


@pytest.mark.parametrize(
    ("constraint", "bad", "good"),
    [
        ("candidate", {"candidate": -1}, {"candidate": 0}),
        ("candidate", {"candidate": 20}, {"candidate": 19}),
        ("verdict", {"verdict": "maybe"}, {"verdict": "dismissed"}),
    ],
)
async def test_each_check_of_a_decision_refuses_a_bad_row_and_accepts_a_good_one(
    db_session: AsyncSession, constraint: str, bad: dict[str, Any], good: dict[str, Any]
) -> None:
    run = await _run(db_session, await make_project(db_session))
    with pytest.raises(IntegrityError, match=f'"ck_{DECISIONS}_{constraint}"'):
        async with db_session.begin_nested():
            await _decision(db_session, run, **bad)
    await _decision(db_session, run, **good)


async def test_a_candidate_has_one_decision_of_each_verdict(db_session: AsyncSession) -> None:
    run = await _run(db_session, await make_project(db_session))
    await _decision(db_session, run)
    await _decision(db_session, run, verdict="dismissed")
    with pytest.raises(IntegrityError, match="uq_search_suggestion_decisions_verdict"):
        async with db_session.begin_nested():
            await _decision(db_session, run)


async def test_one_open_run_per_concept(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    first = await _run(db_session, project_id)
    with pytest.raises(IntegrityError, match="uq_search_suggestion_runs_open"):
        async with db_session.begin_nested():
            await _run(db_session, project_id)
    await _run(db_session, project_id, concept_id="intervention")

    first.finished_at, first.outcome = NOW, "nothing"
    await db_session.flush()
    await _run(db_session, project_id)


async def test_a_request_makes_one_run(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    request_id = uuid4()
    await _run(db_session, project_id, request_id=request_id, **_DONE)
    with pytest.raises(IntegrityError, match="uq_search_suggestion_runs_request"):
        async with db_session.begin_nested():
            await _run(db_session, project_id, request_id=request_id, concept_id="other")
    await _run(db_session, await make_project(db_session), request_id=request_id)


# ----------------------------- RLS and privileges -----------------------------


@pytest.mark.parametrize("table", TABLES)
async def test_a_member_reads_and_nobody_writes(db_session: AsyncSession, table: str) -> None:
    project_id = await make_project(db_session)
    member = await add_member(db_session, project_id, "viewer")
    await _decision(db_session, await _run(db_session, project_id))
    params = {"p": str(project_id)}
    count = f"SELECT count(*) FROM public.{table} WHERE project_id = :p"

    read = await attempt(db_session, user_id=member, sql=count, params=params)
    outside = await attempt(db_session, user_id=SEED.outsider_profile, sql=count, params=params)
    assert (read, outside) == (Outcome(rows=1, error=None), Outcome(rows=0, error=None))

    refused = [("anon", count)] + [
        ("authenticated", sql)
        for sql in (
            f"INSERT INTO public.{table} (project_id) VALUES (:p)",
            f"UPDATE public.{table} SET project_id = :p WHERE project_id = :p",
            f"DELETE FROM public.{table} WHERE project_id = :p",
        )
    ]
    for role, sql in refused:
        outcome = await attempt(db_session, user_id=member, sql=sql, params=params, role=role)
        assert outcome.error is not None and "permission denied for table" in outcome.error, sql


@pytest.mark.parametrize("table", TABLES)
async def test_there_is_one_select_policy(db_session: AsyncSession, table: str) -> None:
    rows = await db_session.execute(
        text(
            "SELECT policyname, cmd, roles::text[] FROM pg_policies "
            "WHERE schemaname = 'public' AND tablename = :t"
        ),
        {"t": table},
    )
    assert [tuple(row) for row in rows] == [(f"{table}_select", "SELECT", ["authenticated"])]


@pytest.mark.parametrize(
    "sql",
    [
        f"UPDATE public.{DECISIONS} SET verdict = 'dismissed' WHERE id = :id",
        f"DELETE FROM public.{DECISIONS} WHERE id = :id",
    ],
    ids=["UPDATE", "DELETE"],
)
async def test_a_decision_cannot_be_changed(db_session: AsyncSession, sql: str) -> None:
    """``service_role`` passes RLS and gets the grant here, so only the trigger is left."""
    decision = await _decision(db_session, await _run(db_session, await make_project(db_session)))
    with pytest.raises(DBAPIError, match="append-only table") as refused:
        async with db_session.begin_nested():
            await db_session.execute(
                text(f"GRANT SELECT, UPDATE, DELETE ON public.{DECISIONS} TO service_role")
            )
            await db_session.execute(text("SET LOCAL ROLE service_role"))
            await db_session.execute(text(sql), {"id": str(decision.id)})
    assert getattr(refused.value.orig, "sqlstate", None) == "42501"


# ----------------------------- deletes -----------------------------


async def test_deleting_the_project_deletes_runs_and_decisions(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid, session_factory() as session:
        await _decision(session, await _run(session, pid))
        await session.commit()

        await delete_project_row(session, pid)
        await session.commit()

        for model in (SearchSuggestionRun, SearchSuggestionDecision):
            query = select(func.count()).select_from(model).where(model.project_id == pid)
            assert await session.scalar(query) == 0


async def test_deleting_a_person_keeps_their_runs_and_decisions(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    person = await add_member(db_session, project_id, "reviewer")
    run = await _run(db_session, project_id, created_by=person)
    decision = await _decision(db_session, run, decided_by=person)

    # Not the owner: the append-only trigger must let the foreign key's own update through.
    async with db_session.begin_nested():
        await db_session.execute(text("GRANT SELECT, DELETE ON public.profiles TO service_role"))
        await db_session.execute(text("SET LOCAL ROLE service_role"))
        deleted = await db_session.execute(
            text(
                "DELETE FROM public.profiles WHERE id = :id "
                "RETURNING id, current_user::text, "
                "(SELECT tableowner::text FROM pg_tables WHERE tablename = :t)"
            ),
            {"id": str(person), "t": DECISIONS},
        )
        gone, role, owner = deleted.one()
        await db_session.execute(text("RESET ROLE"))
    assert (gone, role) == (person, "service_role")
    assert role != owner

    await db_session.refresh(run)
    await db_session.refresh(decision)
    assert (run.created_by, decision.decided_by) == (None, None)
    assert decision.verdict == "accepted"
