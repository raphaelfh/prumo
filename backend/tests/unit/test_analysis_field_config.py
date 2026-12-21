"""Analysis role and measure ride the field config: diff, schemas, portable, MCP, clone."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.schemas.analysis_roles import ANALYSIS_ROLES
from app.schemas.mcp_template_draft import AddQuestionOp, UpdateQuestionOp
from app.schemas.template_portable import PortableField
from app.schemas.template_structure import (
    TemplateFieldCreateRequest,
    TemplateFieldRead,
    TemplateFieldUpdateRequest,
)
from app.services.template_clone_service import CLONED_FIELD_COLUMNS
from app.services.template_versioning._diff import (
    ATTRIBUTE_TIERS,
    FIELD_ATTRIBUTE_DEFAULTS,
    ChangeTier,
)
from app.services.template_versioning._restore import _FIELD_KEYS

_KEYS = ("analysis_role", "measure")
_OPENAPI = Path(__file__).resolve().parents[3] / "frontend" / "types" / "api" / "openapi.json"


def test_diff_engine_knows_both_attributes_as_semantic() -> None:
    for key in _KEYS:
        assert FIELD_ATTRIBUTE_DEFAULTS[key] is None
        assert ATTRIBUTE_TIERS[key] is ChangeTier.SEMANTIC
        assert key in _FIELD_KEYS  # restore writes them back


def test_clone_copies_both_columns() -> None:
    assert set(_KEYS) <= CLONED_FIELD_COLUMNS


@pytest.mark.parametrize("role", ANALYSIS_ROLES)
def test_update_accepts_every_role(role: str) -> None:
    assert TemplateFieldUpdateRequest(analysis_role=role).analysis_role == role


def test_update_null_clears_and_omitted_stays_unset() -> None:
    cleared = TemplateFieldUpdateRequest(analysis_role=None, measure=None)
    assert cleared.model_dump(exclude_unset=True) == {"analysis_role": None, "measure": None}
    assert TemplateFieldUpdateRequest().model_dump(exclude_unset=True) == {}


def test_update_rejects_unknown_role_and_blank_or_long_measure() -> None:
    with pytest.raises(ValidationError):
        TemplateFieldUpdateRequest(analysis_role="pooled")
    for bad in ("", "   ", "x" * 81):
        with pytest.raises(ValidationError):
            TemplateFieldUpdateRequest(measure=bad)


def test_measure_is_trimmed() -> None:
    assert TemplateFieldUpdateRequest(measure="  c-statistic ").measure == "c-statistic"


def test_create_carries_both_and_defaults_to_none() -> None:
    base = {"entity_type_id": uuid4(), "name": "est", "label": "Est", "field_type": "number"}
    plain = TemplateFieldCreateRequest(**base)
    assert (plain.analysis_role, plain.measure) == (None, None)
    mapped = TemplateFieldCreateRequest(**base, analysis_role="estimate", measure=" HR ")
    assert (mapped.analysis_role, mapped.measure) == ("estimate", "HR")
    with pytest.raises(ValidationError):
        TemplateFieldCreateRequest(**base, analysis_role="bogus")


def test_read_carries_both_and_defaults_to_unmapped() -> None:
    common = {
        "id": uuid4(),
        "entity_type_id": uuid4(),
        "name": "n",
        "label": "N",
        "field_type": "text",
        "is_required": False,
        "sort_order": 0,
        "created_at": datetime.now(UTC),
    }
    read = TemplateFieldRead(**common)
    assert (read.analysis_role, read.measure) == (None, None)
    mapped = TemplateFieldRead(**common, analysis_role="se", measure="SE")
    assert (mapped.analysis_role, mapped.measure) == ("se", "SE")


def test_portable_field_roundtrips_and_omits_unset_keys() -> None:
    plain = PortableField(name="age", label="Age", type="number")
    assert "analysis_role" not in plain.model_dump(exclude_defaults=True, by_alias=True)
    mapped = PortableField(
        name="hr", label="HR", type="number", analysis_role="lower", measure="HR"
    )
    dumped = mapped.model_dump(exclude_defaults=True, by_alias=True)
    assert dumped["analysis_role"] == "lower" and dumped["measure"] == "HR"
    with pytest.raises(ValidationError):
        PortableField(name="hr", label="HR", type="number", analysis_role="x")


def test_mcp_add_and_update_ops_accept_both() -> None:
    section = uuid4()
    add = AddQuestionOp(
        op="add_question",
        section_id=section,
        label="HR",
        type="number",
        analysis_role="estimate",
        measure="hazard ratio",
    )
    assert (add.analysis_role, add.measure) == ("estimate", "hazard ratio")
    old = AddQuestionOp(op="add_question", section_id=section, label="HR", type="number")
    assert (old.analysis_role, old.measure) == (None, None)
    upd = UpdateQuestionOp(op="update_question", field_id=uuid4(), analysis_role=None, measure=None)
    assert upd.model_dump(exclude_unset=True, exclude={"op", "field_id"}) == {
        "analysis_role": None,
        "measure": None,
    }
    with pytest.raises(ValidationError):
        UpdateQuestionOp(op="update_question", field_id=uuid4(), analysis_role="pooled")


def test_generated_api_schema_lists_exactly_the_roles() -> None:
    spec = json.loads(_OPENAPI.read_text())
    for name in ("TemplateFieldRead", "TemplateFieldUpdateRequest", "TemplateFieldCreateRequest"):
        prop = spec["components"]["schemas"][name]["properties"]["analysis_role"]
        enums = [b["enum"] for b in prop.get("anyOf", [prop]) if "enum" in b]
        assert enums and set(enums[0]) == set(ANALYSIS_ROLES), name


def test_mcp_draft_tool_description_names_both() -> None:
    from app.api.mcp.tools.template_draft import _DESCRIPTION

    assert "analysis_role" in _DESCRIPTION and "measure" in _DESCRIPTION
