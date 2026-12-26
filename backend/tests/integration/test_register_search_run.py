"""Check a saved strategy on ClinicalTrials.gov, run it, retry its import.

Each request has a session of its own, and the queued import is played by calling its
service with what ``delay`` was given. No test reaches ClinicalTrials.gov: the real
client runs over ``httpx.MockTransport``.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import httpx
import logfire
import pytest
from httpx import Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.api.deps.clinicaltrials import clinicaltrials_opener
from app.api.deps.pubmed import pubmed_opener
from app.api.v1.endpoints import pubmed_import
from app.core.config import settings
from app.core.deps import get_db
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.register_search import RegisterPick, RegisterRunQuery
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_delete_service import delete_project_articles
from app.services.queued_import_service import IMPORT_LOCK
from app.services.register_import_service import RegisterImportService
from app.services.search import queued_run
from app.services.search.quotas import REGISTER_CHECKS, RUNS, spend
from app.services.search.register_run import check_register, run_register_search
from app.worker import queue_health
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.register_search import RegisterStub, ncts
from tests.integration.helpers.ris_import import Factory, count_rows, run_sql
from tests.integration.helpers.search_events import withdraw_search
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import PubMedStub, found, saved_strategy
from tests.integration.helpers.shared_fixtures import throwaway_project
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_MARKER = "zz-marker-term"
_MONDAY, _TUESDAY, _WEDNESDAY, _THURSDAY = (f"2026-12-{day}T10:00:05" for day in range(21, 25))


def _concept(concept_id: str, name: str, *terms: tuple[str, str]) -> dict[str, Any]:
    return {
        "id": concept_id,
        "name": name,
        "terms": [
            {"kind": kind, "heading": value, "descriptor": "D000001"}
            if kind == "mesh"
            else {"kind": kind, "text": value}
            for kind, value in terms
        ],
    }


_RAW = blocks(
    concepts=[
        _concept(
            "c1",
            "Heart failure",
            ("word", "heart failure"),
            ("word", "readmi*"),
            ("nearby", "cardiac decompensation"),
        ),
        _concept("c2", "Diabetes", ("mesh", "Diabetes Mellitus, Type 2")),
    ]
)
_EXPRESSION = '("heart failure" OR "cardiac decompensation") AND ("Diabetes Mellitus, Type 2")'


@dataclass
class _Project:
    factory: Factory
    pid: UUID
    user: UUID
    version: int
    register: RegisterStub
    pubmed: PubMedStub
    delay: MagicMock
    pubmed_delay: MagicMock
    token: str = field(default_factory=lambda: uuid4().hex)

    async def member(self, role: str = "reviewer") -> UUID:
        return await committed_member(self.factory, self.pid, role)

    async def request(
        self, path: str, body: dict[str, Any] | None = None, *, user: UUID | None = None
    ) -> Response:
        """One POST on a session of its own, as in the server."""

        async def own_session() -> AsyncGenerator[AsyncSession, None]:
            async with self.factory() as session:
                yield session

        async with self.factory() as unused, client_as(str(user or self.user), unused) as client:
            app.dependency_overrides[get_db] = own_session
            return await client.post(
                f"/api/v1/projects/{self.pid}/searches/{path}",
                json=body,
                headers={"Authorization": f"Bearer {self.token}"},
            )

    def pick(self, *concept_ids: str, **fields: Any) -> dict[str, Any]:
        return {
            "strategy_version": self.version,
            "concept_ids": list(concept_ids or ("c1", "c2")),
        } | fields

    async def check(self, *concept_ids: str, **kwargs: Any) -> Response:
        return await self.request("clinicaltrials/check", self.pick(*concept_ids), **kwargs)

    async def run(self, *concept_ids: str, **kwargs: Any) -> Response:
        return await self.request("clinicaltrials", self.pick(*concept_ids), **kwargs)

    async def retry(self, search_id: Any, **kwargs: Any) -> Response:
        return await self.request(f"{search_id}/import", **kwargs)

    async def work(self, *, batch_size: int = 100) -> str | None:
        """What the worker does with the last queued register import."""
        queued = self.delay.call_args.kwargs
        async with self.factory() as session:
            return await RegisterImportService(session).run_import(
                project_id=self.pid,
                sync_run_id=UUID(queued["sync_run_id"]),
                ids=queued["nct_ids"],
                client=self.register.client(),
                batch_size=batch_size,
            )

    async def failed_search(self) -> str:
        """A register search whose import could not be queued; its id."""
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

    async def titles(self) -> list[str]:
        async with self.factory() as session:
            query = select(Article.title).where(Article.project_id == self.pid)
            return sorted(await session.scalars(query))

    async def delete_article(self, nct: str) -> None:
        async with self.factory() as session:
            article = await session.scalar(
                select(Article.id).where(
                    Article.project_id == self.pid, Article.title == f"Trial {nct}"
                )
            )
            assert article is not None
            await delete_project_articles(session, project_id=self.pid, article_ids=[article])
            await session.commit()

    async def rows(self) -> tuple[int, int]:
        return (
            await count_rows(self.factory, SearchRun, self.pid),
            await count_rows(self.factory, ArticleSyncRun, self.pid),
        )

    async def nothing_happened(self) -> None:
        assert self.register.requests == []
        assert units_left(RUNS, "run", self.user) == RUNS.amount
        assert units_left(REGISTER_CHECKS, "register_check", self.user) == REGISTER_CHECKS.amount
        assert await self.rows() == (0, 0)
        self.delay.assert_not_called()


@pytest.fixture
async def project(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[_Project]:
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    delay, pubmed_delay = MagicMock(), MagicMock()
    monkeypatch.setattr(pubmed_import.import_register_task, "delay", delay)
    monkeypatch.setattr(pubmed_import.import_pubmed_task, "delay", pubmed_delay)
    register = RegisterStub()
    pubmed = PubMedStub(lambda _query: found("41000001"))
    app.dependency_overrides[clinicaltrials_opener] = lambda: register.open
    app.dependency_overrides[pubmed_opener] = lambda: pubmed.open
    async with throwaway_project(session_factory) as pid:
        user = await committed_member(session_factory, pid, "reviewer")
        version = await saved_strategy(session_factory, pid, user, _RAW)
        yield _Project(session_factory, pid, user, version, register, pubmed, delay, pubmed_delay)


@pytest.fixture(autouse=True)
def _no_overrides_left() -> Iterator[None]:
    yield
    app.dependency_overrides.clear()


def _error(response: Response) -> tuple[int, str, str]:
    error = response.json()["error"]
    return response.status_code, error["code"], error["message"]


# =================== run and check ===================


async def test_a_run_stores_the_search_and_queues_its_ids(project: _Project) -> None:
    response = await project.run()

    assert response.status_code == 202, response.text
    (search,), (run,) = await project.searches(), await project.runs()
    assert response.json()["data"] == {
        "search_id": str(search.id),
        "sync_run_id": str(run.id),
        "count": 3,
        "import_status": "pending",
    }
    assert (search.source, search.kind, search.query_origin) == (
        "clinicaltrials",
        "register",
        "run_here",
    )
    assert (search.query_text, search.created_by) == (_EXPRESSION, project.user)
    assert (search.reported_count, search.found_ids) == (3, ncts(3))
    assert search.searched_on == datetime.now(UTC).date()
    assert search.source_detail == {
        "api_version": "2.0.5",
        "data_timestamp": "2026-12-22T10:00:05",
        "synonyms_added": True,
        "concepts": [{"id": "c1", "name": "Heart failure"}, {"id": "c2", "name": "Diabetes"}],
        "left_out": ["readmi*"],
        "as_phrase": ["cardiac decompensation"],
    }
    assert search.strategy_snapshot == {
        "row_version": project.version,
        "document": document(_RAW).model_dump(mode="json"),
    }
    assert (run.status, run.search_run_id, run.source) == ("pending", search.id, "clinicaltrials")
    assert [r.url.params["query.term"] for r in project.register.pages] == [_EXPRESSION]
    project.delay.assert_called_once()
    queued = project.delay.call_args.kwargs
    assert (queued["project_id"], queued["sync_run_id"]) == (str(project.pid), str(run.id))
    assert queued["nct_ids"] == ncts(3)
    project.pubmed_delay.assert_not_called()


async def test_the_check_tells_what_is_sent_and_what_is_not(project: _Project) -> None:
    project.register.total = 221

    response = await project.check("c2", "c1")

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "expression": _EXPRESSION,
        "count": 221,
        "words": [
            {"concept_id": "c1", "text": "heart failure"},
            {"concept_id": "c1", "text": "cardiac decompensation"},
            {"concept_id": "c2", "text": "Diabetes Mellitus, Type 2"},
        ],
        "left_out": [{"concept_id": "c1", "text": "readmi*"}],
        "as_phrase": [{"concept_id": "c1", "text": "cardiac decompensation"}],
    }
    assert len(project.register.requests) == 1
    assert units_left(RUNS, "run", project.user) == RUNS.amount
    assert await project.rows() == (0, 0)


async def test_ten_thousand_is_refused_and_writes_nothing(project: _Project) -> None:
    project.register.total = 10_000

    response = await project.run()

    status, code, message = _error(response)
    assert (status, code) == (422, "SEARCH_TOO_LARGE")
    assert message.startswith("ClinicalTrials.gov found 10,000 records")
    assert response.json()["error"]["details"] == {"count": 10_000, "limit": 9_999}
    assert len(project.register.pages) == 1
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


async def test_data_that_changed_once_is_searched_again(project: _Project) -> None:
    project.register.timestamps = [_MONDAY, _TUESDAY, _TUESDAY]

    assert (await project.run()).status_code == 202

    (search,) = await project.searches()
    assert search.source_detail["data_timestamp"] == _TUESDAY
    assert len(project.register.pages) == 2


async def test_ids_that_stop_adding_up_with_new_data_are_searched_again(
    project: _Project,
) -> None:
    project.register.total = 4
    project.register.timestamps = [_MONDAY, _TUESDAY, _TUESDAY]

    async def answer(request: httpx.Request) -> Response:
        response = await RegisterStub.answer(project.register, request)
        if "query.term" in request.url.params:
            project.register.total = None  # the second search counts what it lists
        return response

    project.register.answer = answer  # type: ignore[method-assign]

    assert (await project.run()).status_code == 202
    (search,) = await project.searches()
    assert (search.reported_count, search.found_ids) == (3, ncts(3))


async def test_data_that_changed_twice_saves_nothing(project: _Project) -> None:
    project.register.timestamps = [_MONDAY, _TUESDAY, _WEDNESDAY, _THURSDAY]

    response = await project.run()

    assert _error(response)[:2] == (502, "EXTERNAL_SERVICE_ERROR")
    error = response.json()["error"]
    assert error["message"].endswith("Nothing was saved.")
    assert error["details"]["reason"] == "data_changed"
    assert len(project.register.pages) == 2
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


async def test_a_data_version_that_cannot_be_kept_saves_nothing(project: _Project) -> None:
    project.register.timestamps = ["not a date\x00"]

    response = await project.run()

    assert _error(response)[:2] == (502, "EXTERNAL_SERVICE_ERROR")
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


@pytest.mark.parametrize("route", ["run", "check"])
async def test_nothing_is_written_when_the_register_is_down(project: _Project, route: str) -> None:
    project.register.broken = lambda _request: Response(503)

    response = await (project.run() if route == "run" else project.check())

    assert _error(response)[:2] == (502, "EXTERNAL_SERVICE_ERROR")
    error = response.json()["error"]
    assert error["message"].startswith("ClinicalTrials.gov: did not answer.")
    assert "reason" not in error["details"]
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


async def test_nothing_is_written_when_the_queue_is_down(
    project: _Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    search_id = await project.failed_search()
    before, asked = await project.rows(), len(project.register.requests)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)

    for response in (await project.run(), await project.retry(search_id)):
        assert _error(response)[:2] == (503, "SERVICE_UNAVAILABLE")

    assert await project.rows() == before
    assert len(project.register.requests) == asked
    assert units_left(RUNS, "run", project.user) == RUNS.amount - 1  # the first run only
    project.delay.assert_not_called()


async def test_it_runs_without_an_ncbi_email(
    project: _Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    search_id = await project.failed_search()

    assert (await project.check()).status_code == 200
    assert (await project.retry(search_id)).status_code == 202


async def test_zero_studies_are_logged_without_an_import(project: _Project) -> None:
    project.register.ids = []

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


@pytest.mark.parametrize("route", ["check", "run"])
async def test_a_text_strategy_is_refused_before_any_call(project: _Project, route: str) -> None:
    async with throwaway_project(project.factory) as pid:
        user = await committed_member(project.factory, pid)
        version = await saved_strategy(project.factory, pid, user, text_mode("asthma"))
        elsewhere = _Project(
            project.factory,
            pid,
            user,
            version,
            project.register,
            project.pubmed,
            project.delay,
            project.pubmed_delay,
        )

        response = await (elsewhere.run() if route == "run" else elsewhere.check())

        assert _error(response)[:2] == (422, "REGISTER_EXPRESSION_REFUSED")
        assert response.json()["error"]["details"]["reason"] == "text_strategy"
        await elsewhere.nothing_happened()


@pytest.mark.parametrize("route", ["check", "run"])
async def test_no_strategy_or_another_version_is_409_before_any_call(
    project: _Project, route: str
) -> None:
    path = "clinicaltrials/check" if route == "check" else "clinicaltrials"

    stale = await project.request(path, project.pick() | {"strategy_version": project.version + 1})
    async with throwaway_project(project.factory) as pid:
        user = await committed_member(project.factory, pid)
        elsewhere = _Project(
            project.factory,
            pid,
            user,
            1,
            project.register,
            project.pubmed,
            project.delay,
            project.pubmed_delay,
        )
        missing = await elsewhere.request(path, elsewhere.pick())
        await elsewhere.nothing_happened()

    for response in (stale, missing):
        assert _error(response)[:2] == (409, "STRATEGY_CHANGED")
    await project.nothing_happened()


@pytest.mark.parametrize("route", ["check", "run"])
async def test_a_refused_expression_spends_nothing(project: _Project, route: str) -> None:
    response = await (project.run("c9") if route == "run" else project.check("c9"))

    assert _error(response)[:2] == (422, "REGISTER_EXPRESSION_REFUSED")
    assert response.json()["error"]["details"] == {
        "reason": "unknown_concept",
        "concept_id": "c9",
        "term_index": None,
    }
    await project.nothing_happened()


@pytest.mark.parametrize(
    ("role", "status", "message"),
    [(None, 404, "Project not found"), ("viewer", 403, "Reviewer role required")],
)
async def test_a_viewer_and_a_stranger_cost_nothing(
    project: _Project, role: str | None, status: int, message: str
) -> None:
    person = uuid4() if role is None else await project.member(role)

    for response in (await project.check(user=person), await project.run(user=person)):
        assert (response.status_code, response.json()["error"]["message"]) == (status, message)

    assert project.register.requests == []
    assert await project.rows() == (0, 0)
    assert units_left(RUNS, "run", person) == RUNS.amount
    assert units_left(REGISTER_CHECKS, "register_check", person) == REGISTER_CHECKS.amount


async def test_who_lost_the_role_while_the_register_answered_saves_nothing(
    project: _Project,
) -> None:
    downgrade = text(
        "UPDATE public.project_members SET role = 'viewer'"
        f" WHERE project_id = '{project.pid}' AND user_id = '{project.user}'"
    )
    project.register.during = lambda: run_sql(project.factory, downgrade)

    response = await project.run()

    assert (response.status_code, response.json()["error"]["message"]) == (
        403,
        "Reviewer role required",
    )
    assert project.register.requests
    assert await project.rows() == (0, 0)
    project.delay.assert_not_called()


@pytest.mark.parametrize("route", ["check", "run"])
async def test_no_connection_waits_on_the_register(project: _Project, route: str) -> None:
    pool = project.factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []
    async with project.factory() as db:
        project.register.during = lambda: seen.append((db.in_transaction(), pool.checkedout()))
        ids = {"project_id": project.pid, "user_id": project.user}
        opener = {"open_client": project.register.open}
        if route == "check":
            await check_register(db, **ids, pick=RegisterPick(**project.pick()), **opener)
        else:
            await run_register_search(db, **ids, query=RegisterRunQuery(**project.pick()), **opener)

    assert seen == [(False, 0)]


# =================== retry ===================


async def test_a_retry_asks_only_for_the_unanswered_ids(project: _Project) -> None:
    five = ncts(5)
    project.register.ids = five
    project.register.absent, project.register.fails = {five[2]}, {five[3]}
    search_id = (await project.run()).json()["data"]["search_id"]
    assert await project.work(batch_size=3) == "completed"
    await project.delete_article(five[0])
    project.register.absent, project.register.fails = set(), set()

    retried = await project.retry(search_id)

    assert retried.status_code == 202, retried.text
    assert retried.json()["data"]["count"] == 2
    queued = project.delay.call_args.kwargs
    assert queued["nct_ids"] == five[3:]
    assert queued["sync_run_id"] == str((await project.runs())[-1].id)
    project.pubmed_delay.assert_not_called()
    assert await project.work() == "completed"
    assert await project.titles() == [f"Trial {n}" for n in (five[1], five[3], five[4])]


async def test_a_retry_of_a_fully_answered_register_search_is_409(project: _Project) -> None:
    search_id = (await project.run()).json()["data"]["search_id"]
    assert await project.work() == "completed"
    await project.delete_article(ncts(1)[0])
    before = await project.rows()

    assert _error(await project.retry(search_id)) == (
        409,
        "CONFLICT",
        "Every record of this search has been asked for",
    )
    assert await project.rows() == before


async def test_a_retry_queues_the_stored_ids_on_the_register_channel(project: _Project) -> None:
    search_id = await project.failed_search()
    asked = len(project.register.requests)

    response = await project.retry(search_id)

    assert response.status_code == 202, response.text
    assert project.delay.call_args.kwargs["nct_ids"] == ncts(3)
    assert (await project.runs())[-1].source == "clinicaltrials"
    assert len(project.register.requests) == asked
    project.pubmed_delay.assert_not_called()


async def test_a_stalled_register_import_is_failed_and_retried(project: _Project) -> None:
    """A worker of the old code discards the job, and the run stays ``pending``."""
    search_id = (await project.run()).json()["data"]["search_id"]
    assert _error(await project.retry(search_id))[2] == "This search is still importing"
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
    assert (again.status, again.source) == ("pending", "clinicaltrials")


async def test_a_search_withdrawn_while_the_retry_waited_is_not_retried(
    project: _Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    search_id = UUID(await project.failed_search())
    before, past_the_first_read = await project.rows(), asyncio.Event()

    def counted(*args: Any) -> None:
        spend(*args)
        past_the_first_read.set()

    monkeypatch.setattr(queued_run, "spend", counted)
    async with project.factory() as holder:
        await take_advisory_xact_lock(holder, project.pid, IMPORT_LOCK)
        retrying = asyncio.create_task(project.retry(search_id))
        await asyncio.wait_for(past_the_first_read.wait(), 10)
        async with project.factory() as session:
            await withdraw_search(session, search_id)
            await session.commit()
        await holder.rollback()

    assert _error(await retrying)[2] == "This search was withdrawn"
    assert await project.rows() == before
    project.delay.assert_not_called()


async def test_a_pubmed_retry_still_goes_to_pubmed(project: _Project) -> None:
    project.pubmed_delay.side_effect = ConnectionError("broker down")
    search_id = (await project.request("pubmed", {"query_text": "asthma"})).json()["data"][
        "search_id"
    ]
    project.pubmed_delay.side_effect = None
    project.pubmed_delay.reset_mock()

    assert (await project.retry(search_id)).status_code == 202

    assert project.pubmed_delay.call_args.kwargs["pmids"] == ["41000001"]
    project.delay.assert_not_called()


# =================== what the server alone says, how often, and what is told ===================


@pytest.mark.parametrize("route", ["check", "run"])
@pytest.mark.parametrize(
    "forged",
    [
        {"expression": '"a"'},
        {"query_text": "a"},
        {"source_detail": {}},
        {"found_ids": ["NCT00000001"]},
        {"strategy_snapshot": {}},
        {"query_origin": "pasted"},
        {"created_by": str(uuid4())},
    ],
    ids=lambda forged: next(iter(forged)),
)
async def test_the_server_alone_says_what_was_searched(
    project: _Project, route: str, forged: dict[str, Any]
) -> None:
    path = "clinicaltrials/check" if route == "check" else "clinicaltrials"

    response = await project.request(path, project.pick() | forged)

    assert _error(response)[:2] == (422, "VALIDATION_ERROR")
    await project.nothing_happened()


@pytest.mark.parametrize("concept_ids", [[], ["c1", "c1"], [f"c{n}" for n in range(11)], ["C 1"]])
async def test_one_to_ten_concepts_each_once(project: _Project, concept_ids: Sequence[str]) -> None:
    body = project.pick() | {"concept_ids": concept_ids}

    response = await project.request("clinicaltrials/check", body)

    assert _error(response)[:2] == (422, "VALIDATION_ERROR")
    await project.nothing_happened()


async def test_the_eleventh_check_in_a_minute_is_refused(project: _Project) -> None:
    for _ in range(REGISTER_CHECKS.amount):
        assert (await project.check()).status_code == 200
    asked = len(project.register.requests)

    refused = await project.check()

    assert REGISTER_CHECKS.amount == 10
    assert _error(refused) == (
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many ClinicalTrials.gov checks. Try again in a minute.",
    )
    assert refused.json()["error"]["details"]["retry_after"] >= 1
    assert len(project.register.requests) == asked


async def test_pubmed_runs_register_runs_and_retries_share_five(project: _Project) -> None:
    search_id = await project.failed_search()  # register, one
    pubmed_body = {"query_text": "asthma"}
    statuses = [
        (await project.run()).status_code,  # register, two
        (await project.request("pubmed", pubmed_body)).status_code,
        (await project.request("pubmed", pubmed_body)).status_code,
        (await project.retry(search_id)).status_code,
    ]
    assert statuses == [202, 202, 202, 202]
    before, asked = await project.rows(), len(project.register.requests)

    for refused in (
        await project.run(),
        await project.request("pubmed", pubmed_body),
        await project.retry(search_id),
    ):
        assert _error(refused) == (
            429,
            "RATE_LIMIT_EXCEEDED",
            "Too many searches. Try again in a minute.",
        )

    assert await project.rows() == before
    assert len(project.register.requests) == asked
    assert (await project.check()).status_code == 200
    assert (await project.run(user=await project.member())).status_code == 202


def _echo(status: int) -> Callable[[httpx.Request], Response]:
    return lambda request: Response(status, content=str(request.url).encode() + _MARKER.encode())


def _timeout(request: httpx.Request) -> Response:
    raise httpx.ReadTimeout(f"timed out: {request.url}", request=request)


@pytest.mark.usefixtures("logging_set_up")
async def test_the_expression_is_in_no_log(
    project: _Project, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async with project.factory() as session:
        await session.execute(
            text("DELETE FROM public.search_strategies WHERE project_id = :pid"),
            {"pid": str(project.pid)},
        )
        await session.commit()
    marked = blocks(concepts=[_concept("c1", "Marked", ("word", _MARKER))])
    project.version = await saved_strategy(project.factory, project.pid, project.user, marked)
    exporter = span_exporter()
    answers: list[Response] = []

    async def ask(call: Callable[[], Any]) -> None:
        with logfire.span("probe"):
            answers.append(await call())

    with capture_logs() as logs:
        await ask(lambda: project.run("c1"))  # 202
        search_id = (await project.searches())[0].id
        await ask(lambda: project.retry(search_id))  # 409
        await ask(lambda: project.run("c9"))  # 422
        project.register.total = 10_000
        await ask(lambda: project.run("c1"))  # 422
        for broken in (_echo(400), _echo(500), _timeout, _echo(200)):
            project.register.broken = broken
            await ask(lambda: project.check("c1"))  # 502
        await ask(lambda: project.run("c1"))  # 502
        await ask(lambda: project.run("c1"))  # 502
        await ask(lambda: project.run("c1"))  # 429
        monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)
        await ask(lambda: project.run("c1"))  # 503

    assert [a.status_code for a in answers] == [
        202, 409, 422, 422, 502, 502, 502, 502, 502, 502, 429, 503,
    ]  # fmt: skip
    assert _MARKER in str(project.register.pages[0].url)
    assert all(_MARKER not in a.text for a in answers)
    assert_sent_nowhere(_MARKER, exporter, logs, caplog)
    assert logs or caplog.records
