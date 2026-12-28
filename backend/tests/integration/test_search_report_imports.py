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
) -> None:
    """One import of ``search`` with an event per id; ``error`` is that of the failed ones."""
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
        )
    )
    for one, outcome in events.items():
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
_FAILED = {"events": {"1": "success", "2": "failed"}, "status": "failed"}
_ALL = {"1": "updated", "2": "success", "3": "success"}


@pytest.mark.parametrize(
    ("first", "second", "unfinished"),
    [
        (_FAILED, {"events": {"2": "success"}}, False),
        (_FAILED, {"events": {"3": "success"}}, True),
        (_STOPPED, {"events": _ALL}, False),
        (_STOPPED, {"events": {"2": "success"}}, True),
        (_STOPPED, {"events": _ALL, "status": "failed", "total": 9}, True),
        (_STOPPED, {"events": _ALL, "collection": "OTHER"}, True),
        (_STOPPED, {"events": _ALL, "channel": "pubmed"}, True),
        (_STOPPED, {"events": _ALL, "order": -1}, True),
    ],
    ids=[
        "the-failed-one-came",
        "another-one-came",
        "imported-again-whole",
        "a-retry-of-less",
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
