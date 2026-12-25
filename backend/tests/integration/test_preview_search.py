"""``preview_search`` and the route that checks a PubMed query. No test reaches NCBI.

The role is read in a session of its own, so every project here is committed.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import select
from structlog.testing import capture_logs

from app.api.deps.pubmed import pubmed_opener
from app.core.config import settings
from app.core.error_handler import (
    AuthorizationError,
    NotFoundError,
    RateLimitError,
)
from app.main import app
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.services.pubmed_client import (
    PubMedClient,
    PubMedFetchError,
    PubMedSearch,
    RedisIntervalGate,
)
from app.services.pubmed_import_service import NcbiEmailMissingError
from app.services.search.preview import preview_search, web_pubmed_client
from app.services.search.quotas import CHECKS, spend
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory, count_rows
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_events import add_search
from tests.integration.helpers.shared_fixtures import throwaway_project

_URL = "/api/v1/projects/{}/searches/pubmed/check"
_FIXTURES = Path(__file__).parents[1] / "fixtures/pubmed"
_MARKER = "zz-marker-query"


class _Stub:
    """A client that answers ``esearch``; ``during`` runs while PubMed "answers"."""

    def __init__(self, *, fails: bool = False, during: Callable[[], None] | None = None) -> None:
        self.calls: list[tuple[str, int]] = []
        self._fails = fails
        self._during = during

    async def esearch(self, query: str, *, limit: int) -> PubMedSearch:
        self.calls.append((query, limit))
        if self._during:
            self._during()
        if self._fails:
            raise PubMedFetchError("esearch request failed: ReadTimeout")
        ids = tuple(str(41000001 + n) for n in range(20))
        return PubMedSearch(count=3267, ids=ids, reading="read", skipped=("dropped",))

    @asynccontextmanager
    async def open(self) -> AsyncIterator[Any]:
        yield self


async def _member(factory: Factory, project_id: UUID, role: str = "reviewer") -> UUID:
    """A person of their own, so no test spends another's quota."""
    async with factory() as session:
        user_id = await add_member(session, project_id, role)
        await session.commit()
    return user_id


async def _preview(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    stub: _Stub,
    *,
    sources: list[Any] | None = None,
    limit: int = 0,
) -> list[Any]:
    async with factory() as session:
        return await preview_search(
            session,
            "hea*",
            sources or ["pubmed"],
            limit,
            project_id=project_id,
            user_id=user_id,
            open_client=stub.open,
        )


def _left(user_id: UUID) -> int:
    """How many checks the person still has; spends them all."""
    for spent in range(CHECKS.amount + 1):
        try:
            spend(CHECKS, "check", user_id)
        except RateLimitError:
            return spent
    raise AssertionError("no quota")


async def test_each_source_answers_alone(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)

        previews = await _preview(session_factory, pid, user, _Stub(), sources=["pubmed", "embase"])

    pubmed, embase = [preview.model_dump() for preview in previews]
    assert pubmed == {
        "source": "pubmed",
        "status": "ok",
        "count": 3267,
        "record_ids": [],
        "reading": "read",
        "skipped": ["dropped"],
        "warnings": [{"code": "SHORT_WILDCARD", "text": "hea*"}],
    }
    assert embase == {
        "source": "embase",
        "status": "not_available",
        "count": None,
        "record_ids": [],
        "reading": None,
        "skipped": [],
        "warnings": [],
    }


async def test_a_source_that_does_not_answer_costs_nothing(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)
        stub = _Stub()

        (preview,) = await _preview(session_factory, pid, user, stub, sources=["embase"])

    assert preview.status == "not_available"
    assert stub.calls == []
    assert _left(user) == CHECKS.amount


@pytest.mark.parametrize("limit", [0, 5])
async def test_limit_bounds_the_ids_not_the_count(session_factory: Factory, limit: int) -> None:
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)
        stub = _Stub()

        (preview,) = await _preview(session_factory, pid, user, stub, limit=limit)

    assert (preview.count, len(preview.record_ids)) == (3267, limit)
    assert stub.calls == [("hea*", limit)]


@pytest.mark.parametrize("limit", [101, -1])
async def test_a_limit_out_of_range_is_an_error(session_factory: Factory, limit: int) -> None:
    stub = _Stub()

    with pytest.raises(ValueError, match="limit"):
        await _preview(session_factory, uuid4(), uuid4(), stub, limit=limit)

    assert stub.calls == []


async def test_it_leaves_the_callers_session_alone(session_factory: Factory) -> None:
    async def counts(pid: UUID) -> tuple[int, int]:
        return (
            await count_rows(session_factory, SearchRun, pid),
            await count_rows(session_factory, ArticleSyncRun, pid),
        )

    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)
        before = await counts(pid)
        async with session_factory() as caller:
            row = await add_search(caller, pid, "embase")
            transaction = caller.get_transaction()

            await preview_search(
                caller,
                "asthma",
                ["pubmed"],
                5,
                project_id=pid,
                user_id=user,
                open_client=_Stub().open,
            )

            assert caller.get_transaction() is transaction
            assert await counts(pid) == before
            await caller.rollback()
        async with session_factory() as other:
            found = await other.execute(select(SearchRun.id).where(SearchRun.id == row))
            assert found.first() is None
        assert await counts(pid) == before


async def test_no_connection_waits_on_pubmed(session_factory: Factory) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []

    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)
        async with session_factory() as caller:
            stub = _Stub(during=lambda: seen.append((caller.in_transaction(), pool.checkedout())))
            await preview_search(
                caller,
                "asthma",
                ["pubmed"],
                0,
                project_id=pid,
                user_id=user,
                open_client=stub.open,
            )

    assert seen == [(False, 0)]


async def test_a_viewer_is_refused(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        viewer = await _member(session_factory, pid, "viewer")
        stub = _Stub()

        with pytest.raises(AuthorizationError, match="Reviewer role required"):
            await _preview(session_factory, pid, viewer, stub)

    assert stub.calls == []
    assert _left(viewer) == CHECKS.amount


async def test_a_non_member_is_told_there_is_no_project(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        stub = _Stub()
        outsider = uuid4()

        with pytest.raises(NotFoundError, match="Project not found"):
            await _preview(session_factory, pid, outsider, stub)

    assert stub.calls == []
    assert _left(outsider) == CHECKS.amount


async def test_pubmed_down_is_said_for_its_source(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)

        pubmed, embase = await _preview(
            session_factory, pid, user, _Stub(fails=True), sources=["pubmed", "embase"]
        )

    assert (pubmed.status, pubmed.count, pubmed.reading) == ("failed", None, None)
    assert [warning.code for warning in pubmed.warnings] == ["SHORT_WILDCARD"]
    assert embase.status == "not_available"


async def test_a_repeated_source_costs_one_check(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)
        stub = _Stub()

        previews = await _preview(session_factory, pid, user, stub, sources=["pubmed", "pubmed"])

    assert [preview.source for preview in previews] == ["pubmed"]
    assert len(stub.calls) == 1
    assert _left(user) == CHECKS.amount - 1


async def test_without_ncbi_email_it_is_503(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    async with throwaway_project(session_factory) as pid:
        user = await _member(session_factory, pid)

        with pytest.raises(NcbiEmailMissingError):
            async with session_factory() as session:
                await preview_search(session, "asthma", ["pubmed"], 0, project_id=pid, user_id=user)

    assert _left(user) == CHECKS.amount


# =================== the web process ===================


async def test_the_web_client_is_bounded_and_shares_the_gate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed = AsyncMock()
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(Redis, "aclose", closed)

    async with web_pubmed_client() as client:
        assert isinstance(client._gate, RedisIntervalGate)
        assert (client._gate._blocking_timeout_s, client._max_attempts, client._timeout_s) == (
            5,
            2,
            10,
        )
        assert client._deadline_s == 30
        redis_kwargs = client._gate._redis.connection_pool.connection_kwargs
        assert redis_kwargs["socket_timeout"] == 5
        assert redis_kwargs["socket_connect_timeout"] == 5
        closed.assert_not_awaited()

    closed.assert_awaited_once()


# =================== the route ===================


class _Api:
    def __init__(self, client: AsyncClient, project_id: UUID) -> None:
        self.client, self.project_id = client, project_id

    async def check(self, body: dict[str, Any], **kwargs: Any) -> httpx.Response:
        return await self.client.post(_URL.format(self.project_id), json=body, **kwargs)


def _answer_with(fixture: str | None) -> None:
    """Route PubMed to a recorded answer; ``None`` times out."""

    def handler(request: httpx.Request) -> httpx.Response:
        if fixture is None:
            raise httpx.ReadTimeout("timed out", request=request)
        return httpx.Response(200, content=(_FIXTURES / fixture).read_bytes())

    async def no_sleep(_seconds: float) -> None:
        return None

    @asynccontextmanager
    async def opener() -> AsyncIterator[PubMedClient]:
        yield PubMedClient(
            email="dev@prumo.test",
            transport=httpx.MockTransport(handler),
            sleep=no_sleep,
            max_attempts=2,
        )

    app.dependency_overrides[pubmed_opener] = lambda: opener


@asynccontextmanager
async def _api(factory: Factory, role: str | None = "reviewer") -> AsyncIterator[_Api]:
    async with throwaway_project(factory) as pid:
        user = uuid4() if role is None else await _member(factory, pid, role)
        async with factory() as session, client_as(str(user), session) as client:
            client.headers["Authorization"] = f"Bearer {uuid4().hex}"
            yield _Api(client, pid)


@pytest_asyncio.fixture(autouse=True)
async def _no_overrides_left() -> AsyncIterator[None]:
    yield
    app.dependency_overrides.clear()


async def test_the_check_answers(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        _answer_with("esearch_skipped.json")
        response = await api.check({"query_text": _MARKER})

    assert response.status_code == 200
    data = response.json()["data"]
    assert (data["count"], data["limit"], data["warnings"]) == (154074, 9_999, [])
    assert data["reading"] == '"asthma"[MeSH Terms]'
    assert data["skipped"] == [
        '"zqxv flurbonic cardiopathy"[tiab]',
        '"Heart Failurez"[mh]',
    ]


@pytest.mark.parametrize(
    ("role", "status", "message"),
    [(None, 404, "Project not found"), ("viewer", 403, "Reviewer role required")],
)
async def test_the_check_is_for_reviewers(
    session_factory: Factory,
    monkeypatch: pytest.MonkeyPatch,
    role: str | None,
    status: int,
    message: str,
) -> None:
    # Told before the server says that PubMed is not set up.
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    async with _api(session_factory, role) as api:
        response = await api.check({"query_text": "asthma"})

    assert (response.status_code, response.json()["error"]["message"]) == (status, message)


@pytest.mark.parametrize(
    "body",
    [
        {"query_text": "  \n "},
        {"query_text": "a" * 50_001},
        {"query_text": f"{_MARKER}\x00"},
        {"query_text": _MARKER, "extra": 1},
    ],
    ids=["blank", "too-long", "nul", "extra"],
)
async def test_the_check_refuses_a_bad_body(session_factory: Factory, body: dict[str, Any]) -> None:
    async with _api(session_factory) as api:
        _answer_with("esearch_ok.json")
        response = await api.check(body)

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")


async def test_the_check_refuses_a_lone_surrogate(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        _answer_with("esearch_ok.json")
        response = await api.client.post(
            _URL.format(api.project_id),
            content=b'{"query_text": "%s \\ud800"}' % _MARKER.encode(),
            headers={"Content-Type": "application/json"},
        )

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert _MARKER not in response.text


@pytest.mark.parametrize("fixture", [None, "esearch_error.json"], ids=["timeout", "error"])
async def test_the_check_says_pubmed_did_not_answer(
    session_factory: Factory, fixture: str | None
) -> None:
    async with _api(session_factory) as api:
        _answer_with(fixture)
        response = await api.check({"query_text": _MARKER})

    error = response.json()["error"]
    assert (response.status_code, error["code"], error["message"]) == (
        502,
        "EXTERNAL_SERVICE_ERROR",
        "PubMed: did not answer. Nothing was saved.",
    )


async def test_the_query_is_in_no_log(
    session_factory: Factory,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    statuses: list[int] = []
    body = {"query_text": _MARKER}

    async with _api(session_factory) as api:
        with capture_logs() as logs:
            _answer_with("esearch_ok.json")
            statuses.append((await api.check(body)).status_code)
            statuses.append((await api.check({**body, "extra": 1})).status_code)
            statuses.append((await api.check({"query_text": f"{_MARKER}\x00"})).status_code)
            _answer_with(None)
            statuses.append((await api.check(body)).status_code)
            monkeypatch.setattr(settings, "NCBI_EMAIL", None)
            app.dependency_overrides.pop(pubmed_opener)
            unset = await api.check(body)
            statuses.append(unset.status_code)
            _answer_with("esearch_ok.json")
            for _ in range(CHECKS.amount):
                last = await api.check(body)
            statuses.append(last.status_code)

    assert statuses == [200, 422, 422, 502, 503, 429]
    error = unset.json()["error"]
    assert (error["code"], error["message"]) == (
        "NCBI_EMAIL_NOT_CONFIGURED",
        "PubMed is not configured on this server.",
    )
    assert logs
    assert _MARKER not in repr(logs)
    assert _MARKER not in caplog.text + repr([record.__dict__ for record in caplog.records])


async def test_the_manager_of_the_project_may_check(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        (preview,) = await _preview(session_factory, pid, SEED.primary_profile, _Stub())

    assert preview.status == "ok"
