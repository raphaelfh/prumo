"""HTTP-layer smoke for the B-7 template-structure endpoints.

The full behavior matrix lives in the service integration tests
(test_template_field_service.py / test_template_section_service.py) and
the direct-coroutine unit tests; this exercises the one thing neither
can — routing + auth + envelope through the real ASGI stack: a field
create lands a row (201) and a foreign-project URL 404s (BOLA).
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import (
    SEED,
    clean_project_clones,
    clone_charms,
    first_entity_type_id,
)


@pytest.mark.asyncio
async def test_create_field_endpoint_persists_row(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    project_id = SEED.secondary_project
    await clean_project_clones(db_session, project_id)
    clone = await clone_charms(db_session, project_id, auth_as_profile)
    et_id = await first_entity_type_id(db_session, clone.project_template_id)

    res = await db_client.post(
        f"/api/v1/projects/{project_id}/templates/{clone.project_template_id}/fields",
        json={
            "entity_type_id": str(et_id),
            "name": "smoke_endpoint_field",
            "label": "Smoke Endpoint Field",
            "field_type": "text",
        },
    )
    assert res.status_code == 201, res.text
    envelope = res.json()
    assert envelope["ok"] is True
    data = envelope["data"]
    assert data["name"] == "smoke_endpoint_field"
    assert data["entity_type_id"] == str(et_id)

    persisted = (
        await db_session.execute(
            text("SELECT 1 FROM public.extraction_fields WHERE id = :id"),
            {"id": data["id"]},
        )
    ).scalar()
    assert persisted == 1

    await db_session.rollback()


@pytest.mark.asyncio
async def test_patch_section_label_only_body_still_valid(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    """B-8 widened the PATCH body (SectionUpdateRequest) — the frontend's
    existing label-only body must stay valid through the real ASGI stack,
    and the response now carries ``entry_label``."""
    project_id = SEED.secondary_project
    await clean_project_clones(db_session, project_id)
    clone = await clone_charms(db_session, project_id, auth_as_profile)
    et_id = await first_entity_type_id(db_session, clone.project_template_id)

    res = await db_client.patch(
        f"/api/v1/projects/{project_id}/templates/{clone.project_template_id}/sections/{et_id}",
        json={"label": "Renamed Via Endpoint"},
    )
    assert res.status_code == 200, res.text
    envelope = res.json()
    assert envelope["ok"] is True
    assert envelope["data"]["label"] == "Renamed Via Endpoint"
    assert "entry_label" in envelope["data"]

    await db_session.rollback()


@pytest.mark.asyncio
async def test_create_field_endpoint_404_for_foreign_project(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    """BOLA: writing a template through another project's URL is 404."""
    await clean_project_clones(db_session, SEED.secondary_project)
    clone = await clone_charms(db_session, SEED.secondary_project, auth_as_profile)
    et_id = await first_entity_type_id(db_session, clone.project_template_id)

    res = await db_client.post(
        f"/api/v1/projects/{SEED.primary_project}/templates/{clone.project_template_id}/fields",
        json={
            "entity_type_id": str(et_id),
            "name": "bola_field",
            "label": "Bola Field",
            "field_type": "text",
        },
    )
    assert res.status_code == 404, res.text

    await db_session.rollback()


async def _setup_section(db_session: AsyncSession, profile_id: UUID) -> tuple[UUID, UUID, UUID]:
    project_id = SEED.secondary_project
    await clean_project_clones(db_session, project_id)
    clone = await clone_charms(db_session, project_id, profile_id)
    et_id = await first_entity_type_id(db_session, clone.project_template_id)
    return project_id, clone.project_template_id, et_id


def _select_field(et_id: UUID, name: str, allowed_values: object) -> dict[str, object]:
    return {
        "entity_type_id": str(et_id),
        "name": name,
        "label": "Select Field",
        "field_type": "select",
        "allowed_values": allowed_values,
    }


@pytest.mark.asyncio
async def test_select_field_rejects_bare_string_options(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    project_id, template_id, et_id = await _setup_section(db_session, auth_as_profile)

    res = await db_client.post(
        f"/api/v1/projects/{project_id}/templates/{template_id}/fields",
        json=_select_field(et_id, "bare_string_options", ["Yes"]),
    )

    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_select_field_accepts_canonical_options(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    project_id, template_id, et_id = await _setup_section(db_session, auth_as_profile)

    res = await db_client.post(
        f"/api/v1/projects/{project_id}/templates/{template_id}/fields",
        json=_select_field(et_id, "canonical_options", [{"value": "y", "label": "Yes"}]),
    )

    assert res.status_code == 201, res.text
    assert res.json()["data"]["allowed_values"] == [{"value": "y", "label": "Yes"}]


@pytest.mark.asyncio
async def test_patch_reads_legacy_options_canonical(
    db_session: AsyncSession,
    db_client: AsyncClient,
    auth_as_profile: UUID,
) -> None:
    project_id, template_id, et_id = await _setup_section(db_session, auth_as_profile)
    created = await db_client.post(
        f"/api/v1/projects/{project_id}/templates/{template_id}/fields",
        json=_select_field(et_id, "legacy_options", [{"value": "y", "label": "Yes"}]),
    )
    assert created.status_code == 201, created.text
    field_id = created.json()["data"]["id"]
    await db_session.execute(
        text(
            'UPDATE public.extraction_fields SET allowed_values = \'["Yes","No"]\'::jsonb '
            "WHERE id = :id"
        ),
        {"id": field_id},
    )

    res = await db_client.patch(
        f"/api/v1/projects/{project_id}/templates/{template_id}/fields/{field_id}",
        json={"label": "Renamed"},
    )

    assert res.status_code == 200, res.text
    assert res.json()["data"]["allowed_values"] == [
        {"value": "Yes", "label": "Yes"},
        {"value": "No", "label": "No"},
    ]


@pytest.mark.asyncio
async def test_a_create_sent_again_finds_what_the_first_one_made(
    db_session: AsyncSession, db_client: AsyncClient, auth_as_profile: UUID
) -> None:
    """The client repeats a create whose answer was lost, with the same ``request_id``."""
    project_id = SEED.secondary_project
    await clean_project_clones(db_session, project_id)
    clone = await clone_charms(db_session, project_id, auth_as_profile)
    et_id = await first_entity_type_id(db_session, clone.project_template_id)
    url = f"/api/v1/projects/{project_id}/templates/{clone.project_template_id}"
    field = {"entity_type_id": str(et_id), "name": "again", "label": "Again", "field_type": "text"}
    section = {"name": "again", "label": "Again", "cardinality": "one"}

    for path, body in (("fields", field), ("sections", section)):
        request = str(uuid4())
        # The name made from the label differs once the list shows the first one.
        sent = [{**body, "request_id": request}, {**body, "name": "again_2", "request_id": request}]
        answers = [await db_client.post(f"{url}/{path}", json=each) for each in sent]
        assert [answer.status_code for answer in answers] == [201, 201], answers[1].text
        first, second = (answer.json()["data"] for answer in answers)
        assert second == first
        assert first["name"] == "again"
        # Another request is another thing.
        other = {**body, "name": "again_3", "request_id": str(uuid4())}
        third = await db_client.post(f"{url}/{path}", json=other)
        assert third.json()["data"]["id"] != first["id"]
