"""PATCH /api/v1/projects/{id}/details — gate order, precondition, validation.

The gate order is the contract: a non-member and a missing project both get
the same 404 (no existence oracle), a member who is not a manager gets 403,
and only a manager reaches the service. None of the refused calls may move
the row.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.project_protocol import ProtocolMetadata
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.shared_fixtures import make_project

client_as_manager = engine_setup.client_as_manager
client_as_outsider = engine_setup.client_as_outsider
client_as_reviewer = engine_setup.client_as_reviewer

_URL = "/api/v1/projects/{pid}/details"
_ELEVEN = {
    "name",
    "description",
    "review_type",
    "review_title",
    "condition_studied",
    "review_rationale",
    "search_strategy",
    "eligibility_criteria",
    "study_design",
    "protocol_metadata",
    "review_keywords",
    "review_context",
}


async def _description(db: AsyncSession, pid: UUID = SEED.primary_project) -> Any:
    return (
        await db.execute(
            text("SELECT description FROM public.projects WHERE id = :pid"), {"pid": str(pid)}
        )
    ).scalar_one()


def _body(new: Any, old: Any) -> dict[str, Any]:
    return {"fields": {"description": new}, "expected": {"description": old}}


@pytest.mark.asyncio
async def test_project_details_gate_order(
    db_session: AsyncSession,
    client_as_manager: AsyncClient,
    client_as_reviewer: AsyncClient,
    client_as_outsider: AsyncClient,
) -> None:
    current = await _description(db_session)
    pid = SEED.primary_project

    reviewer = await client_as_reviewer.patch(_URL.format(pid=pid), json=_body("x", current))
    outsider = await client_as_outsider.patch(_URL.format(pid=pid), json=_body("x", current))
    missing = await client_as_manager.patch(_URL.format(pid=uuid4()), json=_body("x", current))

    assert reviewer.status_code == 403, reviewer.text
    assert outsider.status_code == 404, outsider.text
    assert missing.status_code == 404, missing.text
    assert missing.json()["error"] == outsider.json()["error"]
    assert await _description(db_session) == current

    ok = await client_as_manager.patch(_URL.format(pid=pid), json=_body("via api", current))

    assert ok.status_code == 200, ok.text
    data = ok.json()["data"]
    assert data["description"] == "via api"
    assert set(data) == _ELEVEN | {"updated_at"}
    await db_session.rollback()


@pytest.mark.asyncio
async def test_stale_value_is_409_with_current(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    await db_session.execute(
        text("UPDATE public.projects SET description = 'changed by agent' WHERE id = :pid"),
        {"pid": str(SEED.primary_project)},
    )
    await db_session.flush()

    res = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project), json=_body("mine", "stale")
    )

    assert res.status_code == 409, res.text
    error = res.json()["error"]
    assert error["code"] == "STALE_VALUE"
    assert error["details"]["current"] == {"description": "changed by agent"}
    assert await _description(db_session) == "changed by agent"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_unknown_field_is_422(client_as_manager: AsyncClient) -> None:
    res = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project),
        json={
            "fields": {"picots_config_ai_review": {}},
            "expected": {"picots_config_ai_review": {}},
        },
    )

    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_expected_must_cover_fields(client_as_manager: AsyncClient) -> None:
    res = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project), json={"fields": {"name": "a"}, "expected": {}}
    )

    assert res.status_code == 422, res.text


@pytest.mark.asyncio
async def test_route_is_rate_limited(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    # The autouse _isolated_rate_limits fixture reset the limiter before this test.
    current = await _description(db_session)
    url = _URL.format(pid=SEED.primary_project)
    for attempt in range(30):
        res = await client_as_manager.patch(url, json=_body(current, current))
        assert res.status_code == 200, f"request {attempt + 1}: {res.text}"

    limited = await client_as_manager.patch(url, json=_body(current, current))

    assert limited.status_code == 429, limited.text
    await db_session.rollback()


@pytest.mark.asyncio
async def test_malformed_eligibility_in_fields_is_422(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    res = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project),
        json={
            "fields": {"eligibility_criteria": {"inclusion": ["x"], "extra": 1}},
            "expected": {"eligibility_criteria": {}},
        },
    )

    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_legacy_stored_eligibility_echoed_in_expected_is_replaced(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    await db_session.execute(
        text(
            'UPDATE public.projects SET eligibility_criteria = \'{"legacy": "x"}\'::jsonb '
            "WHERE id = :pid"
        ),
        {"pid": str(SEED.primary_project)},
    )
    await db_session.flush()

    res = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project),
        json={
            "fields": {"eligibility_criteria": {"inclusion": ["adults"]}},
            "expected": {"eligibility_criteria": {"legacy": "x"}},
        },
    )

    assert res.status_code == 200, res.text
    assert res.json()["data"]["eligibility_criteria"] == {"inclusion": ["adults"]}
    await db_session.rollback()


# A non-default value for every metadata key, so that a dropped one shows.
_FILLED: dict[str, Any] = {
    "original_language_title": "Titulo",
    "review_question": "Question",
    "is_living_review": True,
    "check_similar": "Checked",
    "additional_outcomes": "Outcomes",
    "study_date_restrictions": "Since 2000",
    "databases": ["MEDLINE", "Embase"],
    "search_date_from": "2000-01-01",
    "search_date_to": "2026-01-01",
    "language_restrictions": "None",
    "database_queries": {"Embase": {"query": "a", "state": "converted", "base": "1"}},
    "other_id_methods": "Citation chasing",
    "unpublished_studies": "Registries",
    "published_search_url": "https://example.org/search",
    "screening_plan": "Two people",
    "data_extraction_plan": "Form",
    "rob_plan": "Tool",
    "data_synthesis_strategy": "Narrative",
    "subgroups": "Age",
    "reporting_bias": "Funnel plot",
    "certainty": "GRADE",
    "planned_ai_use": "Screening, checked by two people",
    "start_date": "2026-01-01",
    "completion_date": "2026-12-01",
    "review_stage": {
        "pilot": "completed",
        "searching": "completed",
        "screening": "started",
        "extraction": "started",
        "rob": "started",
        "synthesis": "started",
    },
    "review_status": "ongoing",
    "publication_plans": "Journal",
    "named_contact": "A Person",
    "named_contact_email": "person@example.org",
    "organisational_affiliation": "Institute",
    "funding": "Grant",
    "conflicts_of_interest": "None declared",
    "country": "Brazil",
    "registration_id": "CRD1",
    "published_protocol_url": "https://example.org/protocol",
    "other_registration_details": "Details",
    "same_author_existing_review": "No",
    "additional_info": "Info",
}


async def _filled_project(db: AsyncSession) -> UUID:
    pid = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET protocol_metadata = CAST(:m AS jsonb) WHERE id = :pid"),
        {"m": json.dumps(_FILLED), "pid": str(pid)},
    )
    await db.flush()
    return pid


async def _metadata(db: AsyncSession, pid: UUID) -> Any:
    return (
        await db.execute(
            text("SELECT protocol_metadata FROM public.projects WHERE id = :pid"),
            {"pid": str(pid)},
        )
    ).scalar_one()


async def _write_metadata(client: AsyncClient, pid: UUID, sent: dict[str, Any]) -> None:
    res = await client.patch(
        _URL.format(pid=pid),
        json={
            "fields": {"protocol_metadata": sent},
            "expected": {"protocol_metadata": _FILLED},
        },
    )
    assert res.status_code == 200, res.text


@pytest.mark.asyncio
async def test_every_metadata_key_left_out_survives_a_details_write(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    assert set(_FILLED) == set(ProtocolMetadata.model_fields)
    pid = await _filled_project(db_session)

    await _write_metadata(client_as_manager, pid, {"funding": "Other grant"})

    assert await _metadata(db_session, pid) == {**_FILLED, "funding": "Other grant"}


@pytest.mark.asyncio
async def test_a_review_phase_is_cleared_by_not_started_and_an_empty_stage_changes_nothing(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await _filled_project(db_session)

    await _write_metadata(client_as_manager, pid, {"review_stage": {}})

    assert await _metadata(db_session, pid) == _FILLED
    assert await versions_of(db_session, pid) == []

    await _write_metadata(client_as_manager, pid, {"review_stage": {"pilot": "not_started"}})

    stage = {**_FILLED["review_stage"], "pilot": "not_started"}
    assert await _metadata(db_session, pid) == {**_FILLED, "review_stage": stage}
    rows = await versions_of(db_session, pid)
    assert [r["number"] for r in rows] == [1, 2]  # the starting point and one version
    assert rows[1]["changed_fields"] == ["protocol_metadata.review_stage"]


@pytest.mark.asyncio
async def test_an_explicit_empty_clears_through_the_details_route(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await _filled_project(db_session)
    empties: dict[str, Any] = {"funding": "", "databases": [], "is_living_review": False}

    await _write_metadata(client_as_manager, pid, empties)

    assert await _metadata(db_session, pid) == {**_FILLED, **empties}
    rows = await versions_of(db_session, pid)
    assert [r["number"] for r in rows] == [1, 2]  # the starting point and one version
    assert sorted(rows[1]["changed_fields"]) == sorted(f"protocol_metadata.{k}" for k in empties)


@pytest.mark.asyncio
async def test_an_empty_metadata_object_changes_nothing(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await _filled_project(db_session)

    await _write_metadata(client_as_manager, pid, {})

    assert await _metadata(db_session, pid) == _FILLED
    assert await versions_of(db_session, pid) == []
