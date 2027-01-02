"""``POST /projects/{id}/protocol/search``: the search strategy saved to the protocol.

One save writes the query in the protocol's text, the limits and the fields sent, as one
version, and freezes the strategy it came from.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import logfire
import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.main import app
from app.schemas.protocol import ProtocolFieldsWrite, ProtocolSearchSave
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_page_service import (
    ProtocolConflictError,
    live_state,
    read_protocol,
    restore_version,
    save_protocol,
)
from app.services.search.protocol_save import save_to_protocol
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import StrategyChangedError, save_strategy
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.protocol_search import freeze, set_fields, set_text
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.shared_fixtures import make_project
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

session_factory = committed_project.session_factory
project_id = committed_project.project_id

_ME = SEED.primary_profile
_TEXT = "search_strategy"
_FROM, _TO, _LANGUAGES, _DATABASES = (
    f"protocol_metadata.{name}"
    for name in ("search_date_from", "search_date_to", "language_restrictions", "databases")
)
_LIMITED = blocks(
    "asthma",
    limits={
        "dates": {"from_date": "2010-01-01", "to_date": "2020-12-31", "reason": "Team"},
        "languages": {"languages": ["english", "portuguese"], "reason": "Team"},
    },
)
_WRITTEN = ("2010-01-01", "2020-12-31", "English, Portuguese")


async def _rows(db: AsyncSession, pid: UUID) -> list[dict[str, Any]]:
    """The strategies frozen for a project, oldest first."""
    found = await db.execute(
        text(
            "SELECT * FROM public.search_strategy_versions WHERE project_id = :pid "
            "ORDER BY created_at, id"
        ),
        {"pid": str(pid)},
    )
    return [dict(row) for row in found.mappings()]


async def _write_outside(db: AsyncSession, pid: UUID, value: str) -> None:
    """Change the protocol's text without cutting a version."""
    await db.execute(
        text("UPDATE public.projects SET search_strategy = :value WHERE id = :pid"),
        {"value": value, "pid": str(pid)},
    )


class _Api:
    def __init__(self, db: AsyncSession, client: AsyncClient, pid: UUID) -> None:
        self.db, self.client, self.pid = db, client, pid
        self.strategy = 0

    async def work_on(self, raw: dict[str, Any]) -> None:
        """Save ``raw`` as the project's working strategy."""
        saved = await save_strategy(
            self.db,
            project_id=self.pid,
            user_id=_ME,
            row_version=self.strategy or None,
            document=document(raw),
        )
        self.strategy = saved.row_version

    async def base(self) -> int:
        return (await live_state(self.db, self.pid)).base_version

    async def body(self, **changes: Any) -> dict[str, Any]:
        return {
            "base_version": await self.base(),
            "fields": {},
            "strategy_version": self.strategy,
        } | changes

    async def post(self, body: dict[str, Any], who: UUID = _ME) -> Response:
        return await self.client.post(
            f"/api/v1/projects/{self.pid}/protocol/search",
            json=body,
            headers={"x-test-profile": str(who)},
        )

    async def save(self, **changes: Any) -> Response:
        return await self.post(await self.body(**changes))

    async def saved(self, raw: dict[str, Any] | None = None, **changes: Any) -> dict[str, Any]:
        """Work on ``raw`` and save it to the protocol, which must succeed."""
        if raw is not None:
            await self.work_on(raw)
        response = await self.save(**changes)
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()["data"]
        return data

    async def query(self) -> dict[str, Any]:
        """What the search pages read of the protocol."""
        response = await self.client.get(f"/api/v1/projects/{self.pid}/search-strategy/protocol")
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()["data"]
        return data

    async def text(self) -> str:
        document = (await read_protocol(self.db, self.pid, can_edit=True)).document
        return document.search_strategy

    async def limits(self) -> tuple[str, str, str]:
        metadata = (
            await read_protocol(self.db, self.pid, can_edit=True)
        ).document.protocol_metadata
        return metadata.search_date_from, metadata.search_date_to, metadata.language_restrictions

    async def counts(self) -> tuple[int, int]:
        """How many protocol versions and frozen strategies there are."""
        return len(await versions_of(self.db, self.pid)), len(await _rows(self.db, self.pid))


@pytest_asyncio.fixture
async def api(db_session: AsyncSession) -> AsyncIterator[_Api]:
    pid = await make_project(db_session)
    try:
        async with client_as(str(_ME), db_session) as client:
            yield _Api(db_session, client, pid)
    finally:
        app.dependency_overrides.clear()


def _refusal(response: Response, code: str) -> dict[str, Any]:
    assert response.status_code == 409, response.text
    error: dict[str, Any] = response.json()["error"]
    assert error["code"] == code
    return error


def _clashes(response: Response, code: str = "FIELD_CLASH") -> list[dict[str, Any]]:
    clashes: list[dict[str, Any]] = _refusal(response, code)["details"]["clashes"]
    return clashes


@pytest.mark.parametrize(
    ("role", "status"),
    [("manager", 200), ("reviewer", 403), ("viewer", 403), (None, 403)],
    ids=["manager", "reviewer", "viewer", "stranger"],
)
async def test_who_saves_to_the_protocol(api: _Api, role: str | None, status: int) -> None:
    await api.work_on(text_mode("asthma"))
    who = SEED.outsider_profile if role is None else await add_member(api.db, api.pid, role)

    response = await api.post(await api.body(), who)

    assert response.status_code == status, response.text
    assert await api.counts() == ((2, 1) if status == 200 else (0, 0))
    if status == 200:
        assert (await _rows(api.db, api.pid))[0]["created_by"] == who


@pytest.mark.parametrize(
    ("stored", "frozen", "placement", "after"),
    [
        ("", None, None, "new"),
        ("Note\nold\nEnd", "old", None, "Note\nnew\nEnd"),
        ("Note\nnew\nEnd", None, None, "Note\nnew\nEnd"),
        ("By hand", None, None, None),
        ("By hand", None, "replace", "new"),
        ("By hand", None, "append", "By hand\n\nPubMed strategy:\nnew"),
    ],
    ids=["blank", "frozen", "working", "typed", "typed-replace", "typed-append"],
)
async def test_where_the_query_goes(
    api: _Api, stored: str, frozen: str | None, placement: str | None, after: str | None
) -> None:
    await api.work_on(text_mode("new"))
    await _write_outside(api.db, api.pid, stored)
    if frozen:
        await freeze(api.db, api.pid, text_mode(frozen), 1)
    before = await api.counts()

    response = await api.save(placement=placement)

    if after is None:
        assert _clashes(response, "STRATEGY_TEXT_TYPED") == [{"key": _TEXT, "current": stored}]
        assert await api.counts() == before
        assert await api.text() == stored
    else:
        assert response.status_code == 200, response.text
        assert await api.text() == response.json()["data"]["document"][_TEXT] == after
        assert (await _rows(api.db, api.pid))[-1]["query_text"] == "new"


async def test_a_save_keeps_the_notes_and_the_other_strategy(api: _Api) -> None:
    await set_text(api.db, api.pid, "Embase:\n'asthma'/exp")
    await api.saved(text_mode("asthma"), placement="append")
    await set_text(api.db, api.pid, f"{await api.text()}\n\nChecked by a librarian.")

    await api.saved(text_mode("asthma\nAND child"))

    assert await api.text() == (
        "Embase:\n'asthma'/exp\n\nPubMed strategy:\nasthma\nAND child\n\nChecked by a librarian."
    )


@pytest.mark.parametrize(
    ("first", "typed", "second", "after"),
    [
        ("asthma\n", "asthma\nEmbase: x", "sepsis", "sepsis\nEmbase: x"),
        ("asthma\n", "asthma\n\n\nEmbase: x", "asthma", "asthma\n\n\nEmbase: x"),
        ("asthma", "asthma\nEmbase: x", "sepsis\n", "sepsis\nEmbase: x"),
    ],
    ids=["note-under-it", "break-removed", "break-added"],
)
async def test_a_line_break_after_the_query_keeps_the_notes(
    api: _Api, first: str, typed: str, second: str, after: str
) -> None:
    await api.saved(text_mode(first))
    assert await api.text() == "asthma"
    assert (await _rows(api.db, api.pid))[-1]["query_text"] == first
    await set_text(api.db, api.pid, typed)

    await api.saved(text_mode(second))

    assert await api.text() == after


@pytest.mark.parametrize(
    ("typed", "after", "sent", "expected"),
    [
        (None, None, {}, _WRITTEN),
        (None, blocks("asthma"), {}, ("", "", "")),
        ({"search_date_to": "Today"}, blocks("asthma"), {}, ("", "Today", "")),
        ({"search_date_to": "Today"}, _LIMITED, {}, _WRITTEN),
        ({"search_date_to": "Today"}, text_mode("asthma"), {}, ("", "Today", "")),
        (None, text_mode("asthma"), {"search_date_from": "2015"}, ("2015", "", "")),
    ],
    ids=["written", "cleared", "typed-stays", "overwritten", "to-text", "text-and-sent"],
)
async def test_limits_fill_clear_or_stay(
    api: _Api,
    typed: dict[str, Any] | None,
    after: dict[str, Any] | None,
    sent: dict[str, Any],
    expected: tuple[str, str, str],
) -> None:
    await api.saved(_LIMITED)
    assert await api.limits() == _WRITTEN
    if typed:
        await set_fields(api.db, api.pid, {"protocol_metadata": typed})

    if after:
        await api.saved(after, fields={"protocol_metadata": sent})

    assert await api.limits() == expected


async def test_a_text_typed_since_clashes_even_when_the_query_is_the_base(api: _Api) -> None:
    await api.saved(text_mode("asthma"))
    base = await api.base()
    await set_text(api.db, api.pid, "Typed by a colleague")
    before = await api.counts()
    shown = [{"key": _TEXT, "current": "Typed by a colleague"}]

    clash = await api.save(base_version=base, placement="replace")
    older = await api.save(
        base_version=base, placement="replace", keep=[{"key": _TEXT, "current": "An older text"}]
    )

    assert _clashes(clash) == _clashes(older) == shown
    assert await api.counts() == before
    assert await api.text() == "Typed by a colleague"
    await api.saved(base_version=base, placement="replace", keep=shown)
    assert await api.text() == "asthma"


async def test_a_sent_field_follows_the_rule_of_the_page(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))
    await set_fields(api.db, api.pid, {"protocol_metadata": {"databases": ["PubMed"]}})
    base = await api.base()
    await set_fields(api.db, api.pid, {"protocol_metadata": {"databases": ["Embase"]}})

    async def send(names: list[str]) -> Response:
        fields = {"protocol_metadata": {"databases": names}}
        return await api.save(base_version=base, fields=fields)

    clash = await send(["CINAHL"])
    unchanged = await send(["PubMed"])

    assert _clashes(clash) == [{"key": _DATABASES, "current": ["Embase"]}]
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["data"]["document"]["protocol_metadata"]["databases"] == ["Embase"]
    assert await api.text() == "asthma"


@pytest.mark.parametrize(
    "changes",
    [
        {"fields": {"review_title": "A title"}},
        {"fields": {_TEXT: "asthma"}},
        {"fields": {"protocol_metadata": {"search_date_from": "2015"}}},
        {"keep": [{"key": "review_title", "current": "A"}]},
        {"unknown": 1},
        {"placement": "first"},
        {"strategy_version": 0},
    ],
    ids=["title", "text", "date-with-concepts", "keep-title", "unknown", "placement", "version"],
)
async def test_what_the_body_may_not_hold(api: _Api, changes: dict[str, Any]) -> None:
    await api.work_on(blocks("asthma"))

    response = await api.save(**changes)

    assert response.status_code == 422, response.text
    assert await api.counts() == (0, 0)
    assert await api.text() == ""


async def test_an_old_strategy_version_is_refused(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))
    await api.work_on(text_mode("sepsis"))

    response = await api.save(strategy_version=1)

    assert not _refusal(response, "STRATEGY_CHANGED").get("details")
    assert await api.counts() == (0, 0)


async def test_an_empty_strategy_is_refused(api: _Api) -> None:
    await api.work_on(blocks())

    response = await api.save()

    assert response.status_code == 422, response.text
    assert response.json()["error"]["message"] == "This strategy has nothing to search yet."
    assert await api.counts() == (0, 0)


async def test_a_save_is_one_version_and_one_row(api: _Api) -> None:
    before = await read_protocol(api.db, api.pid, can_edit=True)
    fields = {"protocol_metadata": {"databases": ["PubMed", "Embase"]}}

    data = await api.saved(_LIMITED, fields=fields, note="  First search  ")

    baseline, version = await versions_of(api.db, api.pid)
    assert baseline["origin"] == "baseline"
    assert set(version["changed_fields"]) == {_TEXT, _FROM, _TO, _LANGUAGES, _DATABASES}
    assert (version["origin"], version["note"]) == ("edit", "First search")
    assert version["protocol_revision"] == data["revision"] == before.revision
    [row] = await _rows(api.db, api.pid)
    assert row["strategy_version"] == api.strategy
    assert row["query_text"] == render_query(document(_LIMITED)) == await api.text()
    assert row["document"] == document(_LIMITED).model_dump(mode="json")


async def test_a_save_that_changes_nothing(api: _Api) -> None:
    await api.saved(blocks("asthma"))
    assert await api.counts() == (2, 1)

    await api.saved()
    assert await api.counts() == (2, 1)

    # Another version of the strategy that prints the same query.
    known = [{"kind": "pmid", "value": "1"}]
    await api.saved(blocks("asthma", known_articles=known))
    assert await api.counts() == (2, 2)


@pytest.mark.parametrize(
    ("stored", "placement"),
    [("", None), ("By hand", "replace"), ("By hand", "append")],
    ids=["blank", "replace", "append"],
)
async def test_the_same_request_again_adds_nothing(
    api: _Api, stored: str, placement: str | None
) -> None:
    await api.work_on(_LIMITED)
    await _write_outside(api.db, api.pid, stored)
    fields = {"protocol_metadata": {"databases": ["PubMed"]}}
    body = await api.body(fields=fields, placement=placement)

    answers = [await api.post(body) for _ in range(2)]

    assert [answer.status_code for answer in answers] == [200, 200], answers[1].text
    versions = await versions_of(api.db, api.pid)
    assert [version["origin"] for version in versions] == ["baseline", "edit"]
    assert len(await _rows(api.db, api.pid)) == 1
    assert (await api.text()).count(render_query(document(_LIMITED))) == 1


_MARKER = "zzmarkerkey"
_IN_QUERIES = "body.fields.protocol_metadata.database_queries"


def _queries(value: dict[str, Any]) -> dict[str, Any]:
    return {"fields": {"protocol_metadata": {"database_queries": value}}}


@pytest.mark.usefixtures("logging_set_up")
@pytest.mark.parametrize(
    ("changes", "named"),
    [
        ({"keep": [{"key": _MARKER, "current": "A"}]}, "1 unknown field"),
        ({"keep": [{"key": "review_title", "current": "A"}]}, "review_title"),
        ({"fields": {_MARKER: "A"}}, "body.fields.*: Extra inputs"),
        ({"fields": {"protocol_metadata": {_MARKER: "A"}}}, "body.fields.protocol_metadata.*"),
        ({"keep": [{"key": _TEXT, "current": {_MARKER: 5}}]}, "body.keep.0.current"),
        ({_MARKER: "A"}, "body.*: Extra inputs"),
        (_queries({_MARKER: {"query": ""}}), f"{_IN_QUERIES}.*.query: String"),
        (_queries({_MARKER: {"query": _MARKER.ljust(50_001)}}), f"{_IN_QUERIES}.*.query: String"),
        (_queries({_MARKER: {"query": _MARKER, "base": "b" * 33}}), f"{_IN_QUERIES}.*.base"),
        (_queries({_MARKER: {"query": _MARKER, "state": _MARKER}}), f"{_IN_QUERIES}.*.state"),
        (_queries({_MARKER: {"query": _MARKER, f"{_MARKER}2": "A"}}), f"{_IN_QUERIES}.*.*: Extra"),
        (_queries({_MARKER.ljust(121, "x"): {"query": _MARKER}}), f"{_IN_QUERIES}.*.*: String"),
        (_queries({"": {"query": _MARKER}}), f"{_IN_QUERIES}.*.*: String"),
        (
            _queries({f"{_MARKER}{i}": {"query": _MARKER} for i in range(21)}),
            f"{_IN_QUERIES}: Dictionary",
        ),
        (
            _queries({f"{_MARKER}{i}": {"query": _MARKER.ljust(40_001)} for i in range(5)}),
            f"{_IN_QUERIES}: Value error, The queries hold at most 200,000 characters in all",
        ),
        ({f"{_MARKER}\x00": "A"}, "NUL character"),
        ({"fields": {"protocol_metadata": {f"{_MARKER}\x00": "A"}}}, "NUL character"),
        (
            {"fields": {"protocol_metadata": {"search_date_from": 5, _MARKER: "A"}}},
            "body.fields.protocol_metadata.search_date_from",
        ),
    ],
    ids=[
        "keep",
        "keep-title",
        "fields",
        "metadata",
        "current",
        "body",
        "query-blank",
        "query-long",
        "query-base",
        "query-state",
        "query-key",
        "query-name-long",
        "query-name-blank",
        "query-entries",
        "query-all-together",
        "nul",
        "nul-deep",
        "known-key",
    ],
)
async def test_a_refused_key_is_not_repeated(
    api: _Api, caplog: pytest.LogCaptureFixture, changes: dict[str, Any], named: str
) -> None:
    await api.work_on(text_mode("asthma"))
    body = await api.body(**changes)
    exporter = span_exporter()

    with capture_logs() as logs, logfire.span("probe"):
        response = await api.post(body)

    assert response.status_code == 422, response.text
    assert named in response.json()["error"]["message"]
    assert _MARKER not in response.text
    assert_sent_nowhere(_MARKER, exporter, logs, caplog)
    assert await api.counts() == (0, 0)


async def test_the_queries_are_saved_with_the_search(api: _Api) -> None:
    await api.work_on(text_mode("asthma"))

    data = await api.saved(**_queries({"LILACS": {"query": "tw:asma"}}))

    assert data["document"]["protocol_metadata"]["database_queries"] == {
        "LILACS": {"query": "tw:asma", "state": "written", "base": ""}
    }


async def test_a_frozen_version_1_document_has_no_review_key(api: _Api) -> None:
    await api.saved(blocks("asthma"))

    [row] = await _rows(api.db, api.pid)

    assert row["document"]["version"] == 1
    assert "peer_review" not in row["document"]


async def test_a_save_never_records_an_amendment(api: _Api) -> None:
    await set_text(api.db, api.pid, "By hand")
    mark = ProtocolMarkRequest(kind="final", base_version=await api.base(), last_mark=None)
    await mark_protocol(api.db, api.pid, author_id=_ME, body=mark)

    async def marks() -> list[dict[str, Any]]:
        found = await api.db.execute(
            text("SELECT * FROM public.protocol_marks WHERE project_id = :pid ORDER BY number"),
            {"pid": str(api.pid)},
        )
        return [dict(row) for row in found.mappings()]

    before = await marks()
    assert [row["kind"] for row in before] == ["final"]

    data = await api.saved(text_mode("asthma"), placement="replace")

    assert await marks() == before
    assert data["marks"]["final"]["changed"] == [_TEXT]


async def _restore(api: _Api, number: int) -> None:
    await restore_version(
        api.db, api.pid, number=number, user_id=_ME, base_version=await api.base()
    )


async def test_a_restore_finds_its_frozen_row(api: _Api) -> None:
    first = await api.saved(text_mode("asthma"))
    await api.saved(text_mode("sepsis"))
    assert (await api.query())["query_text"] == "sepsis"

    await _restore(api, first["version"])

    read = await api.query()
    assert (read["origin"], read["query_text"], read["strategy_version"]) == ("saved", "asthma", 1)


async def test_a_restore_finds_the_longer_of_two_nested_queries(api: _Api) -> None:
    longer = "asthma\nAND child"
    first = await api.saved(text_mode(longer))
    await api.saved(text_mode("asthma"))
    assert await api.text() == "asthma"

    await _restore(api, first["version"])

    read = await api.query()
    assert (read["query_text"], read["strategy_version"]) == (longer, 1)
    assert read["document"]["query_text"] == longer
    await api.saved(text_mode("sepsis"))
    assert await api.text() == "sepsis"


async def test_a_working_query_that_holds_the_saved_one(api: _Api) -> None:
    await api.saved(text_mode("asthma"))
    await set_text(api.db, api.pid, "asthma\nAND child")

    await api.saved(text_mode("asthma\nAND child"))

    assert await api.text() == "asthma\nAND child"
    rows = await _rows(api.db, api.pid)
    assert [row["query_text"] for row in rows] == ["asthma", "asthma\nAND child"]


async def test_an_older_query_elsewhere_is_no_obstacle(api: _Api) -> None:
    await freeze(api.db, api.pid, text_mode("first"), 1)
    await freeze(api.db, api.pid, text_mode("second"), 2)
    await set_text(api.db, api.pid, "Current:\nsecond\n\nPrevious:\nfirst")
    await api.work_on(text_mode("draft"))

    await api.saved(text_mode("third"))

    assert await api.text() == "Current:\nthird\n\nPrevious:\nfirst"
    read = await api.query()
    assert (read["query_text"], read["strategy_version"]) == ("third", api.strategy)


@pytest.mark.parametrize(
    ("placement", "elsewhere", "after"),
    [
        (None, False, None),
        ("append", False, "old\nAND child\n\nPubMed strategy:\nasthma"),
        ("replace", False, "asthma"),
        (None, True, "asthma\nAND child"),
    ],
    ids=["null", "append", "replace", "other_project"],
)
async def test_a_save_never_completes_an_older_query(
    api: _Api, placement: str | None, elsewhere: bool, after: str | None
) -> None:
    owner = await make_project(api.db) if elsewhere else api.pid
    await freeze(api.db, owner, text_mode("asthma\nAND child"), 1)
    await freeze(api.db, api.pid, text_mode("old"), 2)
    await set_text(api.db, api.pid, "old\nAND child")
    await api.work_on(text_mode("asthma"))
    before = await api.counts()

    response = await api.save(placement=placement)

    if after is None:
        assert _clashes(response, "STRATEGY_TEXT_TYPED") == [
            {"key": _TEXT, "current": "old\nAND child"}
        ]
        assert await api.counts() == before
    else:
        assert response.status_code == 200, response.text
        assert await api.text() == after
        assert (await api.query())["query_text"] == "asthma"


# =================== TWO WRITERS AT ONCE ===================


async def _commit_strategy(
    factory: Factory, pid: UUID, raw: dict[str, Any], row_version: int | None = None
) -> None:
    async with factory() as db:
        await _autosave(db, pid, raw, row_version)


async def _autosave(
    db: AsyncSession, pid: UUID, raw: dict[str, Any], row_version: int | None
) -> None:
    await save_strategy(
        db, project_id=pid, user_id=_ME, row_version=row_version, document=document(raw)
    )


async def _save_in(db: AsyncSession, pid: UUID, base: int = 1, strategy: int = 1) -> None:
    body = ProtocolSearchSave(
        base_version=base, fields=ProtocolFieldsWrite(), strategy_version=strategy
    )
    await save_to_protocol(db, pid, user_id=_ME, body=body)


async def test_two_saves_at_once_make_one_version(
    session_factory: Factory, project_id: UUID
) -> None:
    await _commit_strategy(session_factory, project_id, text_mode("asthma"))

    await committed_project.race(
        session_factory,
        lambda db: _save_in(db, project_id),
        lambda db: _save_in(db, project_id),
    )

    async with session_factory() as db:
        versions = await versions_of(db, project_id)
        assert [version["origin"] for version in versions] == ["baseline", "edit"]
        assert len(await _rows(db, project_id)) == 1


async def test_an_autosave_of_the_strategy_waits(
    session_factory: Factory, project_id: UUID
) -> None:
    await _commit_strategy(session_factory, project_id, text_mode("asthma"))

    await committed_project.race(
        session_factory,
        lambda db: _save_in(db, project_id),
        lambda db: _autosave(db, project_id, text_mode("sepsis"), 1),
    )

    async with session_factory() as db:
        [row] = await _rows(db, project_id)
        assert (row["strategy_version"], row["document"]["query_text"]) == (1, "asthma")
        working = await db.scalar(
            text("SELECT row_version FROM public.search_strategies WHERE project_id = :pid"),
            {"pid": str(project_id)},
        )
    assert working == 2


async def test_a_save_after_an_open_autosave_is_refused(
    session_factory: Factory, project_id: UUID
) -> None:
    await _commit_strategy(session_factory, project_id, text_mode("asthma"))
    refused: list[str] = []

    async def autosave(db: AsyncSession) -> None:
        await db.execute(
            text(
                "UPDATE public.search_strategies SET row_version = row_version + 1, "
                "document = CAST(:document AS jsonb) WHERE project_id = :pid"
            ),
            {"document": json.dumps(text_mode("sepsis")), "pid": str(project_id)},
        )

    async def save(db: AsyncSession) -> None:
        try:
            await _save_in(db, project_id)
        except StrategyChangedError as error:
            refused.append(error.code)

    await committed_project.race(session_factory, autosave, save)

    assert refused == ["STRATEGY_CHANGED"]
    async with session_factory() as db:
        assert await versions_of(db, project_id) == []
        assert await _rows(db, project_id) == []


async def test_a_protocol_autosave_meanwhile_clashes(
    session_factory: Factory, project_id: UUID
) -> None:
    await _commit_strategy(session_factory, project_id, text_mode("asthma"))
    async with session_factory() as db:
        await _save_in(db, project_id)
        await db.commit()
    await _commit_strategy(session_factory, project_id, text_mode("sepsis"), 1)

    async def note(db: AsyncSession) -> None:
        await save_protocol(
            db,
            project_id,
            user_id=_ME,
            base_version=2,
            fields=ProtocolFieldsWrite(search_strategy="A note\nasthma"),
            note=None,
            keep=[],
        )

    with pytest.raises(ProtocolConflictError) as raised:
        await committed_project.race(
            session_factory, note, lambda db: _save_in(db, project_id, base=2, strategy=2)
        )

    assert raised.value.code == "FIELD_CLASH"
    assert raised.value.details == {
        "base_version": 3,
        "clashes": [{"key": _TEXT, "current": "A note\nasthma"}],
    }
    async with session_factory() as db:
        stored = (await read_protocol(db, project_id, can_edit=True)).document.search_strategy
        assert stored == "A note\nasthma"
        assert len(await _rows(db, project_id)) == 1
