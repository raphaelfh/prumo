"""``GET /projects/{id}/protocol/facts``: the live text or one saved version, for any member."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

client_as_outsider = engine_setup.client_as_outsider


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


async def _save(db: AsyncSession, pid: UUID, fields: dict[str, Any]) -> None:
    page = await _request(db, "GET", f"{pid}/protocol")
    assert page.status_code == 200, page.text
    response = await _request(
        db,
        "PATCH",
        f"{pid}/protocol",
        json={"base_version": page.json()["data"]["base_version"], "fields": fields},
    )
    assert response.status_code == 200, response.text


async def _get(
    db: AsyncSession,
    pid: UUID,
    profile: UUID = SEED.primary_profile,
    **params: Any,
) -> Response:
    return await _request(db, "GET", f"{pid}/protocol/facts", profile=profile, params=params)


async def _facts(db: AsyncSession, pid: UUID, **params: Any) -> dict[str, Any]:
    response = await _get(db, pid, **params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _set_column(db: AsyncSession, pid: UUID, column: str, value: str) -> None:
    """A change made outside the versions."""
    await db.execute(
        text(f"UPDATE public.projects SET {column} = :v WHERE id = :pid"),
        {"v": value, "pid": str(pid)},
    )
    await db.flush()


@pytest.mark.asyncio
async def test_a_project_nobody_wrote_gives_empty_facts(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    facts = await _facts(db_session, pid)

    assert (facts["version"], facts["revision"], facts["final"]) == (None, 1, None)
    assert facts["review_type"] is None
    assert facts["elements"] == []
    assert facts["general"] == {"include": [], "exclude": [], "notes": None}
    assert (facts["criteria_hash"], facts["has_criteria"]) == (None, False)
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_the_latest_version_and_the_live_text_say_the_same(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(
        db_session,
        pid,
        {
            "review_title": "Lactate in sepsis",
            "review_type": "diagnostic",
            "picots": {"population": {"inclusion": ["Adults"]}},
            "protocol_metadata": {"databases": ["PubMed", "Embase"]},
        },
    )

    live = await _facts(db_session, pid)

    assert live == await _facts(db_session, pid, version=2)
    assert live["version"] == 2
    assert live["title"] == "Lactate in sepsis"
    assert live["databases"] == ["PubMed", "Embase"]
    assert live["has_criteria"] is True


@pytest.mark.asyncio
async def test_an_old_version_answers_as_it_stood(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(
        db_session,
        pid,
        {
            "picots": {
                "population": {"inclusion": ["Adults"]},
                "index_models": {"description": "Lactate"},
            }
        },
    )
    await _save(
        db_session,
        pid,
        {
            "review_type": "diagnostic",
            "picots": {"population": {"inclusion": ["Adults over 60"]}},
        },
    )

    start = await _facts(db_session, pid, version=1)
    old = await _facts(db_session, pid, version=2)
    new = await _facts(db_session, pid, version=3)

    assert (start["elements"], start["review_type"]) == ([], None)
    old_elements = {element["key"]: element for element in old["elements"]}
    new_elements = {element["key"]: element for element in new["elements"]}
    assert [c["text"] for c in old_elements["population"]["include"]] == ["Adults"]
    assert [c["text"] for c in new_elements["population"]["include"]] == ["Adults over 60"]
    assert (old["review_type"], new["review_type"]) == (None, "diagnostic")
    assert old_elements["index_models"]["label"] == "Intervention"
    assert new_elements["index_models"]["label"] == "Index test"
    assert old["version"] == 2
    assert old["revision"] == (await versions_of(db_session, pid))[1]["protocol_revision"]
    assert old["criteria_hash"] != new["criteria_hash"]


@pytest.mark.asyncio
async def test_a_change_outside_the_versions_keeps_the_latest_number(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _set_column(db_session, pid, "review_title", "B")

    live = await _facts(db_session, pid)

    assert (live["title"], live["version"]) == ("B", 2)
    assert (await _facts(db_session, pid, version=2))["title"] == "A"
    assert len(await versions_of(db_session, pid)) == 2


@pytest.mark.asyncio
async def test_a_type_set_outside_the_versions_counts_as_chosen(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _set_column(db_session, pid, "review_type", "predictive_model")
    await _set_column(db_session, pid, "review_type", "other")

    assert (await _facts(db_session, pid))["review_type"] == "other"
    assert (await _facts(db_session, pid, version=2))["review_type"] is None


@pytest.mark.asyncio
async def test_a_version_counts_its_own_choice_of_type(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_type": "other"})

    assert (await _facts(db_session, pid, version=2))["review_type"] == "other"
    assert (await _facts(db_session, pid, version=1))["review_type"] is None


@pytest.mark.asyncio
async def test_an_unknown_and_a_foreign_version_are_404_alike(db_session: AsyncSession) -> None:
    longer = await make_project(db_session)
    await _save(db_session, longer, {"review_title": "A"})
    await _save(db_session, longer, {"review_title": "B"})
    shorter = await make_project(db_session)
    await _save(db_session, shorter, {"review_title": "C"})

    foreign = await _get(db_session, shorter, version=3)
    nowhere = await _get(db_session, shorter, version=99)

    assert foreign.status_code == nowhere.status_code == 404
    assert foreign.json()["error"]["code"] == "NOT_FOUND"
    assert foreign.json()["error"] == nowhere.json()["error"]


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["0", "-1", "2147483648", "final", "x"])
async def test_a_version_that_is_no_number_is_422(version: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    response = await _get(db_session, pid, version=version)

    assert response.status_code == 422, response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["manager", "reviewer", "consensus", "viewer"])
async def test_every_member_reads(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    member = await add_member(db_session, pid, role)

    response = await _get(db_session, pid, profile=member)

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_an_outsider_gets_403_and_no_data(
    db_session: AsyncSession, client_as_outsider: AsyncClient
) -> None:
    pid = await make_project(db_session)
    url = f"/api/v1/projects/{pid}/protocol/facts"

    responses = [
        await client_as_outsider.get(url),
        await client_as_outsider.get(url, params={"version": 1}),
        await client_as_outsider.get(f"/api/v1/projects/{uuid4()}/protocol/facts"),
    ]

    assert [response.status_code for response in responses] == [403, 403, 403]
    assert not any("criteria_hash" in response.text for response in responses)
    first, *rest = [response.json()["error"] for response in responses]
    assert rest == [first, first]
