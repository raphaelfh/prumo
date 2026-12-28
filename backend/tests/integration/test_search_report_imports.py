"""Whether the import of a search made elsewhere is complete, when its records came without a
file: from Zotero or from a pasted list of PMIDs. The report's read, on rows written directly."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncRun
from app.schemas.search_report import SearchReportRun
from app.services.search.report import search_report
from tests.integration.conftest import SEED
from tests.integration.helpers.search_events import add_event, add_run, add_search
from tests.integration.helpers.shared_fixtures import make_project

_NOW = datetime.now(UTC)
_PAGE_FAILED = {"error_code": "ZOTERO_PAGE_FAILED"}
_OUT_OF_TIME = {"error_code": "IMPORT_TIME_LIMIT"}


async def _run(
    db: AsyncSession,
    pid: UUID,
    search: UUID,
    events: dict[str, str],
    *,
    channel: str = "zotero",
    status: str = "completed",
    total: int | None = None,
    summary: dict[str, Any] | None = None,
    error: str | None = None,
    order: int = 0,
    collection: str | None = None,
    earlier: dict[str, str] | None = None,
) -> None:
    """One import of ``search`` with an event per id; ``error`` is that of the failed ones.

    ``earlier`` are the events of a first delivery of the same run, which its worker did not
    end: the second one began again, and the run's counters are its own.
    """
    answered = len(events) - list(events.values()).count("removed_at_source")
    refused = list(events.values()).count("failed")
    counters = {"persisted": answered - refused, "failed": refused} if channel == "zotero" else {}
    run = await add_run(db, pid, channel, search=search)
    await db.execute(
        update(ArticleSyncRun)
        .where(ArticleSyncRun.id == run)
        .values(
            status=status,
            total_received=len(events) if total is None else total,
            failure_summary=summary,
            started_at=_NOW + timedelta(minutes=order),
            source_collection_key=collection,
            **counters,
        )
    )
    for one, outcome in [*(earlier or {}).items(), *events.items()]:
        await add_event(
            db,
            run,
            None,
            outcome,
            rid=one if channel == "pubmed" else f"zotero:{one}",
            pmid=one if channel == "pubmed" else None,
            error_code=error if outcome == "failed" else None,
        )


async def _only(db: AsyncSession, pid: UUID) -> SearchReportRun:
    [search] = (await search_report(db, project_id=pid, user_id=SEED.primary_profile)).searches
    return search


@pytest.mark.parametrize("channel", ["zotero", "pubmed"])
@pytest.mark.parametrize(
    ("events", "run", "expected"),
    [
        ({"1": "success", "2": "updated"}, {}, (False, 0)),
        ({"1": "success", "2": "failed"}, {"status": "failed"}, (True, 0)),
        ({"1": "success", "2": "failed"}, {}, (True, 0)),
        ({"1": "success"}, {"status": "failed", "total": 3}, (True, 0)),
        ({"1": "success"}, {"status": "running", "total": 3}, (True, 0)),
        ({}, {"status": "pending"}, (True, 0)),
        ({}, {"status": "failed"}, (True, 0)),
        ({"1": "success"}, {"status": "failed", "summary": _PAGE_FAILED}, (True, 0)),
        ({"1": "success"}, {"summary": {"truncated_at": 1}}, (True, 0)),
        ({"1": "success"}, {"status": "failed"}, (False, 0)),
        ({"1": "success", "2": "not_found"}, {}, (False, 0)),
        ({"1": "unchanged"}, {}, (False, 0)),
        ({"1": "success", "2": "failed"}, {"error": "PARSE_ERROR"}, (False, 1)),
    ],
    ids=[
        "whole",
        "an-item-failed",
        "a-batch-failed",
        "stopped",
        "running",
        "pending",
        "never-started",
        "page-failed",
        "cut",
        "stopped-after-the-last-answer",
        "not-found",
        "unchanged",
        "unreadable",
    ],
)
async def test_one_import(
    db_session: AsyncSession,
    channel: str,
    events: dict[str, str],
    run: dict[str, Any],
    expected: tuple[bool, int],
) -> None:
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase", reported_count=812)
    await _run(db_session, pid, embase, events, channel=channel, **run)

    search = await _only(db_session, pid)

    assert (search.unfinished, search.unreadable) == expected


_STOPPED = {"events": {"1": "success"}, "status": "failed", "total": 3}
_LIST = {"channel": "pubmed"}
_FAILED = {"events": {"1": "success", "2": "failed"}, "status": "failed"}
_ALL = {"1": "updated", "2": "success", "3": "success"}


@pytest.mark.parametrize(
    ("first", "second", "unfinished"),
    [
        (_FAILED, {"events": {"2": "success"}}, False),
        (_FAILED, {"events": {"3": "success"}}, True),
        (_STOPPED, {"events": _ALL}, False),
        (_STOPPED, {"events": {"2": "success"}}, False),
        (_STOPPED | _LIST, {"events": {"2": "success"}} | _LIST, True),
        (_STOPPED, {"events": _ALL, "status": "failed", "total": 9}, True),
        (_STOPPED, {"events": _ALL, "collection": "OTHER"}, True),
        (_STOPPED, {"events": _ALL, "channel": "pubmed"}, True),
        (_STOPPED, {"events": _ALL, "order": -1}, True),
    ],
    ids=[
        "the-failed-one-came",
        "another-one-came",
        "imported-again-whole",
        "a-collection-that-became-smaller",
        "a-shorter-list",
        "again-stopped",
        "another-collection",
        "another-channel",
        "the-whole-one-was-before",
    ],
)
async def test_a_later_import_completes_an_earlier_one(
    db_session: AsyncSession, first: dict[str, Any], second: dict[str, Any], unfinished: bool
) -> None:
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    await _run(db_session, pid, embase, **first)
    await _run(db_session, pid, embase, **{"order": 1, **second})

    assert (await _only(db_session, pid)).unfinished is unfinished


async def test_a_run_from_before_its_repeats_were_kept_counts_those_it_answered(
    db_session: AsyncSession,
) -> None:
    """Three entries, one of them a repeat, are fewer records than the three it stopped short of."""
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    await _run(db_session, pid, embase, channel="pubmed", **_STOPPED)
    repeated = await add_run(db_session, pid, "pubmed", search=embase)
    for one, outcome in (("1", "updated"), ("1", "duplicate_in_request"), ("2", "success")):
        await add_event(db_session, repeated, None, outcome, rid=one, pmid=one)
    await db_session.execute(
        update(ArticleSyncRun)
        .where(ArticleSyncRun.id == repeated)
        .values(total_received=3, started_at=_NOW + timedelta(minutes=1))
    )

    assert (await _only(db_session, pid)).unfinished is True


_THREE = {"1": "success", "2": "success", "3": "success"}
_AGAIN = {"1": "updated", "2": "updated", "3": "updated"}


@pytest.mark.parametrize(
    ("earlier", "events", "run", "unfinished"),
    [
        (_THREE, _AGAIN, {"status": "running", "total": 5}, True),
        (_THREE, _AGAIN, {"status": "failed", "total": 5, "summary": _OUT_OF_TIME}, True),
        (_THREE, _AGAIN, {"status": "failed", "summary": _OUT_OF_TIME}, True),
        (_THREE, {"1": "updated"}, {"status": "running", "total": 2}, True),
        (_THREE, {**_AGAIN, "4": "success"}, {}, False),
        ({"1": "failed"}, {"1": "success"}, {}, False),
        ({"1": "success"}, {"1": "failed"}, {"status": "failed"}, False),
        ({"1": "failed"}, {"1": "failed"}, {"status": "failed"}, True),
        ({"1": "success", "9": "removed_at_source"}, {}, {"status": "running", "total": 2}, True),
    ],
    ids=[
        "stopped-twice",
        "out-of-time",
        "its-own-word-that-it-was-cut",
        "the-collection-changed-between",
        "the-second-was-whole",
        "failed-then-came",
        "came-then-failed",
        "failed-twice",
        "a-removed-item-is-not-received",
    ],
)
async def test_a_zotero_run_delivered_twice(
    db_session: AsyncSession,
    earlier: dict[str, str],
    events: dict[str, str],
    run: dict[str, Any],
    unfinished: bool,
) -> None:
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    await _run(db_session, pid, embase, events, earlier=earlier, **run)

    assert (await _only(db_session, pid)).unfinished is unfinished


async def test_an_event_of_an_older_worker_names_the_same_record(
    db_session: AsyncSession,
) -> None:
    """It kept the item's key alone; a later import of the item answers it, and adds none."""
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    old = await add_run(db_session, pid, "zotero", search=embase)
    await add_event(db_session, old, None, "failed", zotero_key="A")
    await add_event(db_session, old, None, "success", zotero_key="B")
    new = await add_run(db_session, pid, "zotero", search=embase)
    for key in "AB":
        await add_event(db_session, new, None, "updated", f"zotero:{key}", zotero_key=key)

    search = await _only(db_session, pid)

    assert (search.unfinished, search.imported) == (False, 2)


async def test_an_event_without_an_id_answers_for_no_other(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    run = await add_run(db_session, pid, "zotero", search=embase)
    await add_event(db_session, run, None, "failed")
    await add_event(db_session, run, None, "success")

    assert (await _only(db_session, pid)).unfinished is True


async def test_an_import_of_another_search_or_of_none_says_nothing(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    whole = await add_search(db_session, pid, "embase")
    await _run(db_session, pid, whole, {"1": "success"})
    withdrawn = await add_search(db_session, pid, "scopus", withdrawn=True)
    await _run(db_session, pid, withdrawn, {}, status="failed")
    await add_event(
        db_session, await add_run(db_session, pid, "zotero"), None, "failed", "zotero:1"
    )

    assert (await _only(db_session, pid)).unfinished is False
