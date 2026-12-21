"""edit_template_draft accepts the additive analysis mapping; old calls behave as before."""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.helpers.template_fixtures import fresh_charms
from tests.integration.mcp.tool_calls import call_tool, error_payload, structured

pytestmark = pytest.mark.asyncio


async def _row(db: AsyncSession, field_id: str):
    return (
        await db.execute(
            text("SELECT analysis_role, measure FROM public.extraction_fields WHERE id = :i"),
            {"i": field_id},
        )
    ).one()


async def _edit(mcp_client, pat, project_id, template_id, ops):
    return await call_tool(
        mcp_client,
        pat,
        "edit_template_draft",
        {"project_id": str(project_id), "template_id": str(template_id), "ops": ops},
    )


async def test_add_question_with_and_without_the_mapping(
    mcp_client, pat_primary_rw, db_session: AsyncSession
) -> None:
    project_id, template_id, schema = await fresh_charms(db_session)
    section = next(et for et in schema["entity_types"] if et.get("fields"))["id"]
    base = {"op": "add_question", "section_id": section, "type": "number"}
    result = await _edit(
        mcp_client,
        pat_primary_rw,
        project_id,
        template_id,
        [
            {**base, "label": "Mapped HR", "analysis_role": "estimate", "measure": " HR "},
            {**base, "label": "Plain HR"},
        ],
    )
    applied = structured(result)["applied"]
    mapped = await _row(db_session, applied[0]["field_id"])
    plain = await _row(db_session, applied[1]["field_id"])
    assert (mapped.analysis_role, mapped.measure) == ("estimate", "HR")
    assert (plain.analysis_role, plain.measure) == (None, None)


async def test_update_question_sets_then_clears_and_old_calls_keep_the_mapping(
    mcp_client, pat_primary_rw, db_session: AsyncSession
) -> None:
    project_id, template_id, schema = await fresh_charms(db_session)
    field_id = next(et for et in schema["entity_types"] if et.get("fields"))["fields"][0]["id"]
    op = {"op": "update_question", "field_id": field_id}

    await _edit(
        mcp_client,
        pat_primary_rw,
        project_id,
        template_id,
        [{**op, "analysis_role": "se", "measure": "SE"}],
    )
    assert tuple(await _row(db_session, field_id)) == ("se", "SE")

    # An update that does not name the keys leaves them alone.
    await _edit(mcp_client, pat_primary_rw, project_id, template_id, [{**op, "description": "d"}])
    assert tuple(await _row(db_session, field_id)) == ("se", "SE")

    await _edit(
        mcp_client,
        pat_primary_rw,
        project_id,
        template_id,
        [{**op, "analysis_role": None, "measure": None}],
    )
    assert tuple(await _row(db_session, field_id)) == (None, None)


async def test_unknown_role_is_refused_and_writes_nothing(
    mcp_client, pat_primary_rw, db_session: AsyncSession
) -> None:
    project_id, template_id, schema = await fresh_charms(db_session)
    field_id = next(et for et in schema["entity_types"] if et.get("fields"))["fields"][0]["id"]
    result = await _edit(
        mcp_client,
        pat_primary_rw,
        project_id,
        template_id,
        [{"op": "update_question", "field_id": field_id, "analysis_role": "pooled"}],
    )
    assert error_payload(result) is not None
    assert tuple(await _row(db_session, field_id)) == (None, None)


async def test_get_template_shows_the_mapping_an_agent_set(
    mcp_client, pat_primary_rw, db_session: AsyncSession
) -> None:
    project_id, template_id, schema = await fresh_charms(db_session)
    section = next(et for et in schema["entity_types"] if et.get("fields"))
    field_id = section["fields"][0]["id"]
    await _edit(
        mcp_client,
        pat_primary_rw,
        project_id,
        template_id,
        [
            {
                "op": "update_question",
                "field_id": field_id,
                "analysis_role": "estimate",
                "measure": "HR",
            }
        ],
    )

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "get_template",
        {"project_id": str(project_id), "template_id": str(template_id), "view": "draft"},
    )

    questions = {
        q["field_id"]: q for sec in structured(result)["sections"] for q in sec["questions"]
    }
    assert (questions[field_id]["analysis_role"], questions[field_id]["measure"]) == (
        "estimate",
        "HR",
    )
    unmapped = next(q for fid, q in questions.items() if fid != field_id)
    assert (unmapped["analysis_role"], unmapped["measure"]) == (None, None)
