"""update_project_details tool-logic tests (task 9): the in-memory SDK
client, so handler lines register coverage (the ASGI blind spot)."""

from __future__ import annotations

import json

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.mcp.tools import project_details as project_details_tool
from app.services import project_details_service
from app.utils.text_caps import TITLE_CAP
from tests.integration.conftest import SEED
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.mcp.test_mcp_audit import _audit_count
from tests.integration.mcp.tool_calls import call_tool, error_payload, structured

P = SEED.primary_project

_EDITABLE = [
    "condition_studied",
    "description",
    "eligibility_criteria",
    "name",
    "protocol_metadata",
    "review_context",
    "review_keywords",
    "review_rationale",
    "review_title",
    "review_type",
    "search_strategy",
    "study_design",
]


async def _current(db: AsyncSession, *columns: str) -> dict[str, object]:
    cols = ", ".join(columns)
    row = (
        (
            await db.execute(
                text(f"SELECT {cols} FROM public.projects WHERE id = :id"), {"id": str(P)}
            )
        )
        .mappings()
        .one()
    )
    return dict(row)


class _Pg(Exception):
    sqlstate = "40P01"


def _raise_deadlock(*_args: object, **_kwargs: object) -> None:
    raise DBAPIError("UPDATE", {}, _Pg())


async def test_applied_edit_returns_before_after_and_writes_one_row(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "description")

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"description": "New"},
            "expected": {"description": current["description"]},
        },
    )
    body = structured(result)
    assert body == {
        "project_id": str(P),
        "project_name": (await _current(db_session, "name"))["name"],
        "before": {"description": current["description"]},
        "after": {"description": "New"},
        "version": None,
        "note": None,
        "untrusted_content": True,
        "untrusted_fields": ["before{}", "after{}", "project_name"],
    }

    after = await _current(db_session, "description")
    assert after["description"] == "New"

    assert (await _audit_count(db_session, outcome="applied", tool="update_project_details")) == 1
    row = (
        (
            await db_session.execute(
                text(
                    "SELECT before, after, user_id, template_id, error_code "
                    "FROM public.agent_actions WHERE outcome = 'applied' AND tool = 'update_project_details'"
                )
            )
        )
        .mappings()
        .one()
    )
    assert row["before"] == body["before"]
    assert row["after"] == body["after"]
    assert row["user_id"] == SEED.primary_profile
    assert row["template_id"] is None
    assert row["error_code"] is None


async def test_a_protocol_edit_makes_an_agent_version(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "eligibility_criteria")

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {
                "project_id": str(P),
                "fields": {"eligibility_criteria": {"inclusion": ["Adults"]}},
                "expected": {"eligibility_criteria": current["eligibility_criteria"]},
            },
        )
    )

    assert body["version"] == 2
    rows = await versions_of(db_session, P)
    assert [r["origin"] for r in rows] == ["baseline", "agent"]
    assert rows[1]["author_id"] == SEED.primary_profile
    assert rows[1]["agent_connection_id"] == pat_primary_rw.principal.token_id
    assert rows[1]["agent_name"] == "pytest-read_write"


async def test_review_type_change_carries_the_prompt_note(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "review_type")
    new_type = "diagnostic" if current["review_type"] != "diagnostic" else "prognostic"

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {
                "project_id": str(P),
                "fields": {"review_type": new_type},
                "expected": {"review_type": current["review_type"]},
            },
        )
    )
    assert body["note"] == (
        "review_type feeds the AI review question; it affects only runs started after this edit"
    )


@pytest.mark.parametrize(
    "fields",
    [{"picots_config_ai_review": {}}, {"settings": {}}, {"is_active": False}],
    ids=["picots_config_ai_review", "settings", "is_active"],
)
async def test_field_not_editable_lists_the_whitelist(
    mcp_client, pat_primary_rw, db_session: AsyncSession, fields: dict
):
    before_row = await _current(db_session, *["name", "description"])

    field = next(iter(fields))
    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {"project_id": str(P), "fields": fields, "expected": {field: None}},
    )
    error = error_payload(result)
    assert error["code"] == "FIELD_NOT_EDITABLE"
    assert error["editable_fields"] == _EDITABLE
    assert error["field"] == field

    after_row = await _current(db_session, "name", "description")
    assert after_row == before_row

    assert (await _audit_count(db_session, outcome="refused", error_code="FIELD_NOT_EDITABLE")) == 1


@pytest.mark.parametrize(
    ("fields", "field"),
    [
        ({"name": ""}, "name"),
        ({"review_type": "meta"}, "review_type"),
        ({"review_keywords": "x"}, "review_keywords"),
    ],
    ids=["name", "review_type", "review_keywords"],
)
async def test_invalid_argument_names_the_field(
    mcp_client, pat_primary_rw, db_session: AsyncSession, fields: dict, field: str
):
    key = next(iter(fields))
    current = await _current(db_session, key)
    expected = {key: current[key]}

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {"project_id": str(P), "fields": fields, "expected": expected},
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["retryable"] is False
    assert error["field"] == field

    assert (await _audit_count(db_session, outcome="refused", error_code="INVALID_ARGUMENT")) == 1


async def test_expected_must_name_every_changed_key(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {"project_id": str(P), "fields": {"name": "X"}, "expected": {}},
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"] == "expected.name"

    assert (await _audit_count(db_session, outcome="refused", error_code="INVALID_ARGUMENT")) == 1


async def test_empty_fields_is_invalid(mcp_client, pat_primary_rw):
    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {"project_id": str(P), "fields": {}, "expected": {}},
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"] == "fields"


async def test_stale_value_returns_current_and_writes_nothing(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "name")

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"name": "Agent name"},
            "expected": {"name": "not the current name"},
        },
    )
    error = error_payload(result)
    assert error["code"] == "STALE_VALUE"
    assert error["current"] == {"name": current["name"]}
    assert error["project_name"] == current["name"]
    assert error["untrusted_content"] is True
    assert error["untrusted_fields"] == ["current{}", "project_name"]

    after = await _current(db_session, "name")
    assert after["name"] == current["name"]

    assert (await _audit_count(db_session, outcome="refused", error_code="STALE_VALUE")) == 1
    assert (await _audit_count(db_session, outcome="applied")) == 0


async def test_deadlock_maps_to_retry(
    mcp_client, pat_primary_rw, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    current = await _current(db_session, "description")
    monkeypatch.setattr(project_details_service, "update_details", _raise_deadlock)

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"description": "New"},
            "expected": {"description": current["description"]},
        },
    )
    error = error_payload(result)
    assert error["code"] == "RETRY"
    assert error["retryable"] is True

    assert (await _audit_count(db_session, outcome="refused", error_code="RETRY")) == 1


async def test_deadlock_at_the_audit_insert_is_audited_retry(
    mcp_client, pat_primary_rw, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    current = await _current(db_session, "review_title")

    async def _raise(*_args: object, **_kwargs: object) -> None:
        raise DBAPIError("INSERT", {}, _Pg())

    monkeypatch.setattr(project_details_tool, "record_applied_write", _raise)

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"review_title": "New title"},
            "expected": {"review_title": current["review_title"]},
        },
    )
    error = error_payload(result)
    assert error["code"] == "RETRY"

    after = await _current(db_session, "review_title")
    assert after["review_title"] == current["review_title"]
    assert await versions_of(db_session, P) == []

    assert (await _audit_count(db_session, outcome="refused", error_code="RETRY")) == 1
    assert (await _audit_count(db_session, outcome="applied")) == 0


async def test_unexpected_error_is_internal_with_no_row(
    mcp_client, pat_primary_rw, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    current = await _current(db_session, "description")

    def _raise(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(project_details_service, "update_details", _raise)

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"description": "New"},
            "expected": {"description": current["description"]},
        },
    )
    error = error_payload(result)
    assert error["code"] == "INTERNAL_ERROR"

    assert (await _audit_count(db_session, outcome="refused")) == 0


async def test_update_project_details_is_a_non_destructive_write(mcp_client, pat_primary_rw):
    async with mcp_client(pat_primary_rw) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
    t = tools["update_project_details"]
    assert "anthropic/requiresUserInteraction" not in (t.meta or {})
    assert "ask the human" not in t.description
    assert "audited" in t.description
    a = t.annotations
    assert a.destructive_hint is False
    assert a.idempotent_hint is True
    assert a.read_only_hint is False
    assert a.open_world_hint is False
    assert t.title
    assert t.output_schema is not None
    assert set(t.output_schema["properties"]) == {
        "project_id",
        "project_name",
        "before",
        "after",
        "version",
        "note",
        "untrusted_content",
        "untrusted_fields",
    }


async def test_nul_in_a_string_is_invalid_argument_before_any_write(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    """F10 (final review): Postgres text cannot hold U+0000 -- refused as the
    caller's INVALID_ARGUMENT naming the field (and audited), never an
    INTERNAL_ERROR from the UPDATE."""
    current = await _current(db_session, "description")

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"description": "bad\u0000value"},
            "expected": {"description": current["description"]},
        },
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"] == "fields.description"
    assert (await _current(db_session, "description")) == current
    assert (await _audit_count(db_session, outcome="refused", error_code="INVALID_ARGUMENT")) == 1


async def test_null_name_message_has_no_pydantic_prefix(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    # Regression guard: validation_failure (task 1.7) already strips "Value error, ".
    current = await _current(db_session, "name")
    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {"project_id": str(P), "fields": {"name": None}, "expected": {"name": current["name"]}},
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"] == "name"
    assert not error["message"].startswith("Value error,")


@pytest.mark.parametrize(
    ("fields", "expected", "code"),
    [
        ({"settings": {}}, {"settings": None}, "FIELD_NOT_EDITABLE"),
        ({"description": "x"}, {}, "INVALID_ARGUMENT"),
        ({"description": "x"}, {"description": "not the current one"}, "STALE_VALUE"),
    ],
    ids=["field_not_editable", "invalid_argument", "stale_value"],
)
async def test_post_membership_refusals_carry_the_project_name(
    mcp_client, pat_primary_rw, db_session: AsyncSession, fields: dict, expected: dict, code: str
):
    name = (await _current(db_session, "name"))["name"]

    error = error_payload(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {"project_id": str(P), "fields": fields, "expected": expected},
        )
    )
    assert error["code"] == code
    assert error["project_name"] == name
    assert error["untrusted_content"] is True
    assert "project_name" in error["untrusted_fields"]


async def test_renaming_reports_the_new_project_name(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "name")

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {"project_id": str(P), "fields": {"name": "Renamed"}, "expected": current},
        )
    )
    assert body["project_name"] == "Renamed"


async def test_a_long_project_name_is_capped(mcp_client, pat_primary_rw, db_session: AsyncSession):
    long_name = "N" * (TITLE_CAP + 50)
    await db_session.execute(
        text("UPDATE public.projects SET name = :n WHERE id = :id"), {"n": long_name, "id": str(P)}
    )
    current = await _current(db_session, "description")

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {
                "project_id": str(P),
                "fields": {"description": "New"},
                "expected": {"description": current["description"]},
            },
        )
    )
    assert body["project_name"] == long_name[:TITLE_CAP]


async def test_a_legacy_eligibility_echoed_in_expected_applies(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    await db_session.execute(
        text(
            'UPDATE public.projects SET eligibility_criteria = \'{"legacy": "x"}\'::jsonb '
            "WHERE id = :id"
        ),
        {"id": str(P)},
    )
    await db_session.flush()

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {
                "project_id": str(P),
                "fields": {"eligibility_criteria": {"inclusion": ["adults"]}},
                "expected": {"eligibility_criteria": {"legacy": "x"}},
            },
        )
    )

    assert body["before"] == {"eligibility_criteria": {"legacy": "x"}}
    assert body["after"] == {"eligibility_criteria": {"inclusion": ["adults"]}}
    assert (await _audit_count(db_session, outcome="applied", tool="update_project_details")) == 1


async def test_a_malformed_eligibility_in_fields_is_one_audited_invalid_argument(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    current = await _current(db_session, "eligibility_criteria")

    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"eligibility_criteria": {"inclusion": ["x"] * 51}},
            "expected": {"eligibility_criteria": current["eligibility_criteria"]},
        },
    )

    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"].startswith("eligibility_criteria")
    assert (await _audit_count(db_session, outcome="refused", error_code="INVALID_ARGUMENT")) == 1
    assert await _current(db_session, "eligibility_criteria") == current


async def test_the_expected_argument_advertises_the_loose_schema(mcp_client, pat_primary_rw):
    async with mcp_client(pat_primary_rw) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
    props = tools["update_project_details"].input_schema["properties"]
    fields_elig = props["fields"]["properties"]["eligibility_criteria"]
    expected_elig = props["expected"]["properties"]["eligibility_criteria"]
    assert "inclusion" in str(fields_elig)
    assert "inclusion" not in str(expected_elig)


async def test_a_metadata_write_keeps_the_keys_it_leaves_out(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    stored = {"funding": "A", "databases": ["X"], "review_stage": {"searching": "started"}}
    await db_session.execute(
        text("UPDATE public.projects SET protocol_metadata = CAST(:m AS jsonb) WHERE id = :id"),
        {"m": json.dumps(stored), "id": str(P)},
    )
    await db_session.flush()

    body = structured(
        await call_tool(
            mcp_client,
            pat_primary_rw,
            "update_project_details",
            {
                "project_id": str(P),
                "fields": {"protocol_metadata": {"funding": "B"}},
                "expected": {"protocol_metadata": stored},
            },
        )
    )

    merged = {**stored, "funding": "B"}
    assert body["before"] == {"protocol_metadata": stored}
    assert body["after"] == {"protocol_metadata": merged}
    assert (await _current(db_session, "protocol_metadata"))["protocol_metadata"] == merged
    rows = await versions_of(db_session, P)
    assert rows[-1]["origin"] == "agent"
    assert rows[-1]["changed_fields"] == ["protocol_metadata.funding"]


async def test_the_tool_says_what_leaving_a_key_out_means(mcp_client, pat_primary_rw):
    async with mcp_client(pat_primary_rw) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
    description = tools["update_project_details"].description
    assert "a key left out is kept" in description
    assert "not_started clears one" in description
    assert "database_queries is replaced whole" in description
    assert "{} clears it" in description


async def test_planned_ai_use_survives_a_write_that_leaves_it_out(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    async def write(metadata: dict[str, str]) -> dict:
        expected = (await _current(db_session, "protocol_metadata"))["protocol_metadata"]
        return structured(
            await call_tool(
                mcp_client,
                pat_primary_rw,
                "update_project_details",
                {
                    "project_id": str(P),
                    "fields": {"protocol_metadata": metadata},
                    "expected": {"protocol_metadata": expected},
                },
            )
        )

    await write({"planned_ai_use": "Screening"})
    version = (await versions_of(db_session, P))[-1]
    assert version["origin"] == "agent"
    assert version["changed_fields"] == ["protocol_metadata.planned_ai_use"]
    body = await write({"funding": "X"})

    assert body["after"]["protocol_metadata"]["planned_ai_use"] == "Screening"
    stored = (await _current(db_session, "protocol_metadata"))["protocol_metadata"]
    assert (stored["planned_ai_use"], stored["funding"]) == ("Screening", "X")


async def test_a_write_of_the_queries_replaces_the_whole_map(
    mcp_client, pat_primary_rw, db_session: AsyncSession
):
    async def write(metadata: dict[str, object]) -> dict:
        expected = (await _current(db_session, "protocol_metadata"))["protocol_metadata"]
        body = structured(
            await call_tool(
                mcp_client,
                pat_primary_rw,
                "update_project_details",
                {
                    "project_id": str(P),
                    "fields": {"protocol_metadata": metadata},
                    "expected": {"protocol_metadata": expected},
                },
            )
        )
        return body["after"]["protocol_metadata"]

    embase, scopus = {"Embase": {"query": "a"}}, {"Scopus": {"query": "b", "state": "edited"}}
    assert (await write({"database_queries": embase}))["database_queries"] == embase
    version = (await versions_of(db_session, P))[-1]
    assert version["changed_fields"] == ["protocol_metadata.database_queries"]

    assert (await write({"database_queries": scopus}))["database_queries"] == scopus
    assert (await write({"funding": "X"}))["database_queries"] == scopus
    assert (await write({"database_queries": {}}))["database_queries"] == {}


@pytest.mark.parametrize(
    ("entry", "place"),
    [({"query": "zztext", "x": 1}, "x"), ({"query": "zztext\x00"}, "query")],
    ids=["unknown-key", "nul"],
)
async def test_refused_queries_are_one_invalid_argument(
    mcp_client, pat_primary_rw, db_session: AsyncSession, entry: dict[str, object], place: str
):
    expected = (await _current(db_session, "protocol_metadata"))["protocol_metadata"]
    result = await call_tool(
        mcp_client,
        pat_primary_rw,
        "update_project_details",
        {
            "project_id": str(P),
            "fields": {"protocol_metadata": {"database_queries": {"Embase": entry}}},
            "expected": {"protocol_metadata": expected},
        },
    )
    error = error_payload(result)
    assert error["code"] == "INVALID_ARGUMENT"
    assert error["field"].endswith(f"protocol_metadata.database_queries.Embase.{place}")
    assert "Embase" not in error["message"]
    assert "zztext" not in str(error)
