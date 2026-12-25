"""Run a pasted PubMed query and retry its import: what is stored, queued and refused.

Each request has a session of its own, and the queued import is played by calling its
service with what ``delay`` was given. No test reaches NCBI.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from urllib.parse import parse_qs
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import Response
from limits import RateLimitItem
from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.api.deps.pubmed import pubmed_opener
from app.api.v1.endpoints import pubmed_import
from app.core.config import settings
from app.core.deps import get_db
from app.core.error_handler import ConflictError, RateLimitError
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_delete_service import delete_project_articles
from app.services.prisma_service import prisma_counts
from app.services.pubmed_client import PubMedFetchError, PubMedSearch
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK, PubmedImportService
from app.services.search import pubmed_run
from app.services.search.identified import identified_by_source
from app.services.search.pubmed_run import (
    QueuedImport,
    outstanding_ids,
    retry_pubmed_search,
    run_pubmed_search,
)
from app.services.search.quotas import CHECKS, RUNS, spend
from app.worker import queue_health
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory, count_rows, run_sql
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_events import add_search, withdraw_search
from tests.integration.helpers.shared_fixtures import fixture_client, throwaway_project

_MARKER = "zz-marker-query"
_QUERY = f"  {_MARKER} AND  hea*\n OR x[tiab] "


def _ids(count: int, first: int = 41_000_001) -> list[str]:
    return [str(first + n) for n in range(count)]


class _PubMed:
    """A client that finds ``ids``; ``count`` when PubMed's differs, ``None`` fails."""

    def __init__(self) -> None:
        self.ids: list[str] | None = _ids(3)
        self.count: int | None = None
        self.during: Callable[[], Any] | None = None
        self.calls: list[tuple[str, int]] = []

    async def esearch(self, query: str, *, limit: int) -> PubMedSearch:
        self.calls.append((query, limit))
        if self.during and inspect.isawaitable(waiting := self.during()):
            await waiting
        if self.ids is None:
            raise PubMedFetchError("esearch request failed: ReadTimeout")
        count = len(self.ids) if self.count is None else self.count
        return PubMedSearch(
            count=count, ids=tuple(self.ids[:limit]), reading="read", skipped=("dropped",)
        )

    @asynccontextmanager
    async def open(self) -> AsyncIterator[Any]:
        yield self


@dataclass
class _Project:
    factory: Factory
    pid: UUID
    user: UUID
    pubmed: _PubMed
    delay: MagicMock
    token: str = field(default_factory=lambda: uuid4().hex)

    async def member(self, role: str = "reviewer") -> UUID:
        return await _member(self.factory, self.pid, role)

    async def request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        user: UUID | None = None,
        token: str | None = None,
    ) -> Response:
        """One request on a session of its own, as in the server."""

        async def own_session() -> AsyncGenerator[AsyncSession, None]:
            async with self.factory() as session:
                yield session

        async with self.factory() as unused, client_as(str(user or self.user), unused) as client:
            app.dependency_overrides[get_db] = own_session
            return await client.request(
                method,
                f"/api/v1/projects/{self.pid}/searches/{path}",
                json=body,
                headers={"Authorization": f"Bearer {token or self.token}"},
            )

    async def run(self, query: str = _QUERY, **kwargs: Any) -> Response:
        return await self.request("POST", "pubmed", {"query_text": query}, **kwargs)

    async def retry(self, search_id: Any, **kwargs: Any) -> Response:
        return await self.request("POST", f"{search_id}/import", **kwargs)

    async def work(self, handler: Any = None, *, batch_size: int = 200) -> str | None:
        """What the worker does with the last queued import."""
        queued = self.delay.call_args.kwargs
        async with self.factory() as session:
            return await PubmedImportService(session).run_import(
                project_id=self.pid,
                sync_run_id=UUID(queued["sync_run_id"]),
                pmids=queued["pmids"],
                client=fixture_client(handler or _efetch()),
                batch_size=batch_size,
            )

    async def failed_search(self) -> str:
        """A search whose import could not be queued; its id."""
        self.delay.side_effect = ConnectionError("broker down")
        data = (await self.run()).json()["data"]
        self.delay.side_effect = None
        self.delay.reset_mock()
        return str(data["search_id"])

    async def searches(self) -> list[SearchRun]:
        async with self.factory() as session:
            query = select(SearchRun).where(SearchRun.project_id == self.pid)
            return list(await session.scalars(query.order_by(SearchRun.created_at)))

    async def runs(self) -> list[ArticleSyncRun]:
        async with self.factory() as session:
            query = select(ArticleSyncRun).where(ArticleSyncRun.project_id == self.pid)
            return list(await session.scalars(query.order_by(ArticleSyncRun.started_at)))

    async def pmids(self) -> set[str | None]:
        async with self.factory() as session:
            return set(
                await session.scalars(select(Article.pmid).where(Article.project_id == self.pid))
            )

    async def identified(self) -> dict[str, int]:
        async with self.factory() as session:
            return {r.source: r.count for r in await identified_by_source(session, self.pid)}

    async def rows(self) -> tuple[int, int]:
        return (
            await count_rows(self.factory, SearchRun, self.pid),
            await count_rows(self.factory, ArticleSyncRun, self.pid),
        )


async def _member(factory: Factory, project_id: UUID, role: str) -> UUID:
    async with factory() as session:
        user_id = await add_member(session, project_id, role)
        await session.commit()
    return user_id


def _efetch(*, fails: Any = (), absent: Any = ()) -> Callable[[httpx.Request], Response]:
    """Answer the records asked for; a batch with an id of ``fails`` is a 500."""

    def handler(request: httpx.Request) -> Response:
        asked = parse_qs(request.content.decode())["id"][0].split(",")
        if set(asked) & set(fails):
            return Response(500)
        records = "".join(
            f"<PubmedArticle><MedlineCitation><PMID>{pmid}</PMID><Article>"
            f"<ArticleTitle>Study {pmid}</ArticleTitle></Article></MedlineCitation></PubmedArticle>"
            for pmid in asked
            if pmid not in absent
        )
        return Response(200, content=f"<PubmedArticleSet>{records}</PubmedArticleSet>".encode())

    return handler


def _error(response: Response) -> tuple[int, str, str]:
    error = response.json()["error"]
    return response.status_code, error["code"], error["message"]


def _left(quota: RateLimitItem, name: str, user_id: UUID) -> int:
    """How much of the quota the person still has; spends it all."""
    for spent in range(quota.amount + 1):
        try:
            spend(quota, name, user_id)
        except RateLimitError:
            return spent
    raise AssertionError("no quota")


@pytest.fixture
def delay(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    """Email configured, queue up, every enqueue recorded."""
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    fake = MagicMock()
    monkeypatch.setattr(pubmed_import.import_pubmed_task, "delay", fake)
    return fake


@pytest.fixture
async def project(session_factory: Factory, delay: MagicMock) -> AsyncIterator[_Project]:
    pubmed = _PubMed()
    app.dependency_overrides[pubmed_opener] = lambda: pubmed.open
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid, "reviewer")
        yield _Project(session_factory, pid, user, pubmed, delay)


@pytest.fixture(autouse=True)
def _no_overrides_left() -> Iterator[None]:
    yield
    app.dependency_overrides.clear()


# =================== run ===================


async def test_a_run_stores_the_search_and_queues_its_ids(project: _Project) -> None:
    committed: list[int] = []
    connection = project.factory.kw["bind"].sync_engine

    def commit(_conn: Any) -> None:
        committed.append(project.delay.call_count)

    event.listen(connection, "commit", commit)
    try:
        response = await project.run()
    finally:
        event.remove(connection, "commit", commit)

    assert response.status_code == 202, response.text
    (search,), (run,) = await project.searches(), await project.runs()
    assert response.json()["data"] == {
        "search_id": str(search.id),
        "sync_run_id": str(run.id),
        "count": 3,
        "import_status": "pending",
    }
    assert (search.source, search.kind, search.query_origin) == ("pubmed", "database", "run_here")
    assert (search.query_text, search.created_by) == (_QUERY, project.user)
    assert (search.reported_count, search.found_ids) == (3, _ids(3))
    assert search.searched_on == datetime.now(UTC).date()
    assert search.source_detail == {
        "reading": "read",
        "skipped": ["dropped"],
        "warnings": [{"code": "SHORT_WILDCARD", "text": "hea*"}],
    }
    assert (run.status, run.search_run_id, run.source) == ("pending", search.id, "pubmed")
    assert run.requested_by_user_id == project.user
    assert project.pubmed.calls == [(_QUERY, 9_999)]
    project.delay.assert_called_once()
    queued = project.delay.call_args.kwargs
    assert (queued["project_id"], queued["sync_run_id"]) == (str(project.pid), str(run.id))
    assert queued["pmids"] == _ids(3)
    # Every commit came before the enqueue.
    assert committed
    assert set(committed) == {0}


@pytest.mark.parametrize("days", [-1, 0, 1])
async def test_a_run_is_dated_on_the_day_of_the_person(project: _Project, days: int) -> None:
    day = datetime.now(UTC).date() + timedelta(days=days)

    response = await project.request(
        "POST", "pubmed", {"query_text": _QUERY, "searched_on": day.isoformat()}
    )

    assert response.status_code == 202, response.text
    assert [search.searched_on for search in await project.searches()] == [day]


@pytest.mark.parametrize("days", [-2, 2])
async def test_a_day_that_is_today_nowhere_is_refused(project: _Project, days: int) -> None:
    day = datetime.now(UTC).date() + timedelta(days=days)

    response = await project.request(
        "POST", "pubmed", {"query_text": _QUERY, "searched_on": day.isoformat()}
    )

    assert _error(response)[:2] == (422, "VALIDATION_ERROR")
    assert project.pubmed.calls == []
    assert await project.rows() == (0, 0)


async def test_ten_thousand_is_refused_and_writes_nothing(project: _Project) -> None:
    project.pubmed.ids, project.pubmed.count = _ids(9_999), 12_345

    response = await project.run()

    assert _error(response) == (
        422,
        "SEARCH_TOO_LARGE",
        "PubMed found 12,345 records and prumo can bring in 9,999 per search."
        " Split it by publication date and run each part.",
    )
    assert response.json()["error"]["details"] == {"count": 12_345, "limit": 9_999}
    project.pubmed.count = 10_000
    assert (await project.run()).status_code == 422
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()

    project.pubmed.count = 9_999
    assert (await project.run()).status_code == 202
    assert len(project.delay.call_args.kwargs["pmids"]) == 9_999


@pytest.mark.parametrize("ids", [_ids(200), _ids(299) + _ids(1)], ids=["short", "repeated"])
async def test_a_short_id_list_is_refused_and_writes_nothing(
    project: _Project, ids: list[str]
) -> None:
    project.pubmed.ids, project.pubmed.count = ids, 300

    response = await project.run()

    assert _error(response)[:2] == (502, "EXTERNAL_SERVICE_ERROR")
    assert response.json()["error"]["message"].endswith("Nothing was saved.")
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


async def test_zero_results_are_logged_without_an_import(project: _Project) -> None:
    project.pubmed.ids = []

    response = await project.run()

    (search,) = await project.searches()
    assert response.status_code == 202
    assert response.json()["data"] == {
        "search_id": str(search.id),
        "sync_run_id": None,
        "count": 0,
        "import_status": None,
    }
    assert (search.reported_count, search.found_ids) == (0, [])
    assert await project.runs() == []
    project.delay.assert_not_called()


async def test_nothing_is_written_when_pubmed_is_down(project: _Project) -> None:
    project.pubmed.ids = None

    assert _error(await project.run()) == (
        502,
        "EXTERNAL_SERVICE_ERROR",
        "PubMed: did not answer. Nothing was saved.",
    )
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


@pytest.mark.parametrize("route", ["run", "retry"])
async def test_nothing_is_written_when_the_queue_is_down(
    project: _Project, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    await _refused_with_503(project, monkeypatch, route, "SERVICE_UNAVAILABLE")


@pytest.mark.parametrize("route", ["run", "retry"])
async def test_nothing_is_written_without_ncbi_email(
    project: _Project, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    await _refused_with_503(project, monkeypatch, route, "NCBI_EMAIL_NOT_CONFIGURED")


async def _refused_with_503(
    project: _Project, monkeypatch: pytest.MonkeyPatch, route: str, code: str
) -> None:
    search_id = await project.failed_search()
    before, calls = await project.rows(), len(project.pubmed.calls)
    if code == "SERVICE_UNAVAILABLE":
        monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)
    else:
        monkeypatch.setattr(settings, "NCBI_EMAIL", " ")

    response = await (project.run() if route == "run" else project.retry(search_id))

    assert _error(response)[:2] == (503, code)
    assert await project.rows() == before
    assert len(project.pubmed.calls) == calls
    project.delay.assert_not_called()


async def test_no_connection_waits_on_pubmed(project: _Project) -> None:
    pool = project.factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []
    async with project.factory() as db:
        project.pubmed.during = lambda: seen.append((db.in_transaction(), pool.checkedout()))
        await run_pubmed_search(
            db,
            project_id=project.pid,
            user_id=project.user,
            query="asthma",
            open_client=project.pubmed.open,
        )

    assert seen == [(False, 0)]


@pytest.mark.parametrize("route", ["run", "retry"])
async def test_no_connection_waits_on_the_queue_and_the_quota(
    project: _Project, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    search_id = UUID(await project.failed_search())
    pool = project.factory.kw["bind"].pool
    seen: list[tuple[str, bool, int]] = []

    async with project.factory() as db:

        def ping() -> bool:
            seen.append(("queue", db.in_transaction(), pool.checkedout()))
            return True

        def counted(*args: Any) -> None:
            seen.append(("quota", db.in_transaction(), pool.checkedout()))
            spend(*args)

        monkeypatch.setattr(queue_health, "is_queue_available", ping)
        monkeypatch.setattr(pubmed_run, "spend", counted)
        ids = {"project_id": project.pid, "user_id": project.user}
        if route == "run":
            await run_pubmed_search(db, **ids, query="asthma", open_client=project.pubmed.open)
        else:
            await retry_pubmed_search(db, **ids, search_run_id=search_id)

    assert seen == [("queue", False, 0), ("quota", False, 0)]


_REMOVED = "DELETE FROM public.project_members WHERE project_id = '{pid}' AND user_id = '{user}'"
_DOWNGRADED = (
    "UPDATE public.project_members SET role = 'viewer'"
    " WHERE project_id = '{pid}' AND user_id = '{user}'"
)
_DELETED = "DELETE FROM public.projects WHERE id = '{pid}'"


@pytest.mark.parametrize(
    ("meanwhile", "status", "message"),
    [
        (_REMOVED, 404, "Project not found"),
        (_DOWNGRADED, 403, "Reviewer role required"),
        (_DELETED, 404, "Project not found"),
    ],
    ids=["removed", "downgraded", "project-deleted"],
)
async def test_who_lost_the_role_while_pubmed_answered_saves_nothing(
    project: _Project, meanwhile: str, status: int, message: str
) -> None:
    change = text(meanwhile.format(pid=project.pid, user=project.user))
    project.pubmed.during = lambda: run_sql(project.factory, change)

    response = await project.run()

    assert (response.status_code, response.json()["error"]["message"]) == (status, message)
    assert len(project.pubmed.calls) == 1
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


async def test_who_lost_the_role_while_a_retry_waited_saves_nothing(
    project: _Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    search_id = await project.failed_search()
    before, past_the_first_check = await project.rows(), asyncio.Event()

    def counted(*args: Any) -> None:
        spend(*args)
        past_the_first_check.set()

    monkeypatch.setattr(pubmed_run, "spend", counted)
    async with project.factory() as holder:
        await take_advisory_xact_lock(holder, project.pid, PUBMED_IMPORT_LOCK)
        retrying = asyncio.create_task(project.retry(search_id))
        await asyncio.wait_for(past_the_first_check.wait(), 10)
        await run_sql(project.factory, text(_DOWNGRADED.format(pid=project.pid, user=project.user)))
        await holder.rollback()

    assert _error(await retrying)[0::2] == (403, "Reviewer role required")
    assert await project.rows() == before
    project.delay.assert_not_called()


async def test_running_again_is_a_new_search_and_adds_only_new_records(
    project: _Project,
) -> None:
    await project.run()
    assert await project.work() == "completed"
    project.pubmed.ids = _ids(5)

    await project.run()
    assert await project.work() == "completed"

    assert [s.reported_count for s in await project.searches()] == [3, 5]
    assert await project.pmids() == set(_ids(5))
    assert await project.identified() == {"pubmed": 5}


# =================== retry ===================


def test_outstanding_ids_keep_their_order() -> None:
    assert outstanding_ids(["3", "1", "2"], {"1"}) == ["3", "2"]


async def test_ncbi_fails_in_the_middle_then_retry_brings_all(project: _Project) -> None:
    ids = _ids(1_000)
    project.pubmed.ids = ids
    search_id = (await project.run()).json()["data"]["search_id"]

    assert await project.work(_efetch(fails=ids[400:])) == "failed"
    (first,) = await project.runs()
    assert first.failure_summary == {"error_code": "NCBI_UNAVAILABLE"}

    retried = await project.retry(search_id)

    assert retried.status_code == 202, retried.text
    (_, second), (search,) = await project.runs(), await project.searches()
    assert retried.json()["data"] == {
        "search_id": search_id,
        "sync_run_id": str(second.id),
        "count": 600,
        "import_status": "pending",
    }
    assert second.search_run_id == search.id
    assert project.delay.call_args.kwargs["pmids"] == ids[400:]
    assert len(project.pubmed.calls) == 1
    assert await project.work() == "completed"
    assert await project.pmids() == set(ids)
    assert search.reported_count == 1_000
    assert await project.identified() == {"pubmed": 1_000}
    async with project.factory() as session:
        assert (await prisma_counts(session, project.pid)).records_not_found == 0


async def test_a_retry_does_not_bring_back_a_deleted_article(project: _Project) -> None:
    ids = _ids(3)
    search_id = (await project.run()).json()["data"]["search_id"]
    assert await project.work(_efetch(fails=ids[1:]), batch_size=1) == "completed"
    async with project.factory() as session:
        article = await session.scalar(
            select(Article.id).where(Article.project_id == project.pid, Article.pmid == ids[0])
        )
        assert article is not None
        await delete_project_articles(session, project_id=project.pid, article_ids=[article])
        await session.commit()

    assert (await project.retry(search_id)).status_code == 202
    assert project.delay.call_args.kwargs["pmids"] == ids[1:]
    assert await project.work() == "completed"

    assert await project.pmids() == set(ids[1:])


async def test_an_id_pubmed_never_returned_is_not_asked_again(project: _Project) -> None:
    ids = _ids(3)
    search_id = (await project.run()).json()["data"]["search_id"]
    handler = _efetch(absent=[ids[1]], fails=[ids[2]])
    assert await project.work(handler, batch_size=1) == "completed"

    assert (await project.retry(search_id)).status_code == 202
    assert project.delay.call_args.kwargs["pmids"] == [ids[2]]
    assert await project.work() == "completed"

    before = await project.rows()
    assert _error(await project.retry(search_id)) == (
        409,
        "CONFLICT",
        "Every record of this search has been asked for",
    )
    assert await project.rows() == before


async def test_two_retries_at_once_make_one_import(project: _Project) -> None:
    search_id = UUID(await project.failed_search())

    async def retry(user: UUID) -> QueuedImport:
        async with project.factory() as db:
            return await retry_pubmed_search(
                db, project_id=project.pid, user_id=user, search_run_id=search_id
            )

    answers = await asyncio.gather(
        retry(project.user), retry(await project.member()), return_exceptions=True
    )

    (refused,) = [a for a in answers if isinstance(a, BaseException)]
    assert isinstance(refused, ConflictError)
    assert refused.message == "This search is still importing"
    assert [run.status for run in await project.runs()] == ["failed", "pending"]


async def test_a_stalled_import_is_failed_and_retried(project: _Project) -> None:
    search_id = (await project.run()).json()["data"]["search_id"]
    assert _error(await project.retry(search_id)) == (
        409,
        "CONFLICT",
        "This search is still importing",
    )
    await run_sql(
        project.factory,
        text(
            "UPDATE public.article_sync_runs SET created_at = now() - interval '61 minutes'"
            f" WHERE project_id = '{project.pid}'"
        ),
    )

    assert (await project.retry(search_id)).status_code == 202

    stalled, again = await project.runs()
    assert (stalled.status, stalled.failure_summary) == ("failed", {"error_code": "IMPORT_STALE"})
    assert again.status == "pending"


async def test_a_stalled_import_with_every_answer_ends(project: _Project) -> None:
    """Its worker died after the last record: nothing is left to ask, and it is not running."""
    search_id = (await project.run()).json()["data"]["search_id"]
    assert await project.work() == "completed"
    await run_sql(
        project.factory,
        text(
            "UPDATE public.article_sync_runs SET status = 'running', completed_at = NULL,"
            f" created_at = now() - interval '61 minutes' WHERE project_id = '{project.pid}'"
        ),
    )

    for _ in range(2):
        assert _error(await project.retry(search_id)) == (
            409,
            "CONFLICT",
            "Every record of this search has been asked for",
        )
        (run,) = await project.runs()
        assert (run.status, run.failure_summary) == ("failed", {"error_code": "IMPORT_STALE"})
        assert run.completed_at is not None


async def test_the_latest_import_is_the_last_started(project: _Project) -> None:
    """``created_at`` is when the transaction began, before its wait for the lock."""
    search_id = await project.failed_search()
    (failed,) = await project.runs()
    assert (await project.retry(search_id)).status_code == 202
    await run_sql(
        project.factory,
        text(
            "UPDATE public.article_sync_runs SET created_at = now() + interval '1 minute'"
            f" WHERE id = '{failed.id}'"
        ),
    )

    assert (await project.retry(search_id)).status_code == 409


async def test_the_retry_locks_the_run_before_the_search(project: _Project) -> None:
    search_id = await project.failed_search()
    locked: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        if "FOR UPDATE" in statement:
            locked.append(statement.split("FROM public.", 1)[1].split()[0])

    engine = project.factory.kw["bind"].sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        assert (await project.retry(search_id)).status_code == 202
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert locked == ["article_sync_runs", "search_runs"]


@pytest.mark.parametrize("route", ["run", "retry"])
async def test_a_failed_enqueue_is_a_success_that_says_so(project: _Project, route: str) -> None:
    search_id = await project.failed_search() if route == "retry" else None
    project.delay.side_effect = ConnectionError("broker down")

    response = await (project.retry(search_id) if search_id else project.run())

    data = response.json()["data"]
    assert (response.status_code, data["import_status"]) == (202, "failed")
    (search,), runs = await project.searches(), await project.runs()
    assert data["search_id"] == str(search.id)
    assert (data["sync_run_id"], runs[-1].status) == (str(runs[-1].id), "failed")
    assert len(runs) == (2 if route == "retry" else 1)

    project.delay.side_effect = None
    again = await project.retry(search.id)
    assert (again.status_code, again.json()["data"]["import_status"]) == (202, "pending")
    assert await project.work() == "completed"
    assert await project.pmids() == set(_ids(3))


@pytest.mark.parametrize("route", ["run", "retry"])
async def test_a_run_that_cannot_be_failed_is_still_a_saved_search(
    project: _Project, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    """The queue is down, then the database: the search was committed before both."""
    search_id = await project.failed_search() if route == "retry" else None
    project.delay.side_effect = ConnectionError("broker down")
    monkeypatch.setattr(
        PubmedImportService, "mark_failed", AsyncMock(side_effect=OSError("database gone"))
    )

    with capture_logs() as logs:
        response = await (project.retry(search_id) if search_id else project.run())

    data = response.json()["data"]
    assert (response.status_code, data["import_status"]) == (202, "failed")
    assert data["search_id"] == str((await project.searches())[0].id)
    [told] = [log for log in logs if log["event"] == "pubmed_import_not_marked_failed"]
    assert (told["log_level"], told["sync_run_id"], told["error_type"]) == (
        "error",
        data["sync_run_id"],
        "OSError",
    )
    assert "database gone" not in repr(logs)


async def test_a_retry_is_for_a_live_search_run_here(project: _Project) -> None:
    withdrawn = await project.failed_search()
    async with project.factory() as session:
        await withdraw_search(session, UUID(withdrawn))
        logged = await add_search(session, project.pid, "pubmed")
        await session.commit()
    before = await project.rows()

    answers = [_error(await project.retry(search_id)) for search_id in (withdrawn, logged)]

    assert answers == [
        (422, "VALIDATION_ERROR", "This search was withdrawn"),
        (422, "VALIDATION_ERROR", "This search was not run in prumo"),
    ]
    assert await project.rows() == before
    project.delay.assert_not_called()


# =================== who, how often, and what is told ===================


async def test_runs_and_retries_share_one_quota(project: _Project) -> None:
    search_id = await project.failed_search()  # one
    other = uuid4().hex
    statuses = [
        (await project.retry(search_id, token=other)).status_code,
        (await project.retry(search_id)).status_code,
        (await project.run(token=other)).status_code,
        (await project.run()).status_code,
    ]
    assert statuses == [202, 409, 202, 202]
    before, calls, queued = (
        await project.rows(),
        len(project.pubmed.calls),
        project.delay.call_count,
    )

    for refused in (await project.run(), await project.retry(search_id, token=other)):
        assert _error(refused) == (
            429,
            "RATE_LIMIT_EXCEEDED",
            "Too many PubMed searches. Try again in a minute.",
        )
        assert refused.json()["error"]["details"]["retry_after"] >= 1

    assert await project.rows() == before
    assert (len(project.pubmed.calls), project.delay.call_count) == (calls, queued)
    checked = await project.request("POST", "pubmed/check", {"query_text": "asthma"})
    assert checked.status_code == 200
    assert _left(CHECKS, "check", project.user) == CHECKS.amount - 1
    assert (await project.run(user=await project.member())).status_code == 202


@pytest.mark.parametrize(
    ("role", "status", "message"),
    [(None, 404, "Project not found"), ("viewer", 403, "Reviewer role required")],
)
async def test_a_refused_person_costs_nothing(
    project: _Project,
    monkeypatch: pytest.MonkeyPatch,
    role: str | None,
    status: int,
    message: str,
) -> None:
    search_id = await project.failed_search()
    before, calls = await project.rows(), len(project.pubmed.calls)
    person = uuid4() if role is None else await project.member(role)
    # Told before the server says that PubMed is not set up.
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)

    for response in (
        await project.run(user=person),
        await project.retry(search_id, user=person),
        await project.retry(uuid4(), user=person),
    ):
        assert response.status_code == status
        assert response.json()["error"]["message"] == message

    assert len(project.pubmed.calls) == calls
    assert await project.rows() == before
    project.delay.assert_not_called()
    assert _left(RUNS, "run", person) == RUNS.amount


async def test_another_reviewer_may_retry(project: _Project) -> None:
    search_id = await project.failed_search()
    other = await project.member()

    assert (await project.retry(search_id, user=other)).status_code == 202

    assert (await project.runs())[-1].requested_by_user_id == other


async def test_a_search_of_another_project_is_not_found(project: _Project) -> None:
    async with throwaway_project(project.factory) as elsewhere:
        async with project.factory() as session:
            foreign = await add_search(session, elsewhere, "pubmed")
            await session.commit()

        answers = [_error(await project.retry(search_id)) for search_id in (foreign, uuid4())]

    assert answers[0] == answers[1]
    assert answers[0][:2] == (404, "NOT_FOUND")


async def test_a_search_run_here_cannot_be_corrected(project: _Project) -> None:
    search_id = (await project.run()).json()["data"]["search_id"]

    response = await project.request("PATCH", search_id, {"query_text": "another"})

    assert _error(response) == (
        422,
        "VALIDATION_ERROR",
        "This search was run in prumo and cannot be corrected",
    )
    assert (await project.searches())[0].query_text == _QUERY


@pytest.mark.parametrize(
    "forged",
    [{"source_detail": {}}, {"found_ids": ["1"]}, {"query_origin": "pasted"}],
    ids=lambda forged: next(iter(forged)),
)
async def test_the_server_alone_says_what_was_found(
    project: _Project, forged: dict[str, Any]
) -> None:
    response = await project.request("POST", "pubmed", {"query_text": _QUERY, **forged})

    assert _error(response)[:2] == (422, "VALIDATION_ERROR")
    assert project.pubmed.calls == []
    assert await project.rows() == (0, 0)


async def test_the_query_is_in_no_log_and_no_answer(
    project: _Project, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    answers: list[Response] = []
    with capture_logs() as logs:
        search_id = await project.failed_search()
        answers.append(await project.retry(search_id))  # 202
        answers.append(await project.retry(search_id))  # 409
        answers.append(
            await project.request("POST", "pubmed", {"query_text": _QUERY, "extra": 1})
        )  # 422
        project.pubmed.count = 10_000
        answers.append(await project.run())  # 422
        project.pubmed.ids = None
        answers.append(await project.run())  # 502
        answers.append(await project.run())  # 429
        monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)
        answers.append(await project.run())  # 503

    assert [a.status_code for a in answers] == [202, 409, 422, 422, 502, 429, 503]
    assert logs
    assert _MARKER not in repr(logs)
    assert _MARKER not in caplog.text + repr([record.__dict__ for record in caplog.records])
    assert all(_MARKER not in a.text for a in answers)
