"""The random check over a large project, under statistics that know nothing or little of it.

A start and an end hold the project row for update: a bad plan there would block the project.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.screening_ai_only import ScreeningAiCheckRead, ScreeningAiExpected
from app.services.screening_ai_decisions import BATCH, decide_batch, decisions_state, take_back
from app.services.screening_ai_only import accept, check_state, finish, start_check
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_check import add_full_text_step
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    TITLE_ABSTRACT,
    reading_project,
    readings,
    ready_to_read,
    store_reading,
)
from tests.integration.helpers.outdated_statistics import (
    POINTING_TABLES,
    a_few_rows_known,
    outdated_statistics,
    rereads,
)
from tests.integration.helpers.statement_limit import read_within

_RECORDS = 10_000
_REMOVED = 1_000
_SHOWN = 1_000
_POOL = _RECORDS - _SHOWN - _REMOVED + 1  # the one record of ``reading_project`` is in it too
_EXCLUDED = 2_000


async def _add(db: AsyncSession, model: Any, rows: Iterable[dict[str, Any]]) -> None:
    await db.execute(insert(model), [{"id": uuid4(), **row} for row in rows])


async def _fill(db: AsyncSession) -> UUID:
    """Every record read. The first thousand were shown to somebody, and as many removed copies
    that were answered stand for the next thousand. All were in the order of AI first, and in a
    check that asked the AI something else."""
    project, (first,), run = await reading_project(db, [ABSTRACT])
    await add_full_text_step(db, project)
    await store_reading(db, run, first)
    (like,) = await readings(db, project)
    records = [uuid4() for _ in range(_RECORDS)]
    copies = [uuid4() for _ in range(_REMOVED)]
    await db.execute(
        insert(Article),
        [
            {"id": i, "project_id": project, "title": f"Paper {n}", "abstract": ABSTRACT}
            for n, i in enumerate(records + copies)
        ],
    )
    entered = select(ScreeningAssignment.article_id, ScreeningAssignment.id).where(
        ScreeningAssignment.project_id == project, ScreeningAssignment.phase == TITLE_ABSTRACT
    )
    assignment = dict((await db.execute(entered)).tuples().all())
    await _add(
        db,
        ScreeningDecision,
        (
            {"assignment_id": assignment[copy], "reviewer_id": MANAGER, "decision": "include"}
            for copy in copies
        ),
    )
    await _add(
        db,
        ArticleDuplicateVerdict,
        (
            {
                "project_id": project,
                "article_id": copy,
                "kept_article_id": kept,
                "verdict": "duplicate",
                "basis": "pmid",
                "rule": "pmid",
                "rule_version": 1,
                "score": 1.0,
            }
            for copy, kept in zip(copies, records[_SHOWN:], strict=False)
        ),
    )
    hashes = {
        found.article_id: found.input_hash
        for found in await ScreeningAiRepository(db).phase_texts(project, TITLE_ABSTRACT)
    }
    await db.execute(
        insert(ScreeningAiSuggestion),
        [
            {
                "id": article,  # any id will do, and the views and the check name it below
                "run_id": run,
                "assignment_id": assignment[article],
                "outcome": "read",
                "input_hash": hashes[article],
                "criteria": like.criteria,
                "match": n % 101,
                "side": "include",
                "reason": like.reason,
                "input_text": like.input_text,
                "generation_snapshot": like.generation_snapshot,
            }
            for n, article in enumerate(records)
        ],
    )
    await _add(
        db,
        ScreeningAiView,
        (
            {
                "assignment_id": assignment[article],
                "suggestion_id": article,
                "person_id": MANAGER,
                "what": what,
            }
            for what, shown in (("order", records), ("match", records[:_SHOWN]))
            for article in shown
        ),
    )
    earlier = ScreeningAiCheck(
        project_id=project,
        number=1,
        identity="asked otherwise",
        needed=1,
        drawn=_RECORDS,
        started_by=MANAGER,
        ended_at=func.clock_timestamp(),
        ended_by=MANAGER,
        ended_how="given_up",
        answered=0,
        kept=0,
        left_review=0,
    )
    db.add(earlier)
    await db.flush()
    await _add(
        db,
        ScreeningAiCheckRecord,
        (
            {
                "check_id": earlier.id,
                "position": n,
                "assignment_id": assignment[article],
                "suggestion_id": article,
            }
            for n, article in enumerate(records, start=1)
        ),
    )
    return project


@pytest.fixture(autouse=True)
def _ready(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _whole_check(db: AsyncSession, project: UUID) -> None:
    """Draw, answer until ten are kept, read how far it is, and end it; then undo all of it."""
    async with db.begin_nested() as undone:
        who = {"project_id": project, "person_id": MANAGER}
        before = await read_within(db, "1s", lambda: check_state(db, **who))
        assert (before.why_not, before.pool) == (None, _POOL)
        check = await read_within(db, "1s", lambda: start_check(db, **who))
        drawn = [
            record.assignment_id for record in await ScreeningAiOnlyRepository(db).records(check)
        ]
        await _add(
            db,
            ScreeningDecision,
            (
                {
                    "assignment_id": record,
                    "reviewer_id": MANAGER,
                    "decision": "exclude" if n < _EXCLUDED else "include",
                }
                for n, record in enumerate(drawn[: _EXCLUDED + 10])
            ),
        )
        ready = await read_within(db, "1s", lambda: check_state(db, **who))
        assert (ready.state, ready.answered, ready.kept) == ("ready", _EXCLUDED + 10, 10)
        await read_within(db, "1s", lambda: finish(db, **who, check_id=check))
        after = await read_within(db, "1s", lambda: check_state(db, **who))
        assert after.result is not None
        assert (after.result.answered, after.result.kept) == (_EXCLUDED + 10, 10)
        await _ai_only(db, project, check, after)
        await undone.rollback()


async def _ai_only(
    db: AsyncSession, project: UUID, check: UUID, result: ScreeningAiCheckRead
) -> None:
    """Accept the result, decide until some are decided, read how far it is, and take it back."""
    assert result.acceptance is not None and result.result is not None
    who = {"project_id": project, "person_id": MANAGER}
    shown = result.acceptance.model_dump(include={"exclude", "include", "person", "affected"})
    expected = ScreeningAiExpected(dropped=result.result.dropped, **shown)
    await read_within(db, "1s", lambda: accept(db, **who, check_id=check, expected=expected))
    answered = _EXCLUDED + 10  # the first of the draw
    batches = answered // BATCH + 1
    for _ in range(batches):
        assert await read_within(db, "1s", lambda: decide_batch(db, project))
    state = await read_within(db, "1s", lambda: decisions_state(db, project))
    assert (state.to_go, state.kept) == (_POOL - batches * BATCH, batches * BATCH - answered)
    back = state.take_back
    await read_within(db, "1s", lambda: take_back(db, **who, expected=back))


@pytest.mark.performance
async def test_a_check_does_not_depend_on_the_statistics(_engine: AsyncEngine) -> None:
    """No statement of it takes a second, whatever the statistics know."""
    async with outdated_statistics(_engine, _fill) as (db, project):
        await _whole_check(db, project)
        async with a_few_rows_known(_engine):
            await _whole_check(db, project)
        await db.execute(text(f"ANALYZE {POINTING_TABLES}"))
        await _whole_check(db, project)


async def test_nothing_of_a_check_is_read_whole_for_each_row(_engine: AsyncEngine) -> None:
    """The plan is asked, not the clock, so that the rows other tests left hide nothing."""
    async with outdated_statistics(_engine, _fill) as (db, project):
        only = ScreeningAiOnlyRepository(db)
        (earlier,) = await only.checks(project)
        drawn = [record.assignment_id for record in await only.records(earlier.id)]
        run = await db.scalar(
            select(ScreeningAiRun.identity).where(ScreeningAiRun.project_id == project)
        )
        articles = list(await db.scalars(select(Article.id).where(Article.project_id == project)))
        reads: dict[str, Callable[[], Awaitable[Any]]] = {
            "barred": lambda: only.barred(project, run),
            "barred, asked before": lambda: only.barred(project, earlier.identity),
            "touched_among": lambda: only.touched_among(project, articles),
            "records": lambda: only.records(earlier.id),
            "record_facts": lambda: only.record_facts(project, drawn),
            "unhandled": lambda: only.unhandled(earlier.id, among=drawn),
            "covered": lambda: only.covered(project),
            "left": lambda: only.left(project),
            "to_go": lambda: only.to_go(project),
            "judged": lambda: only.judged([earlier.id]),
            "decisions_state": lambda: decisions_state(db, project),
            "missed": lambda: only.missed(earlier.id),
            "titles": lambda: only.titles(project, drawn),
            "check_state": lambda: check_state(db, project_id=project, person_id=MANAGER),
        }
        found = {}

        async def ask(known: str) -> None:
            for name, read in reads.items():
                if steps := await rereads(db, read):
                    found[f"{name}, {known}"] = steps

        await ask("no table is known")
        async with a_few_rows_known(_engine):
            await ask("a few rows are known")
    assert found == {}
