"""The version list, one version with what it changed, and restore.

Restore is a save of an old state: it goes through ``versioned_write`` and
``write_project_columns`` like every other writer, so the counter moves forward at
most once and the switch comes back with the text.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.repositories.project_repository import ProjectRepository
from app.schemas.protocol import ProtocolFieldsWrite
from app.services.project_protocol import write_project_columns
from app.services.protocol_page_service import (
    ProtocolConflictError,
    restore_version,
    save_protocol,
)
from app.services.protocol_version_service import VersionActor, versioned_write
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

session_factory = committed_project.session_factory
project_id = committed_project.project_id

_BASE = "/api/v1/projects/{pid}/protocol"
_PAST_INT = 2147483648
_STAGE = dict.fromkeys(("pilot", "searching", "screening", "extraction", "rob"), "not_started")


async def _request(
    db: AsyncSession,
    method: str,
    path: str,
    *,
    profile: UUID = SEED.primary_profile,
    **kwargs: Any,
) -> Response:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.request(method, f"/api/v1/projects/{path}", **kwargs)
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _read(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    response = await _request(db, "GET", f"{pid}/protocol")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _edit(
    db: AsyncSession, pid: UUID, fields: dict[str, Any], profile: UUID = SEED.primary_profile
) -> dict[str, Any]:
    """A save from the current page; the answer is the page after it."""
    base = (await _read(db, pid))["base_version"]
    response = await _request(
        db,
        "PATCH",
        f"{pid}/protocol",
        profile=profile,
        json={"base_version": base, "fields": fields},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _list(
    db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile, **params: Any
) -> Response:
    return await _request(db, "GET", f"{pid}/protocol/versions", profile=profile, params=params)


async def _page(db: AsyncSession, pid: UUID, **params: Any) -> dict[str, Any]:
    response = await _list(db, pid, **params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _mark(
    db: AsyncSession,
    pid: UUID,
    kind: str,
    profile: UUID = SEED.primary_profile,
    **over: Any,
) -> None:
    page = await _read(db, pid)
    response = await _request(
        db,
        "POST",
        f"{pid}/protocol/marks",
        profile=profile,
        json={
            "kind": kind,
            "base_version": page["base_version"],
            "last_mark": page["marks"]["last"],
            **over,
        },
    )
    assert response.status_code == 200, response.text


async def _restore(
    db: AsyncSession, pid: UUID, number: int, base: int, profile: UUID = SEED.primary_profile
) -> Response:
    return await _request(
        db,
        "POST",
        f"{pid}/protocol/versions/{number}/restore",
        profile=profile,
        json={"base_version": base},
    )


async def _versions(db: AsyncSession, pid: UUID, count: int) -> None:
    """``count`` versions: the starting point and ``count - 1`` edits."""
    for index in range(count - 1):
        await _edit(db, pid, {"review_title": f"T{index}"})


async def _set_column(db: AsyncSession, pid: UUID, column: str, value: Any) -> None:
    await db.execute(
        text(f"UPDATE public.projects SET {column} = CAST(:v AS jsonb) WHERE id = :pid"),
        {"v": json.dumps(value), "pid": str(pid)},
    )
    await db.flush()


async def _column(db: AsyncSession, pid: UUID, column: str) -> Any:
    row = await db.execute(
        text(f"SELECT {column} FROM public.projects WHERE id = :pid"), {"pid": str(pid)}
    )
    return row.scalar_one()


async def _agent_write(db: AsyncSession, pid: UUID, title: str) -> None:
    async def write() -> None:
        project = await ProjectRepository(db).lock_for_update(pid)
        assert project is not None
        await write_project_columns(db, project, columns={"review_title": title})

    await versioned_write(
        db,
        pid,
        actor=VersionActor(
            user_id=SEED.primary_profile,
            origin="agent",
            agent_connection_id=uuid4(),
            agent_name="Claude Desktop",
        ),
        write=write,
    )


def _numbers(page: dict[str, Any]) -> list[int]:
    return [item["number"] for item in page["items"]]


@pytest.mark.asyncio
async def test_the_list_is_newest_first_and_paged(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _versions(db_session, pid, 5)

    first = await _page(db_session, pid, limit=2)
    second = await _page(db_session, pid, limit=2, before=first["next_before"])
    third = await _page(db_session, pid, limit=2, before=second["next_before"])

    assert (_numbers(first), first["next_before"]) == ([5, 4], 4)
    assert (_numbers(second), second["next_before"]) == ([3, 2], 2)
    assert (_numbers(third), third["next_before"]) == ([1], None)
    assert [item["number"] for item in (await _page(db_session, pid))["items"]] == [5, 4, 3, 2, 1]


@pytest.mark.asyncio
async def test_no_versions_yet_is_an_empty_page(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    assert await _page(db_session, pid) == {
        "items": [],
        "next_before": None,
        "screening_began_at": None,
        "marks": [],
    }


@pytest.mark.asyncio
async def test_an_item_says_who_and_how(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _edit(
        db_session, pid, {"review_title": "A", "picots": {"population": {"inclusion": ["x"]}}}
    )
    await _agent_write(db_session, pid, "B")
    name = (
        await db_session.execute(
            text("SELECT full_name FROM public.profiles WHERE id = :id"),
            {"id": str(SEED.primary_profile)},
        )
    ).scalar_one()

    agent, edit, baseline = (await _page(db_session, pid))["items"]

    assert (agent["origin"], agent["agent_name"], agent["author_name"]) == (
        "agent",
        "Claude Desktop",
        name,
    )
    assert agent["agent_connection_id"] is not None
    assert agent["author_is_member"] is True
    assert (edit["origin"], edit["author_id"], edit["author_name"]) == (
        "edit",
        str(SEED.primary_profile),
        name,
    )
    assert edit["author_is_member"] is True
    assert edit["agent_name"] is None
    assert edit["changed_fields"] == ["review_title", "picots.population.inclusion"]
    assert (baseline["protocol_revision"], edit["protocol_revision"]) == (1, 2)
    assert (baseline["origin"], baseline["author_id"], baseline["author_name"]) == (
        "baseline",
        None,
        None,
    )
    assert baseline["author_is_member"] is False
    assert baseline["changed_fields"] == []
    assert baseline["restored_from"] is None
    assert datetime.fromisoformat(edit["created_at"]).tzinfo is not None


@pytest.mark.asyncio
async def test_an_author_who_left_is_still_named(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    await db_session.execute(
        text("UPDATE public.profiles SET full_name = 'Left Manager' WHERE id = :id"),
        {"id": str(other)},
    )
    await _edit(db_session, pid, {"review_title": "A"}, profile=other)
    await db_session.execute(
        text("DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u"),
        {"p": str(pid), "u": str(other)},
    )
    await db_session.flush()

    item = (await _page(db_session, pid))["items"][0]

    assert item["author_id"] == str(other)
    assert item["author_name"] == "Left Manager"
    assert item["author_is_member"] is False


@pytest.mark.asyncio
async def test_the_detail_shows_what_changed(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _edit(db_session, pid, {"picots": {"outcomes": {"exclusion": ["a"]}}})
    await _edit(db_session, pid, {"picots": {"outcomes": {"exclusion": ["a", "b"]}}})

    response = await _request(db_session, "GET", f"{pid}/protocol/versions/3")
    first = await _request(db_session, "GET", f"{pid}/protocol/versions/1")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["version"]["number"] == 3
    assert data["changes"] == [
        {"key": "picots.outcomes.exclusion", "before": ["a"], "after": ["a", "b"]}
    ]
    assert data["document"]["picots"]["outcomes"]["exclusion"] == ["a", "b"]
    assert first.json()["data"]["changes"] == []
    assert first.json()["data"]["version"]["origin"] == "baseline"


@pytest.mark.asyncio
async def test_a_version_of_another_project_is_not_found(db_session: AsyncSession) -> None:
    mine = await make_project(db_session)
    theirs = await make_project(db_session)
    await _versions(db_session, mine, 1)
    await _versions(db_session, theirs, 3)
    assert [v["number"] for v in await versions_of(db_session, theirs)] == [1, 2, 3]
    base = (await _read(db_session, mine))["base_version"]

    foreign_get = await _request(db_session, "GET", f"{mine}/protocol/versions/3")
    nowhere_get = await _request(db_session, "GET", f"{mine}/protocol/versions/99")
    foreign_restore = await _restore(db_session, mine, 3, base)
    nowhere_restore = await _restore(db_session, mine, 99, base)

    assert foreign_get.status_code == nowhere_get.status_code == 404
    assert foreign_restore.status_code == nowhere_restore.status_code == 404
    assert foreign_get.json()["error"] == nowhere_get.json()["error"]
    assert foreign_restore.json()["error"] == nowhere_restore.json()["error"]
    assert await versions_of(db_session, mine) == []


_FIRST: dict[str, Any] = {
    "review_title": "Title one",
    "review_type": "diagnostic",
    "review_keywords": ["k1"],
    "picots": {"population": {"description": "Adults", "inclusion": ["i1"]}},
    "picots_enabled": False,
    "eligibility_criteria": {"inclusion": ["in1"], "notes": "n1"},
    "study_design": {"notes": "design one"},
    "review_context": "Context one",
    "search_strategy": "Query one",
    "protocol_metadata": {
        "review_question": "Question one",
        "databases": ["PubMed"],
        "screening_plan": "Plan one",
        "funding": "CNPq",
        "review_stage": {**_STAGE, "synthesis": "started"},
        "is_living_review": True,
    },
}
_SECOND: dict[str, Any] = {
    "review_title": "Title two",
    "review_type": "prognostic",
    "review_keywords": ["k2"],
    "picots": {"population": {"description": "Children", "inclusion": ["i2"]}},
    "picots_enabled": True,
    "eligibility_criteria": {"inclusion": ["in2"], "notes": "n2"},
    "study_design": {"notes": "design two"},
    "review_context": "Context two",
    "search_strategy": "Query two",
    "protocol_metadata": {
        "review_question": "Question two",
        "databases": ["Embase"],
        "screening_plan": "Plan two",
        "funding": "FAPESP",
        "review_stage": {**_STAGE, "synthesis": "completed"},
        "is_living_review": False,
    },
}


@pytest.mark.asyncio
async def test_restore_brings_back_every_field_and_the_switch(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    second = await _edit(db_session, pid, _FIRST)
    third = await _edit(db_session, pid, _SECOND)
    assert third["document"] != second["document"]
    assert third["document"]["picots_enabled"] is True

    response = await _restore(db_session, pid, 2, third["base_version"])

    assert response.status_code == 200, response.text
    restored = response.json()["data"]
    assert restored["document"] == second["document"]
    assert restored["document"]["picots_enabled"] is False
    assert restored["version"] == 4
    assert restored["revision"] == third["revision"] + 1
    assert restored["can_edit"] is True
    last = (await versions_of(db_session, pid))[-1]
    assert (last["number"], last["origin"], last["restored_from"]) == (4, "restore", 2)
    assert last["author_id"] == SEED.primary_profile
    assert (await _read(db_session, pid))["document"] == second["document"]


@pytest.mark.asyncio
async def test_restore_moves_the_counter_forward_never_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    second = await _edit(db_session, pid, {"picots": {"population": {"description": "A"}}})
    third = await _edit(db_session, pid, {"picots": {"population": {"description": "B"}}})
    assert second["revision"] < third["revision"]

    response = await _restore(db_session, pid, 2, third["base_version"])

    assert response.status_code == 200, response.text
    assert response.json()["data"]["revision"] == third["revision"] + 1
    assert await _column(db_session, pid, "protocol_revision") == third["revision"] + 1


@pytest.mark.asyncio
async def test_restoring_only_funding_leaves_the_counter(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _edit(db_session, pid, {"protocol_metadata": {"funding": "A"}})
    third = await _edit(db_session, pid, {"protocol_metadata": {"funding": "B"}})

    response = await _restore(db_session, pid, 2, third["base_version"])

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["document"]["protocol_metadata"]["funding"] == "A"
    assert data["revision"] == third["revision"]
    assert [v["origin"] for v in await versions_of(db_session, pid)] == [
        "baseline",
        "edit",
        "edit",
        "restore",
    ]


@pytest.mark.asyncio
async def test_restoring_a_version_from_before_the_field_empties_it(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _set_column(db_session, pid, "protocol_metadata", {"funding": "A"})
    # The first save keeps the stored column, which has no such key, as version 1.
    second = await _edit(db_session, pid, {"protocol_metadata": {"planned_ai_use": "Screening"}})

    response = await _restore(db_session, pid, 1, second["base_version"])

    assert response.status_code == 200, response.text
    metadata = response.json()["data"]["document"]["protocol_metadata"]
    assert (metadata["funding"], metadata["planned_ai_use"]) == ("A", "")
    assert await _column(db_session, pid, "protocol_metadata") == {"funding": "A"}
    last = (await versions_of(db_session, pid))[-1]
    assert last["changed_fields"] == ["protocol_metadata.planned_ai_use"]


@pytest.mark.asyncio
async def test_versions_show_the_queries_and_restoring_an_older_one_removes_them(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _set_column(db_session, pid, "protocol_metadata", {"funding": "A"})
    queries = {"Embase": {"query": "a", "state": "converted", "base": "1"}}
    second = await _edit(db_session, pid, {"protocol_metadata": {"database_queries": queries}})
    key = "protocol_metadata.database_queries"

    detail = await _request(db_session, "GET", f"{pid}/protocol/versions/2")
    assert detail.json()["data"]["changes"] == [{"key": key, "before": {}, "after": queries}]

    response = await _restore(db_session, pid, 1, second["base_version"])

    assert response.status_code == 200, response.text
    metadata = response.json()["data"]["document"]["protocol_metadata"]
    assert metadata["database_queries"] == {}
    assert await _column(db_session, pid, "protocol_metadata") == {"funding": "A"}
    back = await _request(db_session, "GET", f"{pid}/protocol/versions/3")
    assert back.json()["data"]["changes"] == [{"key": key, "before": queries, "after": {}}]


@pytest.mark.asyncio
async def test_restore_writes_a_legacy_shape_as_it_was_stored(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    legacy = {
        "population": {"description": "Adults"},
        "timing": {"prediction_moment": "admission", "prediction_horizon": "30 days"},
    }
    await _set_column(db_session, pid, "picots_config_ai_review", legacy)
    first = await _read(db_session, pid)
    assert first["preview"] is not None
    edited = await _edit(db_session, pid, {"picots": {"timing": {"description": "Flat"}}})
    assert edited["preview"] != first["preview"]
    assert await _column(db_session, pid, "picots_config_ai_review") != legacy

    response = await _restore(db_session, pid, 1, edited["base_version"])

    assert response.status_code == 200, response.text
    assert await _column(db_session, pid, "picots_config_ai_review") == legacy
    assert response.json()["data"]["preview"] == first["preview"]


@pytest.mark.asyncio
async def test_restore_brings_back_the_ai_marks(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _agent_write(db_session, pid, "From the agent")
    after_agent = await _read(db_session, pid)
    assert after_agent["ai_fields"] == ["review_title"]
    third = await _edit(db_session, pid, {"review_title": "By a person"})
    assert third["ai_fields"] == []

    response = await _restore(db_session, pid, 2, third["base_version"])

    assert response.status_code == 200, response.text
    assert response.json()["data"]["ai_fields"] == after_agent["ai_fields"]
    assert response.json()["data"]["document"]["review_title"] == "From the agent"


@pytest.mark.asyncio
async def test_restoring_the_current_content_makes_no_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    second = await _edit(db_session, pid, {"review_title": "A"})

    response = await _restore(db_session, pid, 2, second["base_version"])

    assert response.status_code == 200, response.text
    assert response.json()["data"]["document"] == second["document"]
    assert [v["number"] for v in await versions_of(db_session, pid)] == [1, 2]


@pytest.mark.asyncio
async def test_restore_is_refused_when_someone_saved(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _versions(db_session, pid, 3)
    read_at = (await _read(db_session, pid))["base_version"]
    await _edit(db_session, pid, {"review_title": "Somebody else"})

    response = await _restore(db_session, pid, 1, read_at)

    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "STALE_VERSION"
    assert error["details"] == {"base_version": 4, "clashes": []}
    assert await _column(db_session, pid, "review_title") == "Somebody else"
    assert [v["number"] for v in await versions_of(db_session, pid)] == [1, 2, 3, 4]


@pytest.mark.asyncio
async def test_restore_keeps_an_outside_change_first(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _versions(db_session, pid, 2)
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Outside' WHERE id = :pid"),
        {"pid": str(pid)},
    )
    await db_session.flush()
    page = await _read(db_session, pid)
    assert page["base_version"] == 3

    response = await _restore(db_session, pid, 1, page["base_version"])

    assert response.status_code == 200, response.text
    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit", "external", "restore"]
    assert versions[2]["snapshot"]["review_title"] == "Outside"
    assert await _column(db_session, pid, "review_title") is None


@pytest.mark.asyncio
async def test_the_page_says_when_screening_began(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _versions(db_session, pid, 2)
    early = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
    article = await make_screening_article(db_session, pid, title="A")
    await enroll_articles(db_session, pid, [article], by=SEED.primary_profile, enrolled_at=early)
    assert (await _page(db_session, pid))["screening_began_at"] is None
    await set_policy(db_session, pid, title_abstract="one_person", at=early)

    began = (await _page(db_session, pid))["screening_began_at"]

    assert datetime.fromisoformat(began) == early


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_members_read_versions_and_cannot_restore(
    role: str, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _versions(db_session, pid, 2)
    member = await add_member(db_session, pid, role)
    outsider = await add_member(db_session, await make_project(db_session), "manager")

    listed = await _list(db_session, pid, profile=member)
    detail = await _request(db_session, "GET", f"{pid}/protocol/versions/2", profile=member)
    restore = await _restore(db_session, pid, 1, 2, profile=member)

    assert (listed.status_code, detail.status_code, restore.status_code) == (200, 200, 403)
    assert (await _list(db_session, pid, profile=outsider)).status_code == 403
    assert (
        await _request(db_session, "GET", f"{pid}/protocol/versions/2", profile=outsider)
    ).status_code == 403
    assert (await _restore(db_session, pid, 1, 2, profile=outsider)).status_code == 403
    assert [v["origin"] for v in await versions_of(db_session, pid)] == ["baseline", "edit"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params", [{"before": _PAST_INT}, {"before": 0}, {"limit": 0}, {"limit": 101}]
)
async def test_a_bad_page_parameter_is_422(
    params: dict[str, int], db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)

    assert (await _list(db_session, pid, **params)).status_code == 422


@pytest.mark.asyncio
async def test_a_before_past_the_integer_range_is_422(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    assert (await _list(db_session, pid, before=_PAST_INT)).status_code == 422


@pytest.mark.asyncio
async def test_a_number_past_the_integer_range_is_422(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    detail = await _request(db_session, "GET", f"{pid}/protocol/versions/{_PAST_INT}")
    restore = await _restore(db_session, pid, _PAST_INT, 1)
    zero = await _restore(db_session, pid, 0, 1)
    no_base = await _request(
        db_session, "POST", f"{pid}/protocol/versions/1/restore", json={"base_version": 0}
    )

    assert (detail.status_code, restore.status_code, zero.status_code) == (422, 422, 422)
    assert no_base.status_code == 422


def _fields(**values: Any) -> ProtocolFieldsWrite:
    return ProtocolFieldsWrite.model_validate(values)


async def _save_in(db: AsyncSession, pid: UUID, base: int, **values: Any) -> None:
    await save_protocol(
        db,
        pid,
        user_id=SEED.primary_profile,
        base_version=base,
        fields=_fields(**values),
        note=None,
        keep=[],
    )


@pytest.mark.asyncio
async def test_two_restores_at_once_the_second_is_refused(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    async with session_factory() as db:
        await _save_in(db, project_id, 1, review_title="A")
        await db.commit()
        await _save_in(db, project_id, 2, review_title="B")
        await db.commit()

    def restoring(number: int) -> Any:
        return lambda db: restore_version(
            db, project_id, number=number, user_id=SEED.primary_profile, base_version=3
        )

    with pytest.raises(ProtocolConflictError) as raised:
        await committed_project.race(session_factory, restoring(1), restoring(2))

    assert raised.value.code == "STALE_VERSION"
    assert raised.value.details == {"base_version": 4, "clashes": []}
    async with session_factory() as db:
        versions = await versions_of(db, project_id)
    assert [v["number"] for v in versions] == [1, 2, 3, 4]
    assert (versions[-1]["origin"], versions[-1]["restored_from"]) == ("restore", 1)


@contextmanager
def _recorded(db: AsyncSession) -> Iterator[list[str]]:
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        seen.append(statement)

    engine = db.bind.sync_engine  # type: ignore[union-attr]
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


async def _list_statements(db: AsyncSession, pid: UUID) -> list[str]:
    with _recorded(db) as seen:
        assert (await _list(db, pid)).status_code == 200
    return list(seen)


@pytest.mark.asyncio
async def test_listing_versions_issues_the_same_statements_for_any_number_of_authors(
    db_session: AsyncSession,
) -> None:
    few = await make_project(db_session)
    await _versions(db_session, few, 2)
    await _mark(db_session, few, "final")
    many = await make_project(db_session)
    for index in range(5):
        author = await add_member(db_session, many, "manager")
        await _edit(db_session, many, {"review_title": f"T{index}"}, profile=author)
        await _mark(db_session, many, "amendment" if index else "final", profile=author)

    small, large = await _list_statements(db_session, few), await _list_statements(db_session, many)

    assert len(small) == len(large)
    assert not [s for s in small + large if "protocol_versions.snapshot" in s]


@pytest.mark.asyncio
async def test_marks_come_with_the_versions_of_their_page(db_session: AsyncSession) -> None:
    other = await make_project(db_session)
    await _versions(db_session, other, 5)
    await _mark(db_session, other, "final")
    pid = await make_project(db_session)
    await _edit(db_session, pid, {"review_title": "A"})  # versions 1 and 2
    await _mark(db_session, pid, "final")
    await _mark(db_session, pid, "withdrawn")
    await _edit(db_session, pid, {"review_title": "B"})  # 3
    await _mark(db_session, pid, "final")
    await _edit(db_session, pid, {"review_title": "C"})  # 4
    await _mark(db_session, pid, "amendment", reason="Why")
    await _edit(db_session, pid, {"review_title": "D"})  # 5
    await _mark(db_session, pid, "amendment")

    first = await _page(db_session, pid, limit=2)  # both amendments, not their ``final``
    second = await _page(db_session, pid, limit=2, before=first["next_before"])
    third = await _page(db_session, pid, limit=2, before=second["next_before"])

    def steps(page: dict[str, Any]) -> list[tuple[Any, ...]]:
        return [(m["number"], m["kind"], m["amendment"], m["version"]) for m in page["marks"]]

    assert (_numbers(first), _numbers(second), _numbers(third)) == ([5, 4], [3, 2], [1])
    assert steps(first) == [(4, "amendment", 1, 4), (5, "amendment", 2, 5)]
    assert steps(second) == [
        (1, "final", None, 2),
        (2, "withdrawn", None, 2),
        (3, "final", None, 3),
    ]
    assert third["marks"] == []
    assert [m["reason"] for m in first["marks"]] == ["Why", None]
    withdrawn = second["marks"][1]
    assert (withdrawn["open_fields"], withdrawn["screening_begun"]) == ([], False)
    assert "review_type" in second["marks"][0]["open_fields"]
    assert datetime.fromisoformat(withdrawn["created_at"]).tzinfo is not None


@pytest.mark.asyncio
async def test_a_mark_names_its_author_and_says_who_left(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _edit(db_session, pid, {"review_title": "A"})
    # Neither marker wrote a version.
    stays = await add_member(db_session, pid, "manager")
    leaves = await add_member(db_session, pid, "manager")
    for profile, name in ((stays, "Staying Manager"), (leaves, "Left Manager")):
        await db_session.execute(
            text("UPDATE public.profiles SET full_name = :n WHERE id = :id"),
            {"n": name, "id": str(profile)},
        )
    await _mark(db_session, pid, "final", profile=leaves)
    await _mark(db_session, pid, "withdrawn", profile=stays)
    await db_session.execute(
        text("DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u"),
        {"p": str(pid), "u": str(leaves)},
    )
    await db_session.flush()

    marks = (await _page(db_session, pid))["marks"]

    assert [(m["author_name"], m["author_is_member"]) for m in marks] == [
        ("Left Manager", False),
        ("Staying Manager", True),
    ]
