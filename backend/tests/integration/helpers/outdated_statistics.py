"""A project that the statistics of no table know of, and what a plan then reads for each row."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import event, func, insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicatePair, ArticleDuplicateVerdict
from app.models.external_selection import ExternalSelection
from app.models.screening import ScreeningArbitration, ScreeningAssignment, ScreeningDecision
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run
from tests.integration.helpers.shared_fixtures import throwaway_project

# The tables that point at articles, or at what does, in the reads under test.
POINTING_TABLES = ", ".join(
    f"public.{model.__tablename__}"
    for model in (
        ArticleDuplicateVerdict,
        ArticleDuplicatePair,
        ScreeningAssignment,
        ScreeningDecision,
        ScreeningArbitration,
        ScreeningAiRun,
        ScreeningAiSuggestion,
        ScreeningAiView,
        ScreeningAiCheck,
        ScreeningAiCheckRecord,
        ExternalSelection,
        Study,
        StudyReport,
        StudyOverlapFlag,
    )
)


async def _vacuum(engine: AsyncEngine, options: str = "") -> None:
    async with engine.connect() as conn:
        autocommit = await conn.execution_options(isolation_level="AUTOCOMMIT")
        await autocommit.execute(text(f"VACUUM {options} public.articles, {POINTING_TABLES}"))


@asynccontextmanager
async def outdated_statistics(
    engine: AsyncEngine, fill: Callable[[AsyncSession], Awaitable[UUID]]
) -> AsyncIterator[tuple[AsyncSession, UUID]]:
    """The project that ``fill`` writes, which the statistics of no table know of.

    Another connection vacuums while the rows are uncommitted: it counts the rows it can see
    over the pages that are there, so the planner expects none of these, whatever the statistics
    were before. Autovacuum does the same to an import, or to a test, that it meets half way. A
    vacuum is not undone by a rollback, hence the second one, once the rows are gone: it leaves
    statistics true to what is there. Nothing here is ever committed.

    Rows committed by others do count, and hide the worst: with none or one in a table, a lookup
    in its index costs as much as reading all of it, and with a few that depends on how large the
    index has grown. An empty database (CI) and a used one therefore plan differently: time is
    not enough, ask :func:`rereads` too, and ask again where :func:`a_few_rows_known`.
    """
    try:
        async with engine.connect() as conn:
            outer = await conn.begin()
            async with AsyncSession(
                conn, expire_on_commit=False, join_transaction_mode="create_savepoint"
            ) as db:
                project_id = await fill(db)
                await _vacuum(engine)
                yield db, project_id
            await outer.rollback()
    finally:
        await _vacuum(engine, "(ANALYZE)")


_KNOWN = 3


@asynccontextmanager
async def a_few_rows_known(engine: AsyncEngine) -> AsyncIterator[None]:
    """The worst case for a lookup of verdicts, answers, or what the AI match stores of a record:
    the statistics know of three rows.

    To Postgres an index of many pages and a few rows costs several pages for each lookup, two
    times that for the two sides of a pair, and more than reading the whole table. With no row
    known, or with a hundred, the index is the cheaper one.

    Use it inside :func:`outdated_statistics`, and before an ANALYZE there: that one holds the
    lock a vacuum waits for. What it commits is a project of its own, deleted at the end, and
    fewer rows when a test left some behind.
    """
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with throwaway_project(sessions) as project_id:
        async with sessions() as db:
            removals = await _missing(db, ArticleDuplicateVerdict)
            answers = await _missing(db, ScreeningDecision)
            ids = [uuid4() for _ in range(_KNOWN + 1)]
            await db.execute(
                insert(Article),
                [{"id": i, "project_id": project_id, "title": "A known record"} for i in ids],
            )
            db.add_all(
                ArticleDuplicateVerdict(
                    project_id=project_id,
                    article_id=copy,
                    kept_article_id=ids[0],
                    verdict="duplicate",
                    basis="pmid",
                    rule="pmid",
                    rule_version=1,
                    score=1.0,
                )
                for copy in ids[1 : removals + 1]
            )
            entered = list(
                await db.scalars(
                    select(ScreeningAssignment.id)
                    .where(ScreeningAssignment.project_id == project_id)
                    .limit(_KNOWN)
                )
            )
            db.add_all(
                ScreeningDecision(
                    assignment_id=assignment,
                    reviewer_id=SEED.primary_profile,
                    decision="include",
                )
                for assignment in entered[:answers]
            )
            await _ai_match_of(db, project_id, entered)
            await db.commit()
        await _vacuum(engine)
        yield


async def _ai_match_of(db: AsyncSession, project_id: UUID, records: list[UUID]) -> None:
    """One reading, one view and one drawn row for each of ``records``."""
    who = SEED.primary_profile
    run = await make_run(db, project_id, who, records)
    check = ScreeningAiCheck(
        project_id=project_id,
        number=1,
        identity="identity",
        needed=1,
        drawn=len(records),
        started_by=who,
    )
    db.add(check)
    await db.flush()
    for position, record in enumerate(records, start=1):
        reading = await add_suggestion(db, run, record)
        db.add(
            ScreeningAiView(
                assignment_id=record, suggestion_id=reading, person_id=who, what="match"
            )
        )
        db.add(
            ScreeningAiCheckRecord(
                check_id=check.id, position=position, assignment_id=record, suggestion_id=reading
            )
        )


async def _missing(
    db: AsyncSession, model: type[ArticleDuplicateVerdict | ScreeningDecision]
) -> int:
    """How many rows the table lacks to hold ``_KNOWN``."""
    there = await db.scalar(select(func.count()).select_from(model))
    return max(0, _KNOWN - (there or 0))


async def rereads(db: AsyncSession, read: Callable[[], Awaitable[Any]]) -> list[str]:
    """What the statements of ``read`` do again for each row, other than one lookup by its key.

    Each is a step whose cost is the rows of one table times those of another once the planner
    guesses wrong: a join inside a subquery run per row, two reads joined by comparing every
    pair of their rows, or a table read per row by no index or by the project's alone.
    """
    conn = await db.connection()
    sent: list[tuple[str, Any]] = []

    def record(_c: Any, _cur: Any, statement: str, parameters: Any, *_: Any) -> None:
        sent.append((statement, parameters))

    event.listen(conn.sync_connection, "before_cursor_execute", record)
    try:
        await read()
    finally:
        event.remove(conn.sync_connection, "before_cursor_execute", record)
    found: list[str] = []
    for statement, parameters in sent:
        # In the order they were sent, so each is planned under the settings it ran with.
        if statement.startswith("SELECT set_config("):
            await conn.exec_driver_sql(statement)
            continue
        if not statement.startswith(("SELECT", "WITH")):
            continue
        plan = await conn.exec_driver_sql(f"EXPLAIN (VERBOSE, FORMAT JSON) {statement}", parameters)
        root = plan.scalar_one()
        root = json.loads(root) if isinstance(root, str) else root
        hashed = set(re.findall(r"hashed (SubPlan \d+)", json.dumps(root)))
        found += _repeated(root[0]["Plan"], hashed, per_row=False)
    return found


_ROW_KEY = re.compile(r"\((?:\w+\.)?(?!(?:project|reviewer)_id\b)(\w*id|article_[ab]) = ")


def _repeated(node: dict[str, Any], hashed: set[str], *, per_row: bool) -> Iterator[str]:
    kind, table = node["Node Type"], node.get("Relation Name")
    if per_row and (kind == "Nested Loop" or kind.endswith("Join")):
        yield f"{kind} for each row"
    if kind == "Nested Loop" and " = " in (compared := node.get("Join Filter", "")):
        yield f"{kind} of every pair of rows, by {compared}"
    if per_row and table and not _ROW_KEY.search(_conditions(node)):
        yield f"{kind} of {table} for each row, by {_conditions(node) or 'no key'}"
    for child in node.get("Plans", ()):
        relation = child["Parent Relationship"]
        again = (relation == "Inner" and kind == "Nested Loop") or (
            relation == "SubPlan" and child["Subplan Name"] not in hashed
        )
        yield from _repeated(child, hashed, per_row=per_row or again)


def _conditions(node: dict[str, Any]) -> str:
    """The index conditions of a scan; a bitmap's are on the index scans under it."""
    below = [_conditions(n) for n in node.get("Plans", ()) if n["Node Type"].startswith("Bitmap")]
    return " ".join(filter(None, [node.get("Index Cond", ""), *below]))
