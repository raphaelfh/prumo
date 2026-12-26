"""ClinicalTrials.gov import: the loop of PubMed over study numbers, on real Postgres.

No test reaches ClinicalTrials.gov: the client is a stub, or the real one over
``httpx.MockTransport`` replaying the recorded ``fixtures/ctgov/ids.json``.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.article_repository import (
    ArticleSyncEventRepository,
    ArticleSyncRunRepository,
    asked_id,
)
from app.services.clinicaltrials_client import (
    ClinicalTrialsClient,
    RegisterFetchError,
    Study,
)
from app.services.pubmed_import_service import PubmedImportService
from app.services.queued_import_service import IMPORT_LOCK, IMPORT_RUN_STALE_AFTER
from app.services.register_import_service import RegisterImportService
from app.services.search.record_ids import title_key
from app.worker.celery_app import celery_app
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

IDS_JSON = Path(__file__).parents[1] / "fixtures" / "ctgov" / "ids.json"
ONE, TWO, THREE = "NCT00000001", "NCT00000002", "NCT00000003"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _url(nct: str) -> str:
    return f"https://clinicaltrials.gov/study/{nct}"


def _study(nct: str, **fields: Any) -> Study:
    values: dict[str, Any] = {
        "title": f"Trial {nct}",
        "summary": "What it studies.",
        "first_posted": "2020-02-21",
    }
    return Study(nct=nct, **{**values, **fields})


class _Stub:
    """Answers the studies it holds, whatever else it was asked; records what was asked."""

    def __init__(
        self,
        *studies: Study,
        during: Callable[[], Awaitable[None]] | None = None,
        error: Exception | None = None,
    ) -> None:
        self.held = {study.nct: study for study in studies}
        self.asked: list[list[str]] = []
        self.during = during
        self.error = error

    async def studies(self, ids: Sequence[str]) -> dict[str, Study]:
        self.asked.append(list(ids))
        if self.during is not None:
            await self.during()
        if self.error is not None:
            raise self.error
        return dict(self.held)


class _NoGate:
    async def wait(self) -> None:
        return None


async def _search(db: AsyncSession, pid: UUID, *, source: str = "clinicaltrials") -> SearchRun:
    search = SearchRun(
        project_id=pid,
        created_by=SEED.primary_profile,
        source=source,
        kind="register",
        searched_on=date(2026, 12, 1),
        query_text="heart",
        query_origin="run_here",
        found_ids=[],
    )
    db.add(search)
    await db.flush()
    return search


async def _run(
    db: AsyncSession, pid: UUID, *, source: str = "clinicaltrials", search: SearchRun | None = None
) -> UUID:
    search = search or await _search(db, pid)
    run = await ArticleSyncRunRepository(db).create_run(
        project_id=pid,
        requested_by_user_id=SEED.primary_profile,
        source=source,
        source_collection_key=None,
        search_run_id=search.id,
    )
    return run.id


async def _import(
    db: AsyncSession, pid: UUID, run_id: UUID, ids: list[str], client: Any, **kwargs: Any
) -> str | None:
    return await RegisterImportService(db).run_import(
        project_id=pid, sync_run_id=run_id, ids=ids, client=client, **kwargs
    )


async def _article(db: AsyncSession, pid: UUID, **fields: Any) -> Article:
    fields.setdefault("title", "Stored title")
    article = Article(project_id=pid, **fields)
    db.add(article)
    await db.flush()
    return article


def _complete(nct: str) -> dict[str, Any]:
    return {
        "abstract": "Stored",
        "publication_year": 2001,
        "publication_month": 2,
        "publication_day": 3,
        "url_landing": _url(nct),
    }


async def _holds(
    db: AsyncSession,
    pid: UUID,
    article: Article,
    record_id: str,
    *,
    key: str | None = None,
    channel: str = "ris",
) -> None:
    """An event of an earlier import that gave ``article`` the id in the register."""
    run_id = await _run(db, pid, source=channel)
    await ArticleSyncEventRepository(db).create_event(
        project_id=pid,
        sync_run_id=run_id,
        status="inserted",
        zotero_item_key=None,
        article_id=article.id,
        event_payload={"position": 0, **({"title_key": key} if key else {})},
        source_record_id=record_id,
    )


async def _articles(db: AsyncSession, pid: UUID) -> list[Article]:
    rows = await db.scalars(
        select(Article)
        .where(Article.project_id == pid)
        .order_by(Article.url_landing)
        .execution_options(populate_existing=True)
    )
    return list(rows)


async def _events(db: AsyncSession, run_id: UUID) -> dict[str, ArticleSyncEvent]:
    """The run's events by the number asked for."""
    rows = await db.scalars(
        select(ArticleSyncEvent)
        .where(ArticleSyncEvent.sync_run_id == run_id)
        .execution_options(populate_existing=True)
    )
    return {event.event_payload["nct"]: event for event in rows}


async def _run_row(db: AsyncSession, run_id: UUID) -> ArticleSyncRun:
    return (
        await db.scalars(
            select(ArticleSyncRun)
            .where(ArticleSyncRun.id == run_id)
            .execution_options(populate_existing=True)
        )
    ).one()


async def _answered(db: AsyncSession, run_id: UUID) -> set[str | None]:
    rows = await db.scalars(
        select(asked_id())
        .select_from(ArticleSyncEvent)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .where(ArticleSyncRun.id == run_id)
    )
    return set(rows)


# ---------------------------------------------------------------------------
# What a study becomes
# ---------------------------------------------------------------------------


async def test_studies_become_articles(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    client = ClinicalTrialsClient(
        _NoGate(),
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=IDS_JSON.read_bytes())),
    )
    run_id = await _run(db_session, pid)

    status = await _import(db_session, pid, run_id, ["NCT00000102", "NCT04280705"], client)

    assert status == "completed"
    brief_only, official = await _articles(db_session, pid)
    assert brief_only.title == (
        "Congenital Adrenal Hyperplasia: Calcium Channels as Therapeutic Targets"
    )
    assert official.title.startswith("A Multicenter, Adaptive, Randomized Blinded")
    assert official.abstract.startswith("This study is an adaptive, randomized")
    assert (
        official.publication_year,
        official.publication_month,
        official.publication_day,
    ) == (2020, 2, 21)
    assert official.url_landing == _url("NCT04280705")
    assert official.ingestion_source == "clinicaltrials"
    assert (official.authors, official.journal_title, official.doi, official.pmid) == (
        None,
        None,
        None,
        None,
    )
    events = await _events(db_session, run_id)
    assert {e.status for e in events.values()} == {"inserted"}
    assert events["NCT04280705"].article_id == official.id
    run = await _run_row(db_session, run_id)
    assert (run.status, run.total_received, run.persisted) == ("completed", 2, 2)


async def test_an_id_not_returned_is_not_found(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    # THREE is answered though nobody asked for it.
    stub = _Stub(_study(ONE, first_posted="2020-02"), _study(THREE))

    await _import(db_session, pid, run_id, [ONE, TWO], stub)

    events = await _events(db_session, run_id)
    assert set(events) == {ONE, TWO}
    missing = events[TWO]
    assert (missing.status, missing.article_id) == ("not_found", None)
    assert missing.event_payload == {"nct": TWO}
    assert missing.source_record_id == TWO
    [article] = await _articles(db_session, pid)
    assert (article.publication_year, article.publication_month, article.publication_day) == (
        2020,
        2,
        None,
    )


async def test_an_odd_study_does_not_cost_its_neighbour(db_session: AsyncSession) -> None:
    def entry(nct: str, title: Any, posted: str) -> dict[str, Any]:
        return {
            "protocolSection": {
                "identificationModule": {"nctId": nct, "briefTitle": title},
                "statusModule": {"studyFirstPostDateStruct": {"date": posted}},
            }
        }

    body = {
        "studies": [entry(ONE, "a\x00b", "2020-99-00"), entry(TWO, 5, ""), entry(THREE, "c", "")]
    }
    client = ClinicalTrialsClient(
        _NoGate(), transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body))
    )
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)

    assert await _import(db_session, pid, run_id, [ONE, TWO, THREE], client) == "completed"

    events = await _events(db_session, run_id)
    assert {nct: (e.status, e.error_code) for nct, e in events.items()} == {
        ONE: ("inserted", None),
        TWO: ("failed", "PARSE_ERROR"),
        THREE: ("inserted", None),
    }
    first, _ = await _articles(db_session, pid)
    assert (first.title, first.publication_year, first.publication_month) == ("ab", None, None)


async def test_the_same_number_is_the_same_record(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    first = await _search(db_session, pid)
    await _import(
        db_session, pid, await _run(db_session, pid, search=first), [ONE], _Stub(_study(ONE))
    )
    first.withdrawn_at, first.withdrawn_by = datetime.now(UTC), SEED.primary_profile
    await db_session.flush()
    second = await _run(db_session, pid)

    await _import(db_session, pid, second, [ONE], _Stub(_study(ONE)))

    assert (await _events(db_session, second))[ONE].status == "unchanged"
    assert len(await _articles(db_session, pid)) == 1


async def test_a_study_of_a_ris_file_is_found_by_its_number(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _article(db_session, pid, title="From the file", ingestion_source="RIS")
    await _holds(db_session, pid, article, ONE)
    run_id = await _run(db_session, pid)

    await _import(db_session, pid, run_id, [ONE], _Stub(_study(ONE)))

    [found] = await _articles(db_session, pid)
    assert (found.id, found.title, found.ingestion_source) == (article.id, "From the file", "RIS")
    assert (found.abstract, found.url_landing) == ("What it studies.", _url(ONE))
    assert (await _events(db_session, run_id))[ONE].status == "updated"


async def test_a_paper_with_the_same_link_or_title_is_not_merged(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    paper = await _article(db_session, pid, title=f"Trial {ONE}", url_landing=_url(ONE))
    run_id = await _run(db_session, pid)

    await _import(db_session, pid, run_id, [ONE], _Stub(_study(ONE)))

    event = (await _events(db_session, run_id))[ONE]
    assert event.status == "inserted"
    assert event.article_id != paper.id
    assert len(await _articles(db_session, pid)) == 2


async def test_a_deleted_article_comes_back_with_a_new_search(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _import(db_session, pid, await _run(db_session, pid), [ONE], _Stub(_study(ONE)))
    await db_session.execute(delete(Article).where(Article.project_id == pid))
    second = await _run(db_session, pid)

    await _import(db_session, pid, second, [ONE], _Stub(_study(ONE)))

    assert (await _events(db_session, second))[ONE].status == "inserted"
    assert len(await _articles(db_session, pid)) == 1


async def test_a_second_delivery_asks_only_for_what_is_missing(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    await _import(db_session, pid, run_id, [ONE], _Stub(_study(ONE)))
    await db_session.execute(
        text("UPDATE public.article_sync_runs SET status = 'running' WHERE id = :id"),
        {"id": str(run_id)},
    )
    stub = _Stub(_study(ONE), _study(TWO))

    assert await _import(db_session, pid, run_id, [ONE, TWO], stub) == "completed"

    assert stub.asked == [[TWO]]
    assert set(await _events(db_session, run_id)) == {ONE, TWO}
    assert (await _run_row(db_session, run_id)).persisted == 2


async def test_an_event_keeps_the_number_asked_for_and_the_title_given(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    inserted, updated, fetched, unfetched = (f"NCT0000001{n}" for n in range(4))
    blank = await _article(db_session, pid)
    await _holds(db_session, pid, blank, updated)
    full = await _article(db_session, pid, **_complete(fetched))
    await _holds(db_session, pid, full, fetched)
    known = await _article(db_session, pid, **_complete(unfetched))
    await _holds(db_session, pid, known, unfetched, key=title_key("The title given before"))
    ids = [inserted, updated, fetched, unfetched]
    stub = _Stub(*(_study(nct) for nct in ids))
    run_id = await _run(db_session, pid)

    await _import(db_session, pid, run_id, ids, stub)

    assert stub.asked == [[inserted, updated, fetched]]
    events = await _events(db_session, run_id)
    assert {nct: e.status for nct, e in events.items()} == {
        inserted: "inserted",
        updated: "updated",
        fetched: "unchanged",
        unfetched: "unchanged",
    }
    for nct in (inserted, updated, fetched):
        assert events[nct].event_payload == {"nct": nct, "title_key": title_key(f"Trial {nct}")}
    assert events[unfetched].event_payload == {
        "nct": unfetched,
        "title_key": title_key("The title given before"),
    }
    assert all(events[nct].source_record_id == nct for nct in ids)


async def test_a_match_keeps_the_suffixed_id_of_its_article(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    old = datetime.now(UTC) - timedelta(days=2)
    oldest = await _article(db_session, pid, created_at=old)
    newer = await _article(db_session, pid)
    # The newer article's event is the older one: the match goes by the article.
    await _holds(db_session, pid, newer, ONE)
    await _holds(db_session, pid, oldest, f"{ONE}#2")
    run_id = await _run(db_session, pid)

    await _import(db_session, pid, run_id, [ONE], _Stub(_study(ONE)))

    event = (await _events(db_session, run_id))[ONE]
    assert event.article_id == oldest.id
    assert event.source_record_id == f"{ONE}#2"
    assert event.event_payload["nct"] == ONE


async def test_a_complete_article_is_not_asked_for(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    keyed = await _article(db_session, pid, **_complete(ONE))
    await _holds(db_session, pid, keyed, ONE, key=title_key("Given"))
    unkeyed = await _article(db_session, pid, **_complete(TWO))
    await _holds(db_session, pid, unkeyed, TWO)
    stub = _Stub(_study(TWO))
    run_id = await _run(db_session, pid)

    await _import(db_session, pid, run_id, [ONE, TWO], stub)

    assert stub.asked == [[TWO]]
    assert {e.status for e in (await _events(db_session, run_id)).values()} == {"unchanged"}


@pytest.mark.parametrize("change", ["deleted", "emptied", "moved"])
async def test_an_article_changed_during_the_fetch_is_not_a_study_not_found(
    db_session: AsyncSession, change: str
) -> None:
    """The number left out of the request gets no event, so it can be asked for again."""
    pid, elsewhere = await make_project(db_session), await make_project(db_session)
    complete = await _article(db_session, pid, **_complete(ONE))
    await _holds(db_session, pid, complete, ONE, key=title_key("Given"))
    incomplete = await _article(db_session, pid)
    await _holds(db_session, pid, incomplete, THREE)
    both = [complete.id, incomplete.id]

    async def happen() -> None:
        if change == "deleted":
            await db_session.execute(delete(Article).where(Article.id.in_(both)))
            return
        fields = {"abstract": None} if change == "emptied" else {"project_id": elsewhere}
        await db_session.execute(update(Article).where(Article.id.in_(both)).values(fields))

    stub = _Stub(_study(TWO), _study(THREE), during=happen)
    run_id = await _run(db_session, pid)

    assert await _import(db_session, pid, run_id, [ONE, TWO, THREE], stub) == "completed"

    assert stub.asked == [[TWO, THREE]]
    events = await _events(db_session, run_id)
    third = "updated" if change == "emptied" else "inserted"
    assert {nct: e.status for nct, e in events.items()} == {TWO: "inserted", THREE: third}
    assert await _answered(db_session, run_id) == {TWO, THREE}


# ---------------------------------------------------------------------------
# The run
# ---------------------------------------------------------------------------


async def test_the_status_counts_what_failed_and_what_did_not_come(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    await _import(db_session, pid, run_id, [ONE, TWO], _Stub(_study(ONE, title=None)))

    read = await PubmedImportService(db_session).get_run(
        project_id=pid, requester_id=SEED.primary_profile, sync_run_id=run_id
    )

    assert (read.source, read.failed, read.fetch_failed, read.not_found) == (
        "clinicaltrials",
        2,
        1,
        1,
    )
    event = (await _events(db_session, run_id))[ONE]
    assert (event.status, event.error_code, event.event_payload) == (
        "failed",
        "PARSE_ERROR",
        {"nct": ONE},
    )


async def test_three_failures_in_a_row_stop_the_import(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    stub = _Stub(error=RegisterFetchError("ClinicalTrials.gov answered 503"))

    status = await _import(db_session, pid, run_id, [ONE, TWO, THREE], stub, batch_size=1)

    assert status == "failed"
    assert (await _run_row(db_session, run_id)).failure_summary == {
        "error_code": "REGISTER_UNAVAILABLE"
    }
    events = await _events(db_session, run_id)
    assert {e.error_code for e in events.values()} == {"REGISTER_UNAVAILABLE"}
    assert set(events) == {ONE, TWO}
    read = await PubmedImportService(db_session).get_run(
        project_id=pid, requester_id=SEED.primary_profile, sync_run_id=run_id
    )
    assert (read.error_code, read.fetch_failed) == ("REGISTER_UNAVAILABLE", 2)


async def test_a_stalled_import_is_stale(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    await db_session.execute(
        text("UPDATE public.article_sync_runs SET created_at = :at WHERE id = :id"),
        {"at": datetime.now(UTC) - IMPORT_RUN_STALE_AFTER, "id": str(run_id)},
    )
    read = await PubmedImportService(db_session).get_run(
        project_id=pid, requester_id=SEED.primary_profile, sync_run_id=run_id
    )
    stub = _Stub(_study(ONE))

    status = await _import(db_session, pid, run_id, [ONE], stub)

    assert (read.status, read.error_code) == ("failed", "IMPORT_STALE")
    assert status == "failed"
    assert stub.asked == []
    assert (await _run_row(db_session, run_id)).failure_summary == {"error_code": "IMPORT_STALE"}


async def test_no_call_waits_under_the_lock(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as s:
            run_id = await _run(s, pid)
            await s.commit()
        async with session_factory() as s:

            async def look() -> None:
                seen.append((s.in_transaction(), pool.checkedout()))

            stub = _Stub(_study(ONE), _study(TWO), during=look)
            status = await _import(s, pid, run_id, [ONE, TWO], stub, batch_size=1)

    assert status == "completed"
    assert seen == [(False, 0)] * 2


def test_two_channels_share_one_lock() -> None:
    assert str(IMPORT_LOCK) == "e2d0f3dc-4692-406e-bcaa-5df90c43fcf6"


# ---------------------------------------------------------------------------
# The task
# ---------------------------------------------------------------------------


def _apply_task(
    monkeypatch: pytest.MonkeyPatch, run_import: AsyncMock
) -> tuple[dict[str, str], MagicMock, AsyncMock, dict[str, Any]]:
    """``import_register_task`` in this process, over a fake service and session."""
    from app.worker.tasks.import_tasks import import_register_task

    monkeypatch.setattr(celery_app.conf, "task_always_eager", True)
    monkeypatch.setattr(celery_app.conf, "task_eager_propagates", True)
    ask = AsyncMock()
    monkeypatch.setattr("app.worker.tasks.import_tasks.request_check_after_import", ask)

    @asynccontextmanager
    async def session() -> Any:
        yield AsyncMock()

    service = MagicMock()
    service.run_import = run_import
    service.mark_failed = AsyncMock()
    monkeypatch.setattr("app.worker._session.worker_session", session)
    monkeypatch.setattr(
        "app.services.register_import_service.RegisterImportService",
        MagicMock(return_value=service),
    )
    kwargs = {
        "project_id": str(uuid4()),
        "sync_run_id": str(uuid4()),
        "nct_ids": [ONE],
        "trace_id": "t-1",
    }
    result = import_register_task.apply(kwargs=kwargs).get(timeout=5)
    return result, service, ask, kwargs


@pytest.mark.parametrize(
    ("outcome", "status", "error_code"),
    [
        (None, "completed", None),
        (RuntimeError(ONE), "failed", None),
        (SoftTimeLimitExceeded(), "failed", "IMPORT_TIME_LIMIT"),
    ],
    ids=["end", "failure", "time limit"],
)
def test_the_duplicate_check_is_asked_for_on_every_way_out(
    monkeypatch: pytest.MonkeyPatch,
    outcome: BaseException | None,
    status: str,
    error_code: str | None,
) -> None:
    run_import = AsyncMock(return_value="completed", side_effect=outcome)

    result, service, ask, kwargs = _apply_task(monkeypatch, run_import)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": status}
    assert run_import.await_args.kwargs["ids"] == [ONE]
    ask.assert_awaited_once()
    assert ask.await_args.args[1] == UUID(kwargs["project_id"])
    if outcome is None:
        service.mark_failed.assert_not_awaited()
    else:
        assert service.mark_failed.await_args.kwargs.get("error_code") == error_code


async def test_the_log_holds_counts_only(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _run(db_session, pid)
    secret = f"heart failure {ONE}"
    stub = _Stub(error=RegisterFetchError(secret))

    with capture_logs() as logs:
        await _import(db_session, pid, run_id, [ONE, TWO, THREE], stub, batch_size=1)

    assert "NCT" not in str(logs) and "heart" not in str(logs)
    logs = [log for log in logs if log["event"].startswith("register_import.")]
    assert [log["event"] for log in logs] == [
        "register_import.fetch_failed",
        "register_import.fetch_failed",
        "register_import.unavailable",
    ]
    assert [log.get("failed_batches") for log in logs] == [None, None, 3]
    allowed = {"event", "log_level", "sync_run_id", "count", "failed_batches", "error_type"}
    for log in logs:
        assert set(log) <= allowed
        assert log["error_type"] == "RegisterFetchError"


@pytest.mark.parametrize("outcome", [RuntimeError(f"heart {ONE}"), SoftTimeLimitExceeded()])
def test_the_log_of_a_failed_task_holds_no_text(
    monkeypatch: pytest.MonkeyPatch, outcome: BaseException
) -> None:
    with capture_logs() as logs:
        _apply_task(monkeypatch, AsyncMock(side_effect=outcome))

    [log] = [log for log in logs if log["event"].startswith("register_import.")]
    assert "exc_info" not in log
    assert "heart" not in str(log) and "NCT" not in str(log)
