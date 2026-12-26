"""``GET`` and ``PUT /projects/{id}/search-strategy``."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.main import app
from app.models.search_strategy import SearchStrategy
from app.schemas.search_strategy import MAX_STRATEGY_BODY_BYTES
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_strategy import blocks
from tests.integration.helpers.shared_fixtures import make_project

_URL = "/api/v1/projects/{}/search-strategy"
_MARKER = "zzmarkerterm"


class _Api:
    def __init__(self, db: AsyncSession, client: AsyncClient, project_id: UUID) -> None:
        self.db, self.client, self.project_id = db, client, project_id
        self.url = _URL.format(project_id)

    async def read(self, who: UUID = SEED.primary_profile) -> Response:
        return await self.client.get(self.url, headers={"x-test-profile": str(who)})

    async def save(
        self,
        document: dict[str, Any],
        row_version: int | None = None,
        who: UUID = SEED.primary_profile,
    ) -> Response:
        return await self.client.put(
            self.url,
            json={"row_version": row_version, "document": document},
            headers={"x-test-profile": str(who)},
        )

    async def send(self, content: bytes) -> Response:
        return await self.client.put(
            self.url, content=content, headers={"content-type": "application/json"}
        )

    async def stored(self) -> int:
        query = select(func.count()).select_from(SearchStrategy)
        return await self.db.scalar(query.where(SearchStrategy.project_id == self.project_id)) or 0


@pytest_asyncio.fixture
async def api(db_session: AsyncSession) -> AsyncIterator[_Api]:
    project_id = await make_project(db_session)
    try:
        async with client_as(str(SEED.primary_profile), db_session) as client:
            yield _Api(db_session, client, project_id)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("role", "read", "save"),
    [
        ("manager", 200, 200),
        ("reviewer", 200, 200),
        ("viewer", 200, 403),
        (None, 404, 404),
    ],
    ids=["manager", "reviewer", "viewer", "stranger"],
)
async def test_who_reads_and_who_saves(api: _Api, role: str | None, read: int, save: int) -> None:
    who = SEED.outsider_profile if role is None else await add_member(api.db, api.project_id, role)

    page = await api.read(who)
    saved = await api.save(blocks("sepsis"), who=who)

    assert (page.status_code, saved.status_code) == (read, save), (page.text, saved.text)
    if role is None:
        for response in (page, saved):
            error = response.json()["error"]
            assert (error["code"], error["message"]) == ("NOT_FOUND", "Project not found")
    else:
        assert page.json()["data"]["can_review"] is (role != "viewer")
    if role == "viewer":
        error = saved.json()["error"]
        assert (error["code"], error["message"]) == (
            "AUTHORIZATION_ERROR",
            "Reviewer role required",
        )
    assert await api.stored() == (1 if save == 200 else 0)


@pytest.mark.parametrize(
    "body",
    [
        {"row_version": None, "document": blocks("sepsis"), "extra": 1},
        {"row_version": None, "document": blocks("sepsis", extra=1)},
        {"row_version": 0, "document": blocks("sepsis")},
        {"document": blocks("sepsis")},
    ],
    ids=["body", "document", "version-0", "no-version"],
)
async def test_an_unknown_field_is_refused(api: _Api, body: dict[str, Any]) -> None:
    response = await api.client.put(api.url, json=body)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert await api.stored() == 0


@pytest.mark.parametrize(
    "fields",
    [
        b'"limits": {"humans": {"reason": "why\\u0000"}}, "known_articles": []',
        b'"known_articles": [{"kind": "doi", "value": "10.1000/ab\\u0000c"}]',
    ],
    ids=["reason", "doi"],
)
async def test_a_text_with_a_nul_is_a_422(api: _Api, fields: bytes) -> None:
    body = (
        b'{"row_version": null, "document": {"version": 1, "mode": "blocks", '
        b'"concepts": [], "reused": [], ' + fields + b"}}"
    )
    assert b"\\u0000" in body

    response = await api.send(body)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "10.1000" not in response.text and "why" not in response.text
    assert await api.stored() == 0


@pytest.mark.parametrize(
    "document",
    [
        {**blocks("sepsis"), "mode": _MARKER},
        {
            **blocks("sepsis"),
            "concepts": [{"id": "c1", "name": "P", "terms": [{"kind": _MARKER}]}],
        },
    ],
    ids=["mode", "kind"],
)
async def test_an_unknown_tag_is_not_repeated(api: _Api, document: dict[str, Any]) -> None:
    response = await api.save(document)

    assert response.status_code == 422, response.text
    assert _MARKER not in response.text
    assert await api.stored() == 0


async def test_an_oversized_body_is_a_413(api: _Api) -> None:
    response = await api.send(b"{" + b"x" * MAX_STRATEGY_BODY_BYTES)

    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    assert await api.stored() == 0


async def test_the_second_save_is_a_409_with_their_version(api: _Api) -> None:
    second = await add_member(api.db, api.project_id, "reviewer")
    assert (await api.save(blocks("sepsis"))).status_code == 200
    first = await api.save(blocks("lactate"), 1)

    response = await api.save(blocks("procalcitonin"), 1, who=second)

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "STRATEGY_CHANGED"
    current = error["details"]["current"]
    assert current == first.json()["data"]
    assert current["row_version"] == 2
    assert current["document"]["concepts"][0]["terms"] == [{"kind": "word", "text": "lactate"}]
    assert current["query_text"] == '("lactate"[tiab])'
    assert current["updated_by_name"]
    assert error["details"]["your_query_text"] == '("procalcitonin"[tiab])'


async def test_a_conflict_is_not_logged(api: _Api, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    assert (await api.save(blocks(f"{_MARKER}one"))).status_code == 200

    with capture_logs() as events:
        response = await api.save(blocks(f"{_MARKER}two"))

    assert response.status_code == 409 and _MARKER in response.text
    assert [e["code"] for e in events if e["event"] == "app_error"] == ["STRATEGY_CHANGED"]
    assert _MARKER not in repr(events)
    assert _MARKER not in caplog.text + repr([record.__dict__ for record in caplog.records])


async def test_a_row_version_above_int4_is_a_422(api: _Api) -> None:
    response = await api.save(blocks("sepsis"), 2**31)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert await api.stored() == 0
