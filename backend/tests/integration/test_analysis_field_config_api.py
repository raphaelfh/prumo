"""Analysis role and measure through the real template-versioning paths (0101).

Snapshot (emitted only when set, byte-identical when unmapped), the field PATCH
(manager only, one 404 shape), restore, clone and the portable bundle.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.extraction_snapshot import build_template_version_snapshot
from app.services.template_portable_service import import_portable, to_portable
from app.services.template_versioning import TemplateVersionService
from app.services.template_versioning._diff import diff_snapshots
from app.services.template_versioning._restore import restore_snapshot
from tests.integration.conftest import (
    SEED,
    clean_project_clones,
    clone_charms,
    get_config_draft_marker,
)
from tests.integration.helpers import engine_setup
from tests.integration.helpers.template_fixtures import active_schema, fresh_charms

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

pytestmark = pytest.mark.asyncio

_SET = text(
    "UPDATE public.extraction_fields SET analysis_role = :role, measure = :measure WHERE id = :id"
)


def _fields(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    return [f for et in snapshot["entity_types"] for f in et.get("fields") or []]


async def _first_field(db: AsyncSession, template_id: UUID) -> UUID:
    return (
        await db.execute(
            text(
                "SELECT f.id FROM public.extraction_fields f "
                "JOIN public.extraction_entity_types et ON et.id = f.entity_type_id "
                "WHERE et.project_template_id = :tid ORDER BY f.id LIMIT 1"
            ),
            {"tid": str(template_id)},
        )
    ).scalar_one()


async def _republish(db: AsyncSession, project_id: UUID, template_id: UUID) -> None:
    await TemplateVersionService(db).republish(
        project_id=project_id, project_template_id=template_id, user_id=SEED.primary_profile
    )


async def test_unmapped_snapshot_has_neither_key(db_session: AsyncSession) -> None:
    _, template_id, schema = await fresh_charms(db_session)
    for snapshot in (schema, await build_template_version_snapshot(db_session, template_id)):
        assert _fields(snapshot)
        for field in _fields(snapshot):
            assert "analysis_role" not in field and "measure" not in field


async def test_set_clear_republish_equals_the_baseline_snapshot(db_session: AsyncSession) -> None:
    project_id, template_id, baseline = await fresh_charms(db_session)
    live_baseline = await build_template_version_snapshot(db_session, template_id)
    target = await _first_field(db_session, template_id)

    await db_session.execute(_SET, {"role": "estimate", "measure": "c-statistic", "id": target})
    mapped = await build_template_version_snapshot(db_session, template_id)
    carrying = [f for f in _fields(mapped) if "analysis_role" in f or "measure" in f]
    assert [(f["id"], f["analysis_role"], f["measure"]) for f in carrying] == [
        (str(target), "estimate", "c-statistic")
    ]
    await _republish(db_session, project_id, template_id)
    assert any("analysis_role" in f for f in _fields(await active_schema(db_session, template_id)))

    await db_session.execute(_SET, {"role": None, "measure": None, "id": target})
    assert await build_template_version_snapshot(db_session, template_id) == live_baseline
    await _republish(db_session, project_id, template_id)
    assert await active_schema(db_session, template_id) == baseline


async def test_manager_patches_role_and_it_is_a_draft_edit(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    path = (
        f"/api/v1/projects/{SEED.primary_project}/templates/{SEED.primary_template}"
        f"/fields/{SEED.primary_field}"
    )
    res = await client_as_manager.patch(path, json={"analysis_role": "se", "measure": "  SE  "})
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert (data["analysis_role"], data["measure"]) == ("se", "SE")
    assert await get_config_draft_marker(db_session, SEED.primary_template) is not None
    live = await build_template_version_snapshot(db_session, SEED.primary_template)
    assert [f["id"] for f in _fields(live) if f.get("analysis_role") == "se"] == [
        str(SEED.primary_field)
    ]

    cleared = await client_as_manager.patch(path, json={"analysis_role": None, "measure": None})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["data"]["analysis_role"] is None
    assert cleared.json()["data"]["measure"] is None


async def test_invalid_role_and_measure_are_422(client_as_manager: AsyncClient) -> None:
    path = (
        f"/api/v1/projects/{SEED.primary_project}/templates/{SEED.primary_template}"
        f"/fields/{SEED.primary_field}"
    )
    for body in ({"analysis_role": "pooled"}, {"measure": "   "}, {"measure": "x" * 81}):
        res = await client_as_manager.patch(path, json=body)
        assert res.status_code == 422, (body, res.text)


async def test_reviewer_and_outsider_cannot_set_a_role(
    client_as_reviewer: AsyncClient, client_as_outsider: AsyncClient
) -> None:
    path = (
        f"/api/v1/projects/{SEED.primary_project}/templates/{SEED.primary_template}"
        f"/fields/{SEED.primary_field}"
    )
    for client in (client_as_reviewer, client_as_outsider):
        res = await client.patch(path, json={"analysis_role": "estimate"})
        assert res.status_code == 403, res.text


async def test_foreign_template_and_foreign_field_give_one_404(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    _, foreign_template, _ = await fresh_charms(db_session)
    foreign_field = await _first_field(db_session, foreign_template)
    base = f"/api/v1/projects/{SEED.primary_project}/templates"
    body = {"analysis_role": "estimate"}
    cross_template = await client_as_manager.patch(
        f"{base}/{foreign_template}/fields/{foreign_field}", json=body
    )
    cross_field = await client_as_manager.patch(
        f"{base}/{SEED.primary_template}/fields/{foreign_field}", json=body
    )
    assert cross_template.status_code == cross_field.status_code == 404
    assert cross_template.json()["error"]["code"] == cross_field.json()["error"]["code"]
    assert (
        await db_session.scalar(
            text("select analysis_role from public.extraction_fields where id = :i"),
            {"i": str(foreign_field)},
        )
        is None
    )


async def test_restore_writes_the_role_back_and_clears_it(db_session: AsyncSession) -> None:
    project_id, template_id, baseline = await fresh_charms(db_session)
    target = await _first_field(db_session, template_id)

    # Draft maps a field; restoring the unmapped baseline clears it.
    await db_session.execute(_SET, {"role": "n", "measure": "N", "id": target})
    await restore_snapshot(
        db_session, project_id=project_id, template_id=template_id, snapshot=baseline
    )
    row = (
        await db_session.execute(
            text("select analysis_role, measure from public.extraction_fields where id = :i"),
            {"i": str(target)},
        )
    ).one()
    assert (row.analysis_role, row.measure) == (None, None)

    # A mapped baseline restores the mapping after the draft cleared it.
    await db_session.execute(_SET, {"role": "events", "measure": "events", "id": target})
    await _republish(db_session, project_id, template_id)
    mapped = await active_schema(db_session, template_id)
    await db_session.execute(_SET, {"role": None, "measure": None, "id": target})
    await restore_snapshot(
        db_session, project_id=project_id, template_id=template_id, snapshot=mapped
    )
    row = (
        await db_session.execute(
            text("select analysis_role, measure from public.extraction_fields where id = :i"),
            {"i": str(target)},
        )
    ).one()
    assert (row.analysis_role, row.measure) == ("events", "events")
    rebuilt = await build_template_version_snapshot(db_session, template_id)
    assert diff_snapshots(mapped, rebuilt, fields_with_values=frozenset()).total == 0


async def test_clone_carries_the_mapping(db_session: AsyncSession) -> None:
    project_id = SEED.secondary_project
    await clean_project_clones(db_session, project_id)
    global_field = (
        await db_session.execute(
            text(
                "SELECT f.id, f.name, et.name AS entity FROM public.extraction_fields f "
                "JOIN public.extraction_entity_types et ON et.id = f.entity_type_id "
                "WHERE et.template_id = '000c0000-0000-0000-0000-000000000001' "
                "ORDER BY f.id LIMIT 1"
            )
        )
    ).one()
    await db_session.execute(_SET, {"role": "outcome", "measure": "primary", "id": global_field.id})
    clone = await clone_charms(db_session, project_id, SEED.primary_profile)
    copied = (
        await db_session.execute(
            text(
                "SELECT f.analysis_role, f.measure FROM public.extraction_fields f "
                "JOIN public.extraction_entity_types et ON et.id = f.entity_type_id "
                "WHERE et.project_template_id = :tid AND et.name = :en AND f.name = :fn"
            ),
            {
                "tid": str(clone.project_template_id),
                "en": global_field.entity,
                "fn": global_field.name,
            },
        )
    ).one()
    assert (copied.analysis_role, copied.measure) == ("outcome", "primary")


async def test_portable_bundle_round_trips_the_mapping(db_session: AsyncSession) -> None:
    project_id, template_id, _ = await fresh_charms(db_session)
    target = await _first_field(db_session, template_id)
    await db_session.execute(_SET, {"role": "timepoint", "measure": "follow-up", "id": target})

    exported = await to_portable(db_session, project_id=project_id, template_id=template_id)
    dumped = exported.model_dump(by_alias=True, exclude_defaults=True)
    flat = _portable_fields(dumped["sections"])
    mapped = [f for f in flat if "analysis_role" in f]
    assert [(f["analysis_role"], f["measure"]) for f in mapped] == [("timepoint", "follow-up")]

    imported = await import_portable(
        db_session, project_id=project_id, doc=exported, user_id=SEED.primary_profile
    )
    again = await to_portable(
        db_session, project_id=project_id, template_id=imported.project_template_id
    )
    assert again.model_dump(by_alias=True, exclude_defaults=True) == dumped


def _portable_fields(sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for section in sections:
        out.extend(section.get("fields") or [])
        out.extend(_portable_fields(section.get("sections") or []))
    return out
