"""``GET /projects/{id}/search-strategy/protocol``: which query the protocol holds."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.services.search.protocol_query import find_query, longer_queries
from app.services.search.strategy import current_strategy, save_strategy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.protocol_search import freeze, set_fields, set_text
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.shared_fixtures import make_project

_NO_LIMITS = {"search_date_from": None, "search_date_to": None, "language_restrictions": None}


class _Api:
    def __init__(self, db: AsyncSession, client: AsyncClient, project_id: UUID) -> None:
        self.db, self.client, self.pid = db, client, project_id

    async def get(self, who: UUID = SEED.primary_profile, pid: UUID | None = None) -> Response:
        return await self.client.get(
            f"/api/v1/projects/{pid or self.pid}/search-strategy/protocol",
            headers={"x-test-profile": str(who)},
        )

    async def read(self) -> dict[str, Any]:
        response = await self.get()
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()["data"]
        return data

    async def work_on(self, raw: dict[str, Any], row_version: int | None = None) -> None:
        """Save ``raw`` as the project's working strategy."""
        await save_strategy(
            self.db,
            project_id=self.pid,
            user_id=SEED.primary_profile,
            row_version=row_version,
            document=document(raw),
        )


@pytest_asyncio.fixture
async def api(db_session: AsyncSession) -> AsyncIterator[_Api]:
    project_id = await make_project(db_session)
    try:
        async with client_as(str(SEED.primary_profile), db_session) as client:
            yield _Api(db_session, client, project_id)
    finally:
        app.dependency_overrides.clear()


async def _write_outside(db: AsyncSession, pid: UUID, value: str) -> None:
    """Change the protocol's text without cutting a version."""
    await db.execute(
        text("UPDATE public.projects SET search_strategy = :value WHERE id = :pid"),
        {"value": value, "pid": str(pid)},
    )


@pytest.mark.parametrize(
    ("role", "status"),
    [("viewer", 200), ("reviewer", 200), ("manager", 200), (None, 404)],
    ids=["viewer", "reviewer", "manager", "stranger"],
)
async def test_who_reads_the_protocols_query(api: _Api, role: str | None, status: int) -> None:
    await set_text(api.db, api.pid, "zzprotocoltext")
    who = SEED.outsider_profile if role is None else await add_member(api.db, api.pid, role)

    response = await api.get(who)

    assert response.status_code == status, response.text
    if role is None:
        error = response.json()["error"]
        assert (error["code"], error["message"]) == ("NOT_FOUND", "Project not found")
        assert "zzprotocoltext" not in response.text
    else:
        assert response.json()["data"]["protocol_text"] == "zzprotocoltext"


async def test_no_text_is_none(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))
    await freeze(api.db, api.pid, text_mode("asthma"), 1)
    await set_fields(api.db, api.pid, {"protocol_metadata": {"databases": ["PubMed", "Embase"]}})

    assert await api.read() == {
        "origin": "none",
        "query_text": None,
        "strategy_version": None,
        "document": None,
        "saved_at": None,
        "saved_by_name": None,
        "written": None,
        "databases": ["PubMed", "Embase"],
        "protocol_text": "",
        "protocol_version": None,
        "question_changed": False,
    }


async def test_prose_is_typed(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))
    await set_text(api.db, api.pid, "We will search for asthma.")
    await set_fields(api.db, api.pid, {"protocol_metadata": {"review_question": "Another?"}})

    read = await api.read()

    assert (read["origin"], read["protocol_text"]) == ("typed", "We will search for asthma.")
    assert [read[key] for key in ("query_text", "strategy_version", "document", "written")] == [
        None
    ] * 4
    assert (read["protocol_version"], read["question_changed"]) == (2, False)


async def test_the_newest_frozen_row_wins(api: _Api) -> None:
    dated = blocks(
        "asthma",
        limits={
            "dates": {"from_date": "2010-01-01", "to_date": "2020-12-31", "reason": "Team"},
            "languages": {"languages": ["english", "french"], "reason": "Team"},
        },
    )
    saver = await add_member(api.db, api.pid, "manager")
    await freeze(api.db, api.pid, text_mode("asthma"), 3)
    newer = await freeze(api.db, api.pid, dated, 5, "asthma", saver=saver)
    await set_text(api.db, api.pid, "PubMed:\nasthma\n\nEmbase:\n'asthma'/exp")

    read = await api.read()

    assert (read["origin"], read["query_text"], read["strategy_version"]) == ("saved", "asthma", 5)
    assert read["document"]["concepts"][0]["terms"] == [{"kind": "word", "text": "asthma"}]
    assert read["written"] == {
        "search_date_from": "2010-01-01",
        "search_date_to": "2020-12-31",
        "language_restrictions": "English, French",
    }
    stored = await api.db.scalar(
        text("SELECT created_at FROM public.search_strategy_versions WHERE id = :id"),
        {"id": str(newer)},
    )
    assert datetime.fromisoformat(read["saved_at"]) == stored
    assert read["saved_by_name"] == "Screening Test User"


async def test_the_working_query_is_found_without_a_row(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))
    await set_text(api.db, api.pid, "asthma")

    read = await api.read()

    assert (read["origin"], read["query_text"], read["strategy_version"]) == ("saved", "asthma", 1)
    assert (read["saved_at"], read["saved_by_name"]) == (None, None)
    assert read["document"]["query_text"] == "asthma"
    assert read["written"] == _NO_LIMITS


async def test_a_working_query_around_a_frozen_one_wins(api: _Api) -> None:
    await freeze(api.db, api.pid, text_mode("asthma"), 1)
    await api.work_on(text_mode("asthma\nAND child"))
    await set_text(api.db, api.pid, "asthma\nAND child")

    read = await api.read()

    assert (read["query_text"], read["saved_at"]) == ("asthma\nAND child", None)


async def test_a_newer_frozen_query_beside_the_working_one(api: _Api) -> None:
    await freeze(api.db, api.pid, text_mode("sepsis"), 1)
    await api.work_on(text_mode("asthma"))
    working = await current_strategy(api.db, api.pid)

    both = await find_query(api.db, api.pid, "asthma\n\nsepsis", working)
    alone = await find_query(api.db, api.pid, "sepsis", working)

    assert both.source is not None and both.source.query_text == "sepsis"
    assert (both.holds_working, alone.holds_working) == (True, False)


@pytest.mark.parametrize("own_row", [True, False], ids=["own-row", "no-row"])
async def test_another_projects_row_is_never_matched(api: _Api, own_row: bool) -> None:
    other = await make_project(api.db)
    stranger = await add_member(api.db, other, "manager")
    await api.db.execute(
        text("UPDATE public.profiles SET full_name = 'Zzforeign Saver' WHERE id = :id"),
        {"id": str(stranger)},
    )
    if own_row:
        await freeze(api.db, api.pid, text_mode("asthma"), 2)
    else:
        await api.work_on(text_mode("sepsis"))
    await freeze(api.db, other, blocks("zzforeignterm"), 987654, "asthma", saver=stranger)
    await set_text(api.db, api.pid, "asthma")

    response = await api.get()

    assert response.status_code == 200, response.text
    read = response.json()["data"]
    if own_row:
        own_name = await api.db.scalar(
            text("SELECT full_name FROM public.profiles WHERE id = :id"),
            {"id": str(SEED.primary_profile)},
        )
        assert (read["origin"], read["strategy_version"]) == ("saved", 2)
        assert read["document"]["query_text"] == "asthma"
        assert read["saved_by_name"] == own_name
    else:
        assert (read["origin"], read["document"]) == ("typed", None)
    for foreign in ("zzforeignterm", "Zzforeign Saver", "987654"):
        assert foreign not in response.text


async def test_line_breaks_around_a_query_are_no_part_of_it(api: _Api) -> None:
    await freeze(api.db, api.pid, text_mode("asthma\nAND child\n"), 1)

    for protocol in ("asthma\nAND child\nBy a librarian.", "asthma\nAND child"):
        await set_text(api.db, api.pid, protocol)
        read = await api.read()
        assert (read["origin"], read["strategy_version"]) == ("saved", 1)
        assert read["query_text"] == "asthma\nAND child\n"  # as frozen: what a run sends

    assert await longer_queries(api.db, api.pid, "asthma\nAND child") == []
    assert await longer_queries(api.db, api.pid, "\nasthma\n") == ["asthma\nAND child\n"]


async def test_a_long_query_is_told_from_one_that_begins_the_same(api: _Api) -> None:
    long = "asthma OR " * 40
    await freeze(api.db, api.pid, text_mode(f"{long}child"), 1)
    await freeze(api.db, api.pid, text_mode(f"{long}adult"), 2)
    await set_text(api.db, api.pid, f"{long}child")

    assert (await api.read())["strategy_version"] == 1
    assert await longer_queries(api.db, api.pid, f"{long}chil") == [f"{long}child"]


async def test_longer_queries_are_the_projects_own(api: _Api) -> None:
    other = await make_project(api.db)
    for query in ("asthma", "asthma\nAND child", "sepsis"):
        await freeze(api.db, api.pid, text_mode(query), 1)
    await freeze(api.db, other, text_mode("asthma\nAND adult"), 1)

    assert await longer_queries(api.db, api.pid, "asthma") == ["asthma\nAND child"]


@pytest.mark.parametrize(
    ("steps", "expected"),
    [
        ([("text", "asthma"), ("title", "Later")], 2),
        ([("text", "asthma"), ("outside", "sepsis")], None),
        ([("outside", "asthma"), ("title", "Later")], 1),
        ([("outside", "asthma")], None),
        ([("text", "asthma"), ("text", "")], 3),
        ([("title", "Only")], None),
    ],
    ids=["later-version", "outside", "baseline", "no-version", "emptied", "never-written"],
)
async def test_the_protocol_version_is_the_one_that_wrote_the_text(
    api: _Api, steps: list[tuple[str, str]], expected: int | None
) -> None:
    for step, value in steps:
        if step == "text":
            await set_text(api.db, api.pid, value)
        elif step == "title":
            await set_fields(api.db, api.pid, {"review_title": value})
        else:
            await _write_outside(api.db, api.pid, value)

    assert (await api.read())["protocol_version"] == expected


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({"protocol_metadata": {"review_question": "Another question?"}}, True),
        ({"picots": {"population": {"description": "Children"}}}, True),
        ({"review_title": "Another title"}, False),
    ],
    ids=["review_question", "picots", "title"],
)
async def test_a_question_changed_later_is_told(
    api: _Api, fields: dict[str, Any], expected: bool
) -> None:
    await set_fields(api.db, api.pid, {"protocol_metadata": {"review_question": "The first?"}})
    await freeze(api.db, api.pid, text_mode("asthma"), 1)
    await set_text(api.db, api.pid, "asthma")
    assert (await api.read())["question_changed"] is False

    await set_fields(api.db, api.pid, fields)

    assert (await api.read())["question_changed"] is expected


@contextmanager
def _counted(db: AsyncSession) -> Iterator[list[str]]:
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        seen.append(statement)

    engine = db.bind.sync_engine  # type: ignore[union-attr]
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


async def test_reading_makes_a_fixed_number_of_statements(api: _Api) -> None:
    counts = []
    for rows in (1, 30):
        pid = await make_project(api.db)
        queries = [f"term{number}" for number in range(rows)]
        for version, query in enumerate(queries, start=1):
            await freeze(api.db, pid, text_mode(query), version)
        await set_text(api.db, pid, "\n".join(queries))
        with _counted(api.db) as seen:
            response = await api.get(pid=pid)
        assert response.json()["data"]["strategy_version"] == rows
        counts.append(len(seen))

    assert counts[0] == counts[1] > 0


@pytest.mark.parametrize("which", ["frozen", "working"])
async def test_a_document_of_a_newer_prumo_is_a_503(api: _Api, which: str) -> None:
    newer = {"version": 99, "zznew": "zzmarker"}
    await set_text(api.db, api.pid, "zzmarker")
    if which == "frozen":
        await freeze(api.db, api.pid, newer, 1, "zzmarker")
    else:
        await api.work_on(text_mode("zzmarker"))
        await api.db.execute(
            text(
                "UPDATE public.search_strategies SET document = CAST(:document AS jsonb) "
                "WHERE project_id = :pid"
            ),
            {"document": json.dumps(newer), "pid": str(api.pid)},
        )

    response = await api.get()

    assert response.status_code == 503, response.text
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"
    assert "zzmarker" not in response.text
