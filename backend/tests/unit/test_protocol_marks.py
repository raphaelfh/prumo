"""The pure rules of the protocol marks: where the marks stand and what counts as a change."""

from __future__ import annotations

from typing import Any

import pytest

from app.models.protocol_mark import ProtocolMark
from app.schemas.protocol import REVIEW_STAGE_PHASES, ProtocolFieldValue
from app.services.protocol_fields import (
    PROTOCOL_FIELDS,
    ProtocolField,
    changed_keys,
    merged_columns,
)
from app.services.protocol_marks import changes_since, standing_of

_VALUES: dict[str, ProtocolFieldValue] = {
    "queries": {"Embase": {"query": "a", "state": "written", "base": ""}},
    "text": "x",
    "list": ["x"],
    "choice": "scoping",
    "bool": True,
    "stage": dict.fromkeys(REVIEW_STAGE_PHASES, "started"),
}


@pytest.mark.parametrize(
    ("kinds", "final_number", "amendment"),
    [
        ((), None, None),
        (("final",), 1, None),
        (("final", "amendment", "amendment"), 3, 2),
        (("final", "withdrawn"), None, None),
        (("final", "withdrawn", "final", "amendment"), 4, 1),
    ],
    ids=["none", "final", "two_amendments", "withdrawn", "marked_again"],
)
def test_the_standing(
    kinds: tuple[str, ...], final_number: int | None, amendment: int | None
) -> None:
    marks = [ProtocolMark(number=index, kind=kind) for index, kind in enumerate(kinds, start=1)]
    marked = {"review_title": "A"}

    result = standing_of(marks, marked)

    assert result.last is (marks[-1] if marks else None)
    assert result.final is (marks[final_number - 1] if final_number else None)
    assert result.amendment == amendment
    assert result.marked == (marked if final_number else None)


def _with(field: ProtocolField) -> dict[str, Any]:
    """A snapshot that differs from the empty one in ``field`` alone."""
    if field.kind == "switch":
        return {"picots_enabled": True}
    return merged_columns({}, {field.key: _VALUES[field.kind]})


@pytest.mark.parametrize(
    ("field", "counts"),
    [
        (field, field.section != "registration" and field.key != "picots_enabled")
        for field in PROTOCOL_FIELDS
    ],
    ids=[field.key for field in PROTOCOL_FIELDS],
)
def test_what_counts_as_a_change(field: ProtocolField, counts: bool) -> None:
    live = _with(field)
    assert changed_keys({}, live) == [field.key]

    assert changes_since({}, live) == ([field.key] if counts else [])


def test_the_changes_are_in_registry_order() -> None:
    live = {"study_design": {"types": ["a", "b"]}, "review_title": "A"}

    assert changes_since({}, live) == ["review_title", "study_design.types"]


def test_the_same_text_in_another_form_is_no_change() -> None:
    marked = {
        "review_title": None,
        "picots_config_ai_review": {"population": "adults"},
        "protocol_metadata": {"rob_plan": "r", "screening_plan": "s"},
    }
    live = {
        "protocol_metadata": {"screening_plan": "s", "rob_plan": "r"},
        "picots_config_ai_review": {"population": {"description": "adults"}},
        "review_title": "",
    }

    assert changes_since(marked, live) == []
