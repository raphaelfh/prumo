"""The two MeSH lookup routes. NLM is a ``MockTransport``; no test reaches it.

The role is read in a session of its own, so every project here is committed.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import AsyncClient

from app.api.deps.mesh import mesh_client
from app.main import app
from app.services.mesh_client import MeshClient
from app.services.search import mesh
from app.services.search.mesh import find_headings, known_heading
from app.services.search.quotas import LOOKUPS
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.shared_fixtures import throwaway_project

_URL = "/api/v1/projects/{}/search-strategy/mesh/{}"
_FIXTURES = Path(__file__).parents[1] / "fixtures/mesh"
_MARKER = "zz-marker-word"


class _Nlm:
    """NLM's recorded answers; ``during`` runs while it "answers"."""

    def __init__(
        self, *, fails: str | None = None, during: Callable[[], None] | None = None
    ) -> None:
        self.calls: list[str] = []
        self._fails = fails  # every request whose path holds it times out
        self._during = during
        self.client = MeshClient(transport=httpx.MockTransport(self._answer))

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request.url.path)
        if self._during:
            self._during()
        if self._fails is not None and self._fails in request.url.path:
            raise httpx.ReadTimeout("timed out", request=request)
        if request.url.path.endswith("details"):
            name = "details.json"
        elif request.url.params["label"].casefold() == "heart failurez":
            name = "exact_none.json"
        else:
            name = f"{request.url.params['match']}.json"
        return httpx.Response(200, content=(_FIXTURES / name).read_bytes())


class _Api:
    def __init__(self, client: AsyncClient, project_id: UUID, user: UUID) -> None:
        self.client, self.project_id, self.user = client, project_id, user
        self.nlm = _Nlm()
        app.dependency_overrides[mesh_client] = lambda: self.nlm.client

    async def search(self, body: dict[str, Any]) -> httpx.Response:
        return await self.client.post(_URL.format(self.project_id, "search"), json=body)

    async def heading(self, heading: str) -> httpx.Response:
        url = _URL.format(self.project_id, "heading")
        return await self.client.post(url, json={"heading": heading})


@asynccontextmanager
async def _api(factory: Factory, role: str | None = "reviewer") -> AsyncIterator[_Api]:
    async with throwaway_project(factory) as pid:
        user = uuid4() if role is None else await committed_member(factory, pid, role)
        async with factory() as session, client_as(str(user), session) as client:
            client.headers["Authorization"] = f"Bearer {uuid4().hex}"
            yield _Api(client, pid, user)


@pytest_asyncio.fixture(autouse=True)
async def _no_overrides_left() -> AsyncIterator[None]:
    yield
    app.dependency_overrides.clear()


def _error(response: httpx.Response) -> tuple[int, str, str]:
    error = response.json()["error"]
    return response.status_code, error["code"], error["message"]


async def test_the_headings_that_contain_a_text(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        response = await api.search({"text": "heart"})

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "headings": [
            {"descriptor": "D006333", "heading": "Heart Failure"},
            {"descriptor": "D054144", "heading": "Heart Failure, Diastolic"},
            {"descriptor": "D054143", "heading": "Heart Failure, Systolic"},
        ]
    }


async def test_a_heading_with_its_synonyms(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        response = await api.heading("heart  FAILURE")

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "descriptor": "D006333",
        "heading": "Heart Failure",
        "synonyms": [
            "Cardiac Failure",
            "Congestive Heart Failure",
            "Heart Decompensation",
            "Left-Sided Heart Failure",
            "Myocardial Failure",
            "Right-Sided Heart Failure",
        ],
    }
    assert len(api.nlm.calls) == 2
    assert units_left(LOOKUPS, "mesh", api.user) == LOOKUPS.amount - 1


async def test_a_made_up_heading_is_refused(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        response = await api.heading("Heart Failurez")

    assert _error(response) == (422, "MESH_HEADING_UNKNOWN", "MeSH has no heading with this name.")
    assert api.nlm.calls == ["/mesh/lookup/descriptor"]


@pytest.mark.parametrize(
    "body",
    [{"text": "ab"}, {"text": " a  "}, {"text": 'say "x"'}, {"text": "heart", "extra": 1}],
    ids=["two", "blank", "quote", "extra"],
)
async def test_a_bad_text_is_refused_before_nlm(
    session_factory: Factory, body: dict[str, Any]
) -> None:
    async with _api(session_factory) as api:
        response = await api.search(body)

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert api.nlm.calls == []


@pytest.mark.parametrize(
    ("role", "status", "message"),
    [(None, 404, "Project not found"), ("viewer", 403, "Reviewer role required")],
    ids=["stranger", "viewer"],
)
async def test_who_may_look_up(
    session_factory: Factory, role: str | None, status: int, message: str
) -> None:
    async with _api(session_factory, role) as api:
        responses = [
            await api.search({"text": "heart"}),
            await api.heading("Heart Failure"),
        ]

    for response in responses:
        assert (response.status_code, response.json()["error"]["message"]) == (status, message)
    assert api.nlm.calls == []
    assert units_left(LOOKUPS, "mesh", api.user) == LOOKUPS.amount


async def test_the_31st_lookup_is_refused(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        answered = [(await api.search({"text": "heart"})).status_code for _ in range(30)]
        response = await api.heading("Heart Failure")

    assert answered == [200] * 30
    assert _error(response) == (
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many MeSH lookups. Try again in a minute.",
    )
    assert response.json()["error"]["details"]["retry_after"] >= 1
    assert len(api.nlm.calls) == 30


async def test_nlm_is_down(session_factory: Factory) -> None:
    async with _api(session_factory) as api:
        api.nlm = _Nlm(fails="/mesh/")
        responses = [
            await api.search({"text": _MARKER}),
            await api.heading(_MARKER),
        ]

    for response in responses:
        assert _error(response) == (502, "EXTERNAL_SERVICE_ERROR", "MeSH: did not answer.")
        assert _MARKER not in response.text


async def test_a_failing_details_request_is_no_heading_without_synonyms(
    session_factory: Factory,
) -> None:
    async with _api(session_factory) as api:
        api.nlm = _Nlm(fails="details")
        response = await api.heading("Heart Failure")

    assert _error(response) == (502, "EXTERNAL_SERVICE_ERROR", "MeSH: did not answer.")
    assert response.json().get("data") is None
    assert api.nlm.calls == ["/mesh/lookup/descriptor", "/mesh/lookup/details"]


async def test_one_deadline_holds_for_both_requests_of_a_heading(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mesh, "_HEADING_DEADLINE_S", 1.0)
    calls: list[str] = []

    async def slow(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        # Each request is within the deadline; the two together are not.
        await asyncio.sleep(0.6)
        name = "details.json" if request.url.path.endswith("details") else "exact.json"
        return httpx.Response(200, content=(_FIXTURES / name).read_bytes())

    async with _api(session_factory) as api:
        api.nlm.client = MeshClient(transport=httpx.MockTransport(slow))
        response = await api.heading("Heart Failure")

    assert _error(response) == (502, "EXTERNAL_SERVICE_ERROR", "MeSH: did not answer.")
    assert calls == ["/mesh/lookup/descriptor", "/mesh/lookup/details"]


@pytest.mark.parametrize("call", ["search", "heading"])
async def test_no_transaction_is_open_while_nlm_answers(
    session_factory: Factory, call: str
) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []

    async with throwaway_project(session_factory) as pid:
        user = await committed_member(session_factory, pid)
        async with session_factory() as caller:
            nlm = _Nlm(during=lambda: seen.append((caller.in_transaction(), pool.checkedout())))
            if call == "search":
                await find_headings(
                    caller, project_id=pid, user_id=user, text="heart", client=nlm.client
                )
            else:
                await known_heading(
                    caller,
                    project_id=pid,
                    user_id=user,
                    heading="Heart Failure",
                    client=nlm.client,
                )

    assert seen == [(False, 0)] * (1 if call == "search" else 2)
