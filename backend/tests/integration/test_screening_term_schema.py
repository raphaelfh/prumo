"""screening_terms and screening_term_runs (migration 0120): shapes, deletes, RLS, privileges."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.screening_term import ScreeningTerm, ScreeningTermRun
from app.services.project_delete_service import delete_project_row
from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import attempt
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
TERMS = "screening_terms"
RUNS = "screening_term_runs"
NOW = func.clock_timestamp()
CANDIDATE = {"term": "usual care"}

Factory = async_sessionmaker[AsyncSession]

_WORD = {"term": "Usual care", "term_key": "usual care"}
_CRITERION = {"criterion_id": "1-abc", "criterion_text": "Usual care", "side": "include"}
_ELEMENT = {"element": "comparator_models", "criterion_text": "Comparator"}


async def _term(db: AsyncSession, project_id: UUID, kind: str, **fields: Any) -> ScreeningTerm:
    row = ScreeningTerm(project_id=project_id, **({"person_id": MANAGER, "kind": kind} | fields))
    db.add(row)
    await db.flush()
    return row


async def _added(db: AsyncSession, project_id: UUID, **fields: Any) -> ScreeningTerm:
    return await _term(
        db, project_id, "added", **({"term_id": uuid4()} | _WORD | _CRITERION | fields)
    )


async def _run(db: AsyncSession, project_id: UUID, **fields: Any) -> ScreeningTermRun:
    values: dict[str, Any] = {
        "created_by": MANAGER,
        "request_id": uuid4(),
        "criteria_hash": "1-hash",
        "engine": {},
        "prompt": {},
        "deadline": NOW,
    } | fields
    run = ScreeningTermRun(project_id=project_id, **values)
    db.add(run)
    await db.flush()
    return run


# ----------------------------- the shape of each kind -----------------------------


async def test_each_kind_is_stored_in_its_shape(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    run_id = (await _run(db_session, project_id)).id
    word = {**_WORD, "term_id": uuid4()}
    pick = {"run_id": run_id, "candidate": 0}
    await _term(db_session, project_id, "added", **word)
    await _term(db_session, project_id, "restored", **word, **_ELEMENT)
    await _term(db_session, project_id, "used", **word, **_CRITERION, **pick)
    await _term(db_session, project_id, "removed", term_id=word["term_id"])
    for kind in ("hidden", "shown"):
        await _term(db_session, project_id, kind, **_WORD, **_CRITERION)
    for kind in ("dismissed", "undismissed"):
        await _term(db_session, project_id, kind, **pick)


@pytest.mark.parametrize(
    ("constraint", "kind", "fields"),
    [
        ("kind", "other", {"term_id": uuid4()}),
        ("shape", "added", _WORD),
        ("shape", "added", {"term_id": uuid4()}),
        ("shape", "restored", _WORD),
        ("shape", "added", {**_WORD, "term_id": uuid4(), "run_id": "run", "candidate": 0}),
        ("shape", "used", {**_WORD, "term_id": uuid4()}),
        ("shape", "used", {**_WORD, "run_id": "run", "candidate": 0}),
        ("shape", "removed", {}),
        ("shape", "removed", {**_WORD, "term_id": uuid4()}),
        ("shape", "removed", {**_CRITERION, "term_id": uuid4()}),
        ("shape", "hidden", {}),
        ("shape", "hidden", {**_WORD, "term_id": uuid4()}),
        ("shape", "shown", {**_WORD, "run_id": "run", "candidate": 0}),
        ("shape", "dismissed", {}),
        ("shape", "dismissed", {**_WORD, "run_id": "run", "candidate": 0}),
        ("shape", "undismissed", {"run_id": "run", "candidate": 0, "term_id": uuid4()}),
        ("candidate", "dismissed", {"run_id": "run", "candidate": 15}),
        ("candidate", "dismissed", {"run_id": "run", "candidate": -1}),
        ("target", "hidden", {**_WORD, **_CRITERION, **_ELEMENT}),
        ("target", "hidden", {**_WORD, **_CRITERION, "side": None}),
        ("target", "hidden", {**_WORD, **_CRITERION, "criterion_text": None}),
        ("target", "hidden", {**_WORD, "criterion_text": "No criterion"}),
        ("target", "hidden", {**_WORD, "side": "include"}),
        ("side", "hidden", {**_WORD, **_CRITERION, "side": "maybe"}),
        ("term", "hidden", {**_WORD, "term": "x"}),
        ("term", "hidden", {**_WORD, "term": "x" * 81}),
    ],
)
async def test_a_wrong_shape_is_refused(
    db_session: AsyncSession, constraint: str, kind: str, fields: dict[str, Any]
) -> None:
    project_id = await make_project(db_session)
    if fields.get("run_id") == "run":
        fields = {**fields, "run_id": (await _run(db_session, project_id)).id}
    with pytest.raises(IntegrityError, match=f'"ck_{TERMS}_{constraint}"'):
        async with db_session.begin_nested():
            await _term(db_session, project_id, kind, **fields)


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
        ("candidates", {"candidates": {}}, {"candidates": []}),
        ("candidates", {"candidates": [CANDIDATE] * 16}, {"candidates": [CANDIDATE] * 15}),
    ],
)
async def test_each_check_of_a_run_refuses_a_bad_row_and_accepts_a_good_one(
    db_session: AsyncSession, constraint: str, bad: dict[str, Any], good: dict[str, Any]
) -> None:
    project_id = await make_project(db_session)
    with pytest.raises(IntegrityError, match=f'"ck_{RUNS}_{constraint}"'):
        async with db_session.begin_nested():
            await _run(db_session, project_id, **bad)
    await _run(db_session, project_id, **good)


async def test_a_request_and_an_open_run_are_unique_for_their_asker(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    other = await add_member(db_session, project_id, "reviewer")
    request_id = uuid4()
    first = await _run(db_session, project_id, request_id=request_id)
    await _run(db_session, project_id, request_id=request_id, created_by=other)
    with pytest.raises(IntegrityError, match="uq_screening_term_runs_open"):
        async with db_session.begin_nested():
            await _run(db_session, project_id)
    first.finished_at, first.outcome = NOW, "nothing"
    await db_session.flush()
    with pytest.raises(IntegrityError, match="uq_screening_term_runs_request"):
        async with db_session.begin_nested():
            await _run(db_session, project_id, request_id=request_id)
    await _run(db_session, project_id)


# ----------------------------- RLS and privileges -----------------------------


@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize("table", [TERMS, RUNS])
async def test_only_the_api_reads_and_writes(
    db_session: AsyncSession, table: str, role: str
) -> None:
    project_id = await make_project(db_session)
    member = await add_member(db_session, project_id, "manager")
    await _added(db_session, project_id)
    await _run(db_session, project_id)
    for sql in (
        f"SELECT count(*) FROM public.{table} WHERE project_id = :p",
        f"INSERT INTO public.{table} (project_id) VALUES (:p)",
        f"UPDATE public.{table} SET project_id = :p WHERE project_id = :p",
        f"DELETE FROM public.{table} WHERE project_id = :p",
    ):
        outcome = await attempt(
            db_session, user_id=member, sql=sql, params={"p": str(project_id)}, role=role
        )
        assert outcome.error is not None and "permission denied for table" in outcome.error, sql


@pytest.mark.parametrize("table", [TERMS, RUNS])
async def test_rls_is_on_and_no_policy_opens_it(db_session: AsyncSession, table: str) -> None:
    row = await db_session.execute(
        text(
            "SELECT c.relrowsecurity, (SELECT count(*) FROM pg_policies p "
            "WHERE p.schemaname = 'public' AND p.tablename = c.relname) "
            "FROM pg_class c WHERE c.oid = to_regclass('public.' || CAST(:t AS text))"
        ),
        {"t": table},
    )
    assert tuple(row.one()) == (True, 0)


@pytest.mark.parametrize(
    "sql",
    [
        f"UPDATE public.{TERMS} SET term = 'other' WHERE id = :id",
        f"DELETE FROM public.{TERMS} WHERE id = :id",
    ],
    ids=["UPDATE", "DELETE"],
)
async def test_a_row_cannot_be_changed(db_session: AsyncSession, sql: str) -> None:
    """``service_role`` passes RLS and gets the grant here, so only the trigger is left."""
    row = await _added(db_session, await make_project(db_session))
    with pytest.raises(DBAPIError, match="append-only table") as refused:
        async with db_session.begin_nested():
            await db_session.execute(
                text(f"GRANT SELECT, UPDATE, DELETE ON public.{TERMS} TO service_role")
            )
            await db_session.execute(text("SET LOCAL ROLE service_role"))
            await db_session.execute(text(sql), {"id": str(row.id)})
    assert getattr(refused.value.orig, "sqlstate", None) == "42501"


# ----------------------------- deletes -----------------------------


async def test_deleting_the_project_deletes_every_row(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid, session_factory() as session:
        run = await _run(session, pid)
        await _added(session, pid)
        await _term(session, pid, "dismissed", run_id=run.id, candidate=0)
        await session.commit()

        await delete_project_row(session, pid)
        await session.commit()

        for model in (ScreeningTerm, ScreeningTermRun):
            query = select(func.count()).select_from(model).where(model.project_id == pid)
            assert await session.scalar(query) == 0


async def _delete(db: AsyncSession, table: str, row_id: UUID) -> None:
    """Not as the owner: the append-only trigger must let the foreign key's own update through."""
    async with db.begin_nested():
        await db.execute(text(f"GRANT SELECT, DELETE ON public.{table} TO service_role"))
        await db.execute(text("SET LOCAL ROLE service_role"))
        await db.execute(text(f"DELETE FROM public.{table} WHERE id = :id"), {"id": str(row_id)})
        await db.execute(text("RESET ROLE"))


async def test_deleting_an_article_keeps_the_term_and_empties_its_record(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    article_id = await make_screening_article(db_session, project_id)
    [record] = await enroll_articles(db_session, project_id, [article_id], by=MANAGER)
    row = await _added(db_session, project_id, assignment_id=record)

    await _delete(db_session, "articles", article_id)

    await db_session.refresh(row)
    assert (row.assignment_id, row.term) == (None, "Usual care")


async def test_deleting_two_accounts_with_the_same_word_keeps_two_terms(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    people = [await add_member(db_session, project_id, "reviewer") for _ in range(2)]
    rows = [await _added(db_session, project_id, person_id=person) for person in people]
    request_id = uuid4()
    runs = [
        await _run(db_session, project_id, created_by=person, request_id=request_id)
        for person in people
    ]

    for person in people:
        await _delete(db_session, "profiles", person)

    for row in (*rows, *runs):
        await db_session.refresh(row)
    assert [row.person_id for row in rows] == [None, None]
    assert [run.created_by for run in runs] == [None, None]
    assert len({row.term_id for row in rows}) == 2
