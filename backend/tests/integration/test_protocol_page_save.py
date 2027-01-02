"""PATCH /api/v1/projects/{id}/protocol: one save for the page, merged field by field.

The save is a three-way merge of what the caller read (``base_version``), what the
caller sends and what is stored now. A field only the caller changed is written, a
field only somebody else changed is left, and a field both changed to different
values is a clash that refuses the whole save.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.schemas.protocol import ProtocolFieldsWrite
from app.services.protocol_page_service import (
    ProtocolConflictError,
    read_protocol,
    save_protocol,
)
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

session_factory = committed_project.session_factory
project_id = committed_project.project_id

_URL = "/api/v1/projects/{pid}/protocol"


async def _get(db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile) -> dict[str, Any]:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            response = await client.get(_URL.format(pid=pid))
    finally:
        engine_setup.app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _save(
    db: AsyncSession,
    pid: UUID,
    base: int,
    fields: dict[str, Any],
    note: str | None = None,
    profile: UUID = SEED.primary_profile,
    keep: list[dict[str, Any]] | None = None,
) -> Response:
    body: dict[str, Any] = {"base_version": base, "fields": fields}
    if note is not None:
        body["note"] = note
    if keep is not None:
        body["keep"] = keep
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.patch(_URL.format(pid=pid), json=body)
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _column(db: AsyncSession, pid: UUID, column: str) -> Any:
    row = await db.execute(
        text(f"SELECT {column} FROM public.projects WHERE id = :pid"), {"pid": str(pid)}
    )
    return row.scalar_one()


async def _origins(db: AsyncSession, pid: UUID) -> list[str]:
    return [v["origin"] for v in await versions_of(db, pid)]


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["get", "put"])
async def test_the_old_question_route_is_gone(method: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    try:
        async with engine_setup.client_as(str(SEED.primary_profile), db_session) as client:
            response = await client.request(
                method.upper(),
                f"/api/v1/projects/{pid}/ai-context",
                json={"picots_enabled": False} if method == "put" else None,
            )
    finally:
        engine_setup.app.dependency_overrides.clear()

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_an_over_bound_slot_is_422(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    base = (await _get(db_session, pid))["base_version"]

    response = await _save(
        db_session, pid, base, {"picots": {"population": {"description": "x" * 2001}}}
    )

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"]["errors"][0]["loc"] == [
        "body",
        "fields",
        "picots",
        "population",
        "description",
    ]
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_51_inclusion_items_are_422_at_the_field(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    base = (await _get(db_session, pid))["base_version"]

    response = await _save(
        db_session,
        pid,
        base,
        {"picots": {"population": {"inclusion": [f"c{i}" for i in range(51)]}}},
    )

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"]["errors"][0]["loc"] == [
        "body",
        "fields",
        "picots",
        "population",
        "inclusion",
    ]
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_a_save_touching_both_halves_is_one_version_and_one_count(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    before = await _get(db_session, pid)

    response = await _save(
        db_session,
        pid,
        before["base_version"],
        {
            "picots": {"population": {"description": "Adults"}},
            "picots_enabled": False,
            "eligibility_criteria": {"inclusion": ["ICU"]},
            "review_type": "diagnostic",
            "protocol_metadata": {"funding": "CNPq"},
        },
        note="  First pass  ",
    )

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit"]
    assert versions[1]["note"] == "First pass"
    assert versions[1]["author_id"] == SEED.primary_profile
    assert data["revision"] == before["revision"] + 1
    assert data["version"] == 2
    document = data["document"]
    assert document["picots"]["population"]["description"] == "Adults"
    assert document["picots_enabled"] is False
    assert document["eligibility_criteria"]["inclusion"] == ["ICU"]
    assert document["review_type"] == "diagnostic"
    assert document["protocol_metadata"]["funding"] == "CNPq"
    stored = await _get(db_session, pid)
    assert stored["document"] == document
    assert await _column(db_session, pid, "protocol_revision") == before["revision"] + 1


@pytest.mark.asyncio
async def test_a_funding_only_save_leaves_the_counter(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    before = await _get(db_session, pid)

    response = await _save(
        db_session, pid, before["base_version"], {"protocol_metadata": {"funding": "CNPq"}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["revision"] == before["revision"]
    assert await _origins(db_session, pid) == ["baseline", "edit"]


@pytest.mark.asyncio
async def test_an_unchanged_save_answers_200_and_makes_no_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    before = await _get(db_session, pid)

    response = await _save(
        db_session, pid, before["base_version"], {"review_title": "", "review_keywords": []}
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == before
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_two_managers_changing_different_fields_both_win(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    base = (await _get(db_session, pid))["base_version"]

    first = await _save(db_session, pid, base, {"review_title": "A"})
    second = await _save(db_session, pid, base, {"condition_studied": "Sepsis"}, profile=other)

    assert first.status_code == second.status_code == 200, second.text
    document = (await _get(db_session, pid))["document"]
    assert document["review_title"] == "A"
    assert document["condition_studied"] == "Sepsis"
    assert await _origins(db_session, pid) == ["baseline", "edit", "edit"]


@pytest.mark.asyncio
async def test_the_same_field_answers_a_clash_with_the_current_value(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    base = (await _get(db_session, pid))["base_version"]
    await _save(db_session, pid, base, {"review_title": "A"})

    response = await _save(
        db_session,
        pid,
        base,
        {"review_title": "B", "condition_studied": "Sepsis"},
        profile=other,
    )

    assert response.status_code == 409
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "FIELD_CLASH"
    assert body["error"]["details"] == {
        "base_version": 2,
        "clashes": [{"key": "review_title", "current": "A"}],
    }
    assert await _column(db_session, pid, "condition_studied") is None
    assert await _origins(db_session, pid) == ["baseline", "edit"]


async def _whole_document_clash(
    db: AsyncSession,
) -> tuple[UUID, UUID, dict[str, Any], dict[str, Any], Response]:
    """A saves a title and a rationale; B, who read before, sends the whole old document."""
    pid = await make_project(db)
    other = await add_member(db, pid, "manager")
    loaded = await _get(db, pid)
    await _save(
        db, pid, loaded["base_version"], {"review_title": "A", "review_rationale": "Because"}
    )
    whole = {**loaded["document"], "review_title": "B"}
    clash = await _save(db, pid, loaded["base_version"], whole, profile=other)
    return pid, other, loaded, whole, clash


@pytest.mark.asyncio
async def test_a_whole_document_clashes_on_its_own_edit_only(db_session: AsyncSession) -> None:
    _, _, _, _, clash = await _whole_document_clash(db_session)

    assert clash.status_code == 409
    assert clash.json()["error"]["details"]["clashes"] == [{"key": "review_title", "current": "A"}]


@pytest.mark.asyncio
async def test_keep_mine_resends_with_the_original_base_and_the_clashes_seen(
    db_session: AsyncSession,
) -> None:
    pid, other, loaded, whole, clash = await _whole_document_clash(db_session)

    resent = await _save(
        db_session,
        pid,
        loaded["base_version"],
        whole,
        profile=other,
        keep=clash.json()["error"]["details"]["clashes"],
    )

    assert resent.status_code == 200, resent.text
    document = (await _get(db_session, pid))["document"]
    assert document["review_title"] == "B"
    assert document["review_rationale"] == "Because"


@pytest.mark.asyncio
async def test_a_kept_field_clashes_again_when_it_changed_after_the_refusal(
    db_session: AsyncSession,
) -> None:
    pid, other, loaded, whole, clash = await _whole_document_clash(db_session)
    shown = clash.json()["error"]["details"]["clashes"]
    third = await _save(db_session, pid, 2, {"review_title": "C"})
    assert third.status_code == 200, third.text

    resent = await _save(db_session, pid, loaded["base_version"], whole, profile=other, keep=shown)

    assert resent.status_code == 409
    assert resent.json()["error"]["details"]["clashes"] == [{"key": "review_title", "current": "C"}]
    assert await _column(db_session, pid, "review_title") == "C"


@pytest.mark.asyncio
async def test_a_keep_for_a_key_that_does_not_clash_changes_nothing(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)

    response = await _save(
        db_session,
        pid,
        1,
        {"review_title": "Mine"},
        keep=[
            {"key": "condition_studied", "current": "Anything"},
            {"key": "review_title", "current": "Not what is stored"},
        ],
    )

    assert response.status_code == 200, response.text
    assert await _column(db_session, pid, "review_title") == "Mine"
    assert await _column(db_session, pid, "condition_studied") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "keep",
    [
        [{"key": "review_title", "current": "A"}, {"key": "review_title", "current": "B"}],
        [{"key": "no.such.field", "current": "A"}],
        [{"key": f"k{i}", "current": "A"} for i in range(69)],
    ],
    ids=["repeated", "unknown", "too many"],
)
async def test_a_bad_keep_is_422(keep: list[dict[str, Any]], db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    response = await _save(db_session, pid, 1, {"review_title": "X"}, keep=keep)

    assert response.status_code == 422
    assert "no.such.field" not in response.json()["error"]["message"]
    assert await versions_of(db_session, pid) == []
    assert await _column(db_session, pid, "review_title") is None


@pytest.mark.asyncio
async def test_a_clash_beside_an_uncaptured_outside_change_makes_no_version(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, 1, {"review_title": "A"})
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Outside' WHERE id = :pid"),
        {"pid": str(pid)},
    )
    await db_session.flush()

    response = await _save(db_session, pid, 2, {"review_title": "Mine"})

    assert response.status_code == 409
    assert response.json()["error"]["details"]["base_version"] == 3
    assert await _origins(db_session, pid) == ["baseline", "edit"]
    assert await _column(db_session, pid, "review_title") == "Outside"


@pytest.mark.asyncio
async def test_a_list_is_one_field(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    base = (await _get(db_session, pid))["base_version"]
    await _save(db_session, pid, base, {"picots": {"population": {"inclusion": ["adults"]}}})

    response = await _save(
        db_session,
        pid,
        base,
        {"picots": {"population": {"inclusion": ["children"]}}},
        profile=other,
    )

    assert response.status_code == 409
    assert response.json()["error"]["details"]["clashes"] == [
        {"key": "picots.population.inclusion", "current": ["adults"]}
    ]


@pytest.mark.asyncio
async def test_inclusion_and_exclusion_of_one_slot_merge(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    base = (await _get(db_session, pid))["base_version"]
    await _save(db_session, pid, base, {"picots": {"population": {"inclusion": ["adults"]}}})

    response = await _save(
        db_session,
        pid,
        base,
        {"picots": {"population": {"exclusion": ["children"]}}},
        profile=other,
    )

    assert response.status_code == 200, response.text
    population = (await _get(db_session, pid))["document"]["picots"]["population"]
    assert population["inclusion"] == ["adults"]
    assert population["exclusion"] == ["children"]


@pytest.mark.asyncio
async def test_both_choosing_the_same_value_is_not_a_clash(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    base = (await _get(db_session, pid))["base_version"]
    await _save(db_session, pid, base, {"review_title": "Same"})

    response = await _save(db_session, pid, base, {"review_title": "Same"}, profile=other)

    assert response.status_code == 200, response.text
    assert await _origins(db_session, pid) == ["baseline", "edit"]


@pytest.mark.asyncio
async def test_sending_the_whole_document_keeps_the_other_managers_change(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    loaded = await _get(db_session, pid)
    await _save(db_session, pid, loaded["base_version"], {"review_title": "A"})

    whole = {**loaded["document"], "condition_studied": "Sepsis"}
    response = await _save(db_session, pid, loaded["base_version"], whole, profile=other)

    assert response.status_code == 200, response.text
    document = response.json()["data"]["document"]
    assert document["review_title"] == "A"
    assert document["condition_studied"] == "Sepsis"


@pytest.mark.asyncio
async def test_editing_a_field_changed_outside_after_reading_it_saves(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, 1, {"review_title": "A"})
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Outside' WHERE id = :pid"),
        {"pid": str(pid)},
    )
    await db_session.flush()
    page = await _get(db_session, pid)
    assert page["base_version"] == 3

    response = await _save(db_session, pid, page["base_version"], {"review_title": "Mine"})

    assert response.status_code == 200, response.text
    assert (await _origins(db_session, pid))[-2:] == ["external", "edit"]
    assert await _column(db_session, pid, "review_title") == "Mine"


@pytest.mark.asyncio
async def test_an_unknown_base_never_overwrites(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, 1, {"review_title": "A"})

    differing = await _save(db_session, pid, 99, {"review_title": "Z"})
    equal = await _save(db_session, pid, 99, {"review_title": "A"})

    assert differing.status_code == 409
    assert differing.json()["error"]["details"]["clashes"] == [
        {"key": "review_title", "current": "A"}
    ]
    assert equal.status_code == 200, equal.text
    assert await _origins(db_session, pid) == ["baseline", "edit"]
    assert await _column(db_session, pid, "review_title") == "A"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "note", "keep", "path"),
    [
        ({"review_title": "a\x00b"}, None, None, "fields.review_title"),
        (
            {"picots": {"population": {"inclusion": ["ok", "a\x00b"]}}},
            None,
            None,
            "fields.picots.population.inclusion.1",
        ),
        ({"review_title": "fine"}, "a\x00b", None, "note"),
        ({"bad\x00key": "x"}, None, None, "fields.*"),
        (
            {"review_title": "fine"},
            None,
            [{"key": "review_title", "current": ["x", "a\x00b"]}],
            "keep.0.current.1",
        ),
    ],
)
async def test_a_nul_character_is_refused(
    fields: dict[str, Any],
    note: str | None,
    keep: list[dict[str, Any]] | None,
    path: str,
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)

    response = await _save(db_session, pid, 1, fields, note=note, keep=keep)

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert path in error["message"]
    assert "\x00" not in error["message"]
    assert await versions_of(db_session, pid) == []
    assert await _column(db_session, pid, "review_title") is None


@pytest.mark.asyncio
async def test_a_legacy_slot_nobody_touched_keeps_its_bytes(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    legacy = {"prediction_moment": "admission", "prediction_horizon": "30 days"}
    await db_session.execute(
        text(
            "UPDATE public.projects SET picots_config_ai_review = CAST(:p AS jsonb) WHERE id = :pid"
        ),
        {"p": json.dumps({"timing": legacy}), "pid": str(pid)},
    )
    await db_session.flush()
    base = (await _get(db_session, pid))["base_version"]

    response = await _save(
        db_session, pid, base, {"picots": {"population": {"description": "Adults"}}}
    )

    assert response.status_code == 200, response.text
    stored = await _column(db_session, pid, "picots_config_ai_review")
    assert stored["timing"] == legacy
    assert stored["population"]["description"] == "Adults"


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_only_a_manager_saves(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    member = await add_member(db_session, pid, role)

    response = await _save(db_session, pid, 1, {"review_title": "X"}, profile=member)

    assert response.status_code == 403
    assert await versions_of(db_session, pid) == []
    assert await _column(db_session, pid, "review_title") is None


@pytest.mark.asyncio
async def test_an_outsider_and_a_missing_project_both_get_403(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    outsider = await add_member(db_session, await make_project(db_session), "manager")

    foreign = await _save(db_session, pid, 1, {"review_title": "X"}, profile=outsider)
    missing = await _save(db_session, UUID(int=1), 1, {"review_title": "X"}, profile=outsider)

    assert foreign.status_code == missing.status_code == 403
    assert await versions_of(db_session, pid) == []


def _fields(**values: Any) -> ProtocolFieldsWrite:
    return ProtocolFieldsWrite.model_validate(values)


async def _save_in(db: AsyncSession, pid: UUID, base: int, fields: ProtocolFieldsWrite) -> None:
    await save_protocol(
        db, pid, user_id=SEED.primary_profile, base_version=base, fields=fields, note=None, keep=[]
    )


@pytest.mark.asyncio
async def test_concurrent_saves_wait_for_the_lock(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    await committed_project.race(
        session_factory,
        lambda db: _save_in(db, project_id, 1, _fields(review_title="A")),
        lambda db: _save_in(db, project_id, 1, _fields(condition_studied="Sepsis")),
    )

    async with session_factory() as db:
        versions = await versions_of(db, project_id)
        document = (await read_protocol(db, project_id, can_edit=True)).document
    assert [v["number"] for v in versions] == [1, 2, 3]
    assert document.review_title == "A"
    assert document.condition_studied == "Sepsis"


@pytest.mark.asyncio
async def test_concurrent_saves_of_one_field_clash(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    with pytest.raises(ProtocolConflictError) as raised:
        await committed_project.race(
            session_factory,
            lambda db: _save_in(db, project_id, 1, _fields(review_title="A")),
            lambda db: _save_in(db, project_id, 1, _fields(review_title="B")),
        )

    assert raised.value.details == {
        "base_version": 2,
        "clashes": [{"key": "review_title", "current": "A"}],
    }
    async with session_factory() as db:
        assert [v["number"] for v in await versions_of(db, project_id)] == [1, 2]
        assert (await read_protocol(db, project_id, can_edit=True)).document.review_title == "A"


@pytest.mark.asyncio
async def test_planned_ai_use_saves_as_one_version_and_moves_no_counter(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, 1, {"picots": {"population": {"description": "Adults"}}})
    before = await _get(db_session, pid)
    assert before["preview"] is not None

    response = await _save(
        db_session,
        pid,
        before["base_version"],
        {"protocol_metadata": {"planned_ai_use": "Screening, checked by two people."}},
    )

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    stored = data["document"]["protocol_metadata"]["planned_ai_use"]
    assert stored == "Screening, checked by two people."
    assert data["revision"] == before["revision"]
    assert data["preview"] == before["preview"]
    assert data["needs"] == before["needs"]
    versions = await versions_of(db_session, pid)
    assert len(versions) == before["version"] + 1
    assert versions[-1]["changed_fields"] == ["protocol_metadata.planned_ai_use"]


@pytest.mark.asyncio
async def test_a_page_that_does_not_know_the_key_keeps_it(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    first = await _save(db_session, pid, 1, {"protocol_metadata": {"planned_ai_use": "Screening"}})
    assert first.status_code == 200, first.text

    response = await _save(
        db_session,
        pid,
        first.json()["data"]["base_version"],
        {"protocol_metadata": {"funding": "CNPq"}},
    )

    assert response.status_code == 200, response.text
    stored = await _column(db_session, pid, "protocol_metadata")
    assert (stored["planned_ai_use"], stored["funding"]) == ("Screening", "CNPq")


_QUERIES = "protocol_metadata.database_queries"


def _entry(query: str, state: str = "written", base: str = "") -> dict[str, str]:
    return {"query": query, "state": state, "base": base}


def _queries(value: dict[str, Any]) -> dict[str, Any]:
    return {"protocol_metadata": {"database_queries": value}}


async def _store_metadata(db: AsyncSession, pid: UUID, metadata: dict[str, Any]) -> None:
    await db.execute(
        text("UPDATE public.projects SET protocol_metadata = CAST(:m AS jsonb) WHERE id = :pid"),
        {"m": json.dumps(metadata), "pid": str(pid)},
    )
    await db.flush()


@pytest.mark.asyncio
async def test_the_queries_are_saved_and_read_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    sent = {
        "Embase.com": _entry("'asthma':ti", "converted", "1f0c"),
        "__proto__": {"query": "a\nAND b"},
    }

    response = await _save(db_session, pid, 1, _queries(sent))

    assert response.status_code == 200, response.text
    whole = {**sent, "__proto__": _entry("a\nAND b")}
    document = (await _get(db_session, pid))["document"]
    assert document["protocol_metadata"]["database_queries"] == whole
    assert (await _column(db_session, pid, "protocol_metadata"))["database_queries"] == whole
    assert (await versions_of(db_session, pid))[-1]["changed_fields"] == [_QUERIES]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stored",
    [{}, {"database_queries": {"B": {"query": "b", "later": 1}, "A": {"query": " "}, "C": 5}}],
    ids=["missing", "not-canonical"],
)
async def test_a_save_of_another_field_leaves_the_queries_as_stored(
    stored: dict[str, Any], db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _store_metadata(db_session, pid, stored)
    read = await _get(db_session, pid)
    # A page sends back the whole document it read.
    metadata = {**read["document"]["protocol_metadata"], "funding": "CNPq"}

    response = await _save(db_session, pid, read["base_version"], {"protocol_metadata": metadata})

    assert response.status_code == 200, response.text
    column = await _column(db_session, pid, "protocol_metadata")
    assert column["funding"] == "CNPq"
    assert {k: v for k, v in column.items() if k == "database_queries"} == stored
    last = (await versions_of(db_session, pid))[-1]
    assert last["changed_fields"] == ["protocol_metadata.funding"]


@pytest.mark.asyncio
async def test_two_edits_of_the_queries_clash_as_one_value(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await add_member(db_session, pid, "manager")
    theirs, mine = {"Embase": _entry("a")}, {"Scopus": _entry("b", "edited", "1")}
    await _save(db_session, pid, 1, _queries(theirs))

    clash = await _save(db_session, pid, 1, _queries(mine), profile=other)

    assert clash.status_code == 409, clash.text
    shown = clash.json()["error"]["details"]["clashes"]
    assert shown == [{"key": _QUERIES, "current": theirs}]
    column = await _column(db_session, pid, "protocol_metadata")
    assert column["database_queries"] == theirs

    kept = await _save(db_session, pid, 1, _queries(mine), profile=other, keep=shown)

    assert kept.status_code == 200, kept.text
    document = kept.json()["data"]["document"]
    assert document["protocol_metadata"]["database_queries"] == mine


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("value", "place"),
    [
        ({"zzname": {"query": "zztext\x00"}}, None),
        ({"zzname\x00": {"query": "zztext"}}, None),
        ({f"zzname{i}": {"query": "zztext"} for i in range(21)}, []),
        ({"": {"query": "zztext"}}, ["", "[key]"]),
        ({"zzname".ljust(121, "x"): {"query": "zztext"}}, ["zzname".ljust(121, "x"), "[key]"]),
        ({"zzname": {"query": ""}}, ["zzname", "query"]),
        ({"zzname": {"query": "zztext".ljust(50_001)}}, ["zzname", "query"]),
        ({"zzname": {"query": "zztext", "base": "b" * 33}}, ["zzname", "base"]),
        ({"zzname": {"query": "zztext", "state": "zztext"}}, ["zzname", "state"]),
        ({"zzname": {"query": "zztext", "later": "zztext"}}, ["zzname", "later"]),
        ({f"zzname{i}": {"query": "zztext".ljust(40_001)} for i in range(5)}, []),
    ],
    ids=[
        "nul-text",
        "nul-name",
        "entries",
        "no-name",
        "long-name",
        "no-text",
        "long-text",
        "base",
        "state",
    ]
    + ["unknown-key", "all-together"],
)
async def test_refused_queries_are_told_by_their_place_alone(
    value: dict[str, Any], place: list[str] | None, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)

    response = await _save(db_session, pid, 1, _queries(value))

    assert response.status_code == 422, response.text
    assert "zztext" not in response.text
    (error,) = response.json()["error"]["details"]["errors"]
    queries = ["fields", "protocol_metadata", "database_queries"]
    # A NUL is refused before any field is read: the place is in its words, without the name.
    assert error["loc"] == ["body", *([] if place is None else [*queries, *place])]
    assert place is not None or f"{'.'.join(queries)}.*" in error["msg"]
    assert "zz" not in error["msg"]
    assert await versions_of(db_session, pid) == []
