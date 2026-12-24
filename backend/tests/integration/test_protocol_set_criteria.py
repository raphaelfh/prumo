"""``POST /projects/{id}/protocol/criteria``: another module writes the first general criteria."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.error_handler import AppError
from app.schemas.protocol_facts import ProtocolCriteriaWrite
from app.services.protocol_facts_service import protocol_facts, set_criteria
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

client_as_outsider = engine_setup.client_as_outsider
session_factory = committed_project.session_factory
project_id = committed_project.project_id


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


async def _post(
    db: AsyncSession, pid: UUID, body: dict[str, Any], profile: UUID = SEED.primary_profile
) -> Response:
    return await _request(db, "POST", f"{pid}/protocol/criteria", profile=profile, json=body)


async def _data(db: AsyncSession, path: str) -> dict[str, Any]:
    response = await _request(db, "GET", path)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _texts(criteria: list[dict[str, str]]) -> list[str]:
    return [criterion["text"] for criterion in criteria]


async def _set_json_column(db: AsyncSession, pid: UUID, column: str, value: Any) -> None:
    """A change made outside the versions."""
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


@pytest.mark.asyncio
async def test_the_first_criteria_make_one_version_and_come_back_as_facts(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    before = await _data(db_session, f"{pid}/protocol/facts")

    response = await _post(db_session, pid, {"include": ["Adults"], "exclude": ["Animal studies"]})

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert _texts(data["general"]["include"]) == ["Adults"]
    assert _texts(data["general"]["exclude"]) == ["Animal studies"]
    assert data["has_criteria"] is True
    assert (data["version"], data["revision"]) == (2, before["revision"] + 1)
    assert data == await _data(db_session, f"{pid}/protocol/facts")
    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit"]
    assert versions[1]["changed_fields"] == [
        "eligibility_criteria.inclusion",
        "eligibility_criteria.exclusion",
    ]
    assert versions[1]["author_id"] == SEED.primary_profile


@pytest.mark.asyncio
async def test_notes_and_the_rest_of_the_protocol_stay(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    page = await _data(db_session, f"{pid}/protocol")
    saved = await _request(
        db_session,
        "PATCH",
        f"{pid}/protocol",
        json={
            "base_version": page["base_version"],
            "fields": {
                "review_title": "T",
                "eligibility_criteria": {"notes": "Ask Ana"},
                "picots": {"population": {"description": "Adults"}},
            },
        },
    )
    assert saved.status_code == 200, saved.text

    response = await _post(db_session, pid, {"include": ["ICU"]})

    assert response.status_code == 200, response.text
    facts = response.json()["data"]
    assert _texts(facts["general"]["include"]) == ["ICU"]
    assert facts["general"]["notes"] == "Ask Ana"
    assert facts["elements"][0]["description"] == "Adults"
    assert facts["title"] == "T"
    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit", "edit"]
    assert versions[-1]["changed_fields"] == ["eligibility_criteria.inclusion"]


@pytest.mark.asyncio
async def test_what_is_stored_beside_the_criteria_stays(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    beside = {"legacy": {"a": 1}, "notes": "Ask Ana"}
    await _set_json_column(db_session, pid, "eligibility_criteria", beside)

    response = await _post(db_session, pid, {"include": ["Adults"]})

    assert response.status_code == 200, response.text
    stored = await _column(db_session, pid, "eligibility_criteria")
    assert stored["inclusion"] == ["Adults"]
    assert {key: stored.get(key) for key in beside} == beside


_HAS = [
    ("eligibility_criteria", {"inclusion": ["Adults"]}),
    ("eligibility_criteria", {"exclusion": ["Animals"]}),
    ("picots_config_ai_review", {"outcomes": {"inclusion": ["Mortality"]}}),
    (
        "picots_config_ai_review",
        {
            "timing": {
                "prediction_moment": {"exclusion": ["Late"]},
                "prediction_horizon": "",
            }
        },
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("column", "value"), _HAS)
async def test_a_protocol_with_criteria_is_refused(
    column: str, value: Any, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _set_json_column(db_session, pid, column, value)

    response = await _post(db_session, pid, {"include": ["Adults"]})

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "PROTOCOL_HAS_CRITERIA"
    assert await versions_of(db_session, pid) == []
    assert await _column(db_session, pid, column) == value


_HAS_NOT = [
    ("eligibility_criteria", {"inclusion": ["  "], "exclusion": None, "notes": "Ask Ana"}),
    ("eligibility_criteria", ["junk"]),
    (
        "picots_config_ai_review",
        {"population": {"description": "Adults"}, "timing": "at admission"},
    ),
    ("study_design", {"types": ["RCT"], "notes": ""}),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("column", "value"), _HAS_NOT)
async def test_other_text_is_no_criterion(
    column: str, value: Any, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _set_json_column(db_session, pid, column, value)

    response = await _post(db_session, pid, {"include": ["Adults"]})

    assert response.status_code == 200, response.text
    if column == "eligibility_criteria" and "notes" in value:
        assert (await _column(db_session, pid, column))["notes"] == value["notes"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "said"),
    [
        ({}, "at least one criterion"),
        ({"include": ["  "], "exclude": ["\t"]}, "at least one criterion"),
        ({"include": [f"c{i}" for i in range(51)]}, "include"),
        ({"exclude": ["x" * 501]}, "exclude"),
        ({"include": ["Adults"], "notes": "x"}, "notes"),
        ({"include": ["ok", "a\x00b"]}, "include.1"),
    ],
)
async def test_a_bad_body_is_422_and_writes_nothing(
    body: dict[str, Any], said: str, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)

    response = await _post(db_session, pid, body)

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert said in error["message"]
    assert "\x00" not in error["message"]
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_only_a_manager_writes(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    member = await add_member(db_session, pid, role)

    response = await _post(db_session, pid, {"include": ["Adults"]}, profile=member)

    assert response.status_code == 403, response.text
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_an_outsider_and_a_missing_project_get_403(
    db_session: AsyncSession, client_as_outsider: AsyncClient
) -> None:
    pid = await make_project(db_session)

    responses = [
        await client_as_outsider.post(
            f"/api/v1/projects/{project}/protocol/criteria", json={"include": ["Adults"]}
        )
        for project in (pid, uuid4())
    ]

    assert [response.status_code for response in responses] == [403, 403]
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_two_at_once_make_one_version(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    async def first(db: AsyncSession) -> None:
        await set_criteria(
            db, project_id, ProtocolCriteriaWrite(include=["A"]), user_id=SEED.primary_profile
        )

    async def second(db: AsyncSession) -> None:
        with pytest.raises(AppError) as raised:
            await set_criteria(
                db, project_id, ProtocolCriteriaWrite(include=["B"]), user_id=SEED.primary_profile
            )
        assert (raised.value.code, raised.value.status_code) == ("PROTOCOL_HAS_CRITERIA", 409)

    await committed_project.race(session_factory, first, second)

    async with session_factory() as db:
        versions = await versions_of(db, project_id)
        facts = await protocol_facts(db, project_id)
    assert [v["origin"] for v in versions] == ["baseline", "edit"]
    assert [criterion.text for criterion in facts.general.include] == ["A"]
