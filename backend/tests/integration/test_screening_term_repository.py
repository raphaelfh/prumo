"""The repositories of key terms: what a person did, in order, and the life of a run."""

from __future__ import annotations

import asyncio
import inspect
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.screening_term import ScreeningTermRun
from app.repositories.screening_term_repository import (
    ScreeningTermRepository,
    ScreeningTermRunRepository,
)
from app.repositories.search_suggestion_repository import (
    CLAIM_MARGIN_SECONDS,
    SuggestionWriteError,
)
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

PERSON = SEED.primary_profile
CANDIDATES = [{"term": "usual care"}, {"term": "placebo"}]
SNAPSHOT = {"engine": {"provider": "openai", "model": "m"}}

Runs = ScreeningTermRunRepository


@pytest.fixture
def runs(db_session: AsyncSession) -> Runs:
    return ScreeningTermRunRepository(db_session)


async def _try_add(runs: Runs, project_id: UUID, **fields: Any) -> UUID | None:
    values: dict[str, Any] = {
        "created_by": PERSON,
        "request_id": uuid4(),
        "criteria_hash": "1-hash",
        "engine": {"provider": "openai"},
        "prompt": {"name": "p", "version": "v"},
        "queue_seconds": 300,
    } | fields
    return await runs.add(project_id=project_id, **values)


async def _add(runs: Runs, project_id: UUID, **fields: Any) -> UUID:
    run_id = await _try_add(runs, project_id, **fields)
    assert run_id is not None
    return run_id


async def _expire(runs: Runs, run_id: UUID) -> None:
    await runs.db.execute(
        update(ScreeningTermRun)
        .where(ScreeningTermRun.id == run_id)
        .values(deadline=func.clock_timestamp() - timedelta(seconds=1))
        .execution_options(synchronize_session=False)
    )


async def _read(runs: Runs, project_id: UUID, run_id: UUID, person: UUID | None = PERSON) -> Any:
    found = await runs.one(project_id, person, run_id)
    assert found is not None
    return found.run


async def test_rows_come_oldest_first_and_only_of_the_project(db_session: AsyncSession) -> None:
    terms = ScreeningTermRepository(db_session)
    project_id, other = await make_project(db_session), await make_project(db_session)
    term_id = uuid4()
    word = {"term_id": term_id, "term": "Rat", "term_key": "rat"}
    await terms.add(project_id=project_id, person_id=PERSON, kind="added", **word)
    await terms.add(project_id=project_id, person_id=PERSON, kind="removed", term_id=term_id)
    await terms.add(project_id=project_id, person_id=PERSON, kind="restored", **word)
    await terms.add(project_id=other, person_id=PERSON, kind="added", **word)
    rows = await terms.rows(project_id)
    assert [row.kind for row in rows] == ["added", "removed", "restored"]
    colleague = await add_member(db_session, project_id, "reviewer")
    theirs = word | {"term_id": uuid4()}
    await terms.add(project_id=project_id, person_id=colleague, kind="added", **theirs)
    of_one, others = [row.id for row in rows], {row.id for row in await terms.rows(project_id)}
    assert len(others) == 4
    assert [row.id for row in await terms.own_rows(project_id, PERSON)] == of_one
    own = await terms.own_rows(project_id, PERSON, term_id=term_id)
    assert [row.id for row in own] == of_one
    assert await terms.own_rows(project_id, PERSON, term_id=theirs["term_id"]) == []
    assert await terms.own_rows(project_id, colleague, term_id=term_id) == []
    assert await terms.own_rows(await make_project(db_session), PERSON, term_id=term_id) == []


def test_no_method_changes_or_deletes_a_row() -> None:
    public = {
        name
        for name, _ in inspect.getmembers(ScreeningTermRepository, inspect.isfunction)
        if not name.startswith("_")
    }
    assert public == {"rows", "own_rows", "add"}


async def test_one_request_id_of_two_people_makes_two_runs(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    other = await add_member(runs.db, project_id, "reviewer")
    request_id = uuid4()
    mine = await _add(runs, project_id, request_id=request_id)
    theirs = await _add(runs, project_id, request_id=request_id, created_by=other)
    assert mine != theirs
    assert await _try_add(runs, project_id, request_id=request_id) is None
    found = await runs.find(project_id, PERSON, request_id=request_id)
    assert found is not None and found.id == mine


async def test_a_run_is_found_only_by_its_asker_in_its_project(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    other = await add_member(runs.db, project_id, "manager")
    run_id = await _add(runs, project_id)
    assert await runs.one(project_id, other, run_id) is None
    assert await runs.one(await make_project(runs.db), PERSON, run_id) is None
    assert await runs.newest(project_id, other) is None
    assert await runs.find(project_id, other, request_id=uuid4()) is None
    assert not await runs.keep_snapshot(project_id, other, run_id, SNAPSHOT)
    assert not await runs.finish(project_id, other, run_id, outcome="nothing")
    assert (await _read(runs, project_id, run_id)).finished_at is None


async def test_find_prefers_the_request_then_the_open_run(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    request_id = uuid4()

    async def found(request: UUID) -> UUID | None:
        run = await runs.find(project_id, PERSON, request_id=request)
        return None if run is None else run.id

    ended = await _add(runs, project_id, request_id=request_id)
    await runs.finish(project_id, PERSON, ended, outcome="nothing")
    assert await found(uuid4()) is None
    under_way = await _add(runs, project_id)
    assert (await found(request_id), await found(uuid4())) == (ended, under_way)
    await _expire(runs, under_way)
    assert await found(uuid4()) is None


async def test_two_workers_claim_one_run_once(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async with throwaway_project(session_factory) as project_id, session_factory() as session:
        run_id = await _add(Runs(session), project_id)
        await session.commit()

        async def claim() -> bool:
            async with session_factory() as worker:
                claimed = await Runs(worker).claim(run_id, 100)
                await worker.commit()
                return claimed is not None

        assert sorted(await asyncio.gather(claim(), claim())) == [False, True]


async def test_a_claim_sets_the_one_deadline(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    claimed = await runs.claim(await _add(runs, project_id), 100)
    assert claimed is not None and claimed.claimed_at is not None
    open_for = claimed.deadline - claimed.claimed_at
    assert abs(open_for - timedelta(seconds=100 + CLAIM_MARGIN_SECONDS)) < timedelta(seconds=5)


async def test_an_expired_run_closes_and_makes_room(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    old = await _add(runs, project_id)
    await runs.keep_snapshot(project_id, PERSON, old, SNAPSHOT)
    await _expire(runs, old)
    newest = await runs.newest(project_id, PERSON)
    assert newest is not None and newest.expired
    assert await runs.claim(old, 100) is None
    assert not await runs.finish(project_id, PERSON, old, outcome="done", candidates=CANDIDATES)
    assert await _try_add(runs, project_id) is None

    await runs.close_expired(project_id, PERSON)
    run = await _read(runs, project_id, old)
    assert (run.outcome, run.error_code, run.candidates) == ("failed", "STOPPED", [])
    assert run.generation_snapshot == SNAPSHOT

    new = await _add(runs, project_id)
    newest = await runs.newest(project_id, PERSON)
    assert newest is not None and (newest.run.id, newest.expired) == (new, False)


async def test_a_finished_run_stays_as_it_ended(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    run_id = await _add(runs, project_id)
    assert await runs.finish(
        project_id, PERSON, run_id, outcome="done", candidates=CANDIDATES, snapshot=SNAPSHOT
    )
    assert not await runs.finish(project_id, PERSON, run_id, outcome="failed", error_code="TIMEOUT")
    assert not await runs.keep_snapshot(project_id, PERSON, run_id, {"other": 1})
    assert await runs.claim(run_id, 100) is None
    run = await _read(runs, project_id, run_id)
    assert (run.outcome, run.error_code, run.candidates) == ("done", None, CANDIDATES)
    assert run.generation_snapshot == SNAPSHOT and run.finished_at is not None


async def test_finish_unclaimed_leaves_a_claimed_run_open(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    run_id = await _add(runs, project_id)
    await runs.claim(run_id, 100)
    failed: dict[str, Any] = {"outcome": "failed", "error_code": "STOPPED", "unclaimed": True}
    assert not await runs.finish(project_id, PERSON, run_id, **failed)
    assert await runs.finish(project_id, PERSON, run_id, outcome="nothing")


async def test_the_run_of_a_deleted_account_can_still_be_ended(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    person = await add_member(runs.db, project_id, "reviewer")
    run_id = await _add(runs, project_id, created_by=person)
    await runs.db.execute(text("DELETE FROM public.profiles WHERE id = :id"), {"id": str(person)})
    claimed = await runs.claim(run_id, 100)
    assert claimed is not None and claimed.created_by is None
    assert await runs.finish(project_id, None, run_id, outcome="failed", error_code="ACCESS_LOST")


async def test_a_write_error_does_not_quote_the_row(runs: Runs) -> None:
    project_id = await make_project(runs.db)
    run_id = await _add(runs, project_id)
    with pytest.raises(SuggestionWriteError) as refused:
        async with runs.db.begin_nested():
            await runs.finish(
                project_id, PERSON, run_id, outcome="done", candidates=[{"term": "private"}] * 16
            )
    assert "private" not in repr(refused.value) and refused.value.__context__ is None
