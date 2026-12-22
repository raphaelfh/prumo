"""The protocol field registry and its pure rules (no database)."""

from __future__ import annotations

from collections import Counter
from typing import Any

import annotated_types
import pytest
from pydantic import ValidationError

from app.schemas.project_protocol import ProtocolMetadata
from app.schemas.protocol import (
    ProtocolDocument,
    ProtocolFieldsWrite,
    ProtocolMetadataRead,
    ProtocolSave,
)
from app.services.protocol_fields import (
    ELIGIBILITY_CHANGE_KEYS,
    PROTOCOL_FIELDS,
    SNAPSHOT_COLUMNS,
    canonical_value,
    changed_keys,
    document_of,
    field_values,
    merged_columns,
    restored_columns,
    submitted_values,
)


def _snap(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "review_title": None,
        "condition_studied": None,
        "review_rationale": None,
        "review_context": None,
        "search_strategy": None,
        "review_type": "interventional",
        "review_keywords": [],
        "picots_config_ai_review": {},
        "eligibility_criteria": {},
        "study_design": {},
        "protocol_metadata": {},
        "picots_enabled": True,
    }
    return {**base, **over}


def test_registry_names_every_leaf_of_the_document_once() -> None:
    keys = [f.key for f in PROTOCOL_FIELDS]
    assert len(keys) == len(set(keys)) == 67
    assert set(keys) == set(field_values(_snap()))
    assert {
        k.removeprefix("protocol_metadata.") for k in keys if k.startswith("protocol_metadata.")
    } == set(ProtocolMetadata.model_fields)
    assert set(ProtocolMetadataRead.model_fields) == set(ProtocolMetadata.model_fields)
    assert set(ProtocolFieldsWrite.model_fields) == set(ProtocolDocument.model_fields)


def test_sections_hold_the_fields_of_the_spec_table() -> None:
    assert Counter(f.section for f in PROTOCOL_FIELDS) == {
        "question": 9,
        "eligibility": 27,
        "searches": 8,
        "methods": 7,
        "registration": 16,
    }


def test_snapshot_columns_and_eligibility_keys() -> None:
    assert len(SNAPSHOT_COLUMNS) == 11
    assert len(ELIGIBILITY_CHANGE_KEYS) == 20
    assert {f.column for f in PROTOCOL_FIELDS} == set(SNAPSHOT_COLUMNS) | {"settings"}
    assert "picots.timing.description" in ELIGIBILITY_CHANGE_KEYS
    assert "eligibility_criteria.notes" not in ELIGIBILITY_CHANGE_KEYS


_SLOT = {"description": "Adults", "inclusion": [], "exclusion": []}


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ({"review_title": None}, {"review_title": ""}),
        ({"picots_config_ai_review": None}, {"picots_config_ai_review": {}}),
        (
            {"picots_config_ai_review": {"population": "Adults"}},
            {"picots_config_ai_review": {"population": _SLOT}},
        ),
        (
            {
                "picots_config_ai_review": {
                    "timing": {"prediction_moment": "admission", "prediction_horizon": ""}
                }
            },
            {"picots_config_ai_review": {"timing": {"description": "admission"}}},
        ),
        (
            {"eligibility_criteria": {}},
            {"eligibility_criteria": {"inclusion": [], "exclusion": None, "notes": ""}},
        ),
        ({"protocol_metadata": {}}, {"protocol_metadata": ProtocolMetadata().model_dump()}),
    ],
)
def test_legacy_and_canonical_shapes_are_equal(
    before: dict[str, Any], after: dict[str, Any]
) -> None:
    assert changed_keys(_snap(**before), _snap(**after)) == []


def test_changed_keys_name_the_field_not_the_column() -> None:
    before = _snap(picots_config_ai_review={"outcomes": {"description": "Mortality"}})
    after = _snap(
        picots_config_ai_review={
            "outcomes": {"description": "Mortality", "exclusion": ["Surrogate"]}
        },
        picots_enabled=False,
    )
    assert changed_keys(before, after) == ["picots.outcomes.exclusion", "picots_enabled"]


def test_submitted_values_hold_only_what_was_sent() -> None:
    fields = ProtocolFieldsWrite.model_validate(
        {
            "picots": {"population": {"inclusion": ["Adults", " "]}},
            "protocol_metadata": {"funding": "CNPq"},
        }
    )
    assert submitted_values(fields) == {
        "picots.population.inclusion": ["Adults"],
        "protocol_metadata.funding": "CNPq",
    }


def test_merging_one_slot_keeps_the_others_as_stored() -> None:
    legacy_timing = {"prediction_moment": "admission", "prediction_horizon": "30 days"}
    snapshot = _snap(
        picots_config_ai_review={"population": "Adults", "timing": legacy_timing},
    )
    columns = merged_columns(snapshot, {"picots.population.inclusion": ["ICU"]})
    assert set(columns) == {"picots_config_ai_review"}
    column = columns["picots_config_ai_review"]
    assert column["population"] == {"description": "Adults", "inclusion": ["ICU"], "exclusion": []}
    assert column["timing"] == legacy_timing


def test_merged_columns_touch_only_named_columns() -> None:
    snapshot = _snap(protocol_metadata={"country": "BR", "funding": "old"})
    columns = merged_columns(snapshot, {"protocol_metadata.funding": "CNPq"})
    assert set(columns) == {"protocol_metadata"}
    assert columns["protocol_metadata"]["funding"] == "CNPq"
    assert columns["protocol_metadata"]["country"] == "BR"


def test_merged_columns_never_hold_the_switch() -> None:
    assert merged_columns(_snap(), {"picots_enabled": False, "review_title": "T"}) == {
        "review_title": "T"
    }


def test_document_accepts_text_over_the_write_bound() -> None:
    document = document_of(_snap(protocol_metadata={"funding": "x" * 5000}))
    assert len(document.protocol_metadata.funding) == 5000


@pytest.mark.parametrize(
    "body",
    [
        {"name": "x"},
        {"review_keywords": None},
        {"review_title": None},
        {"picots": {"population": {"x": 1}}},
        {"protocol_metadata": {"funding": "x" * 2001}},
    ],
)
def test_write_model_refuses(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ProtocolFieldsWrite.model_validate(body)


_SIX = dict.fromkeys(
    ("pilot", "searching", "screening", "extraction", "rob", "synthesis"), "started"
)


def test_partial_review_stage_is_refused() -> None:
    body = {"protocol_metadata": {"review_stage": {"pilot": "started"}}}
    with pytest.raises(ValidationError, match="Send all six review stages."):
        ProtocolFieldsWrite.model_validate(body)


def test_full_review_stage_and_metadata_without_it_are_accepted() -> None:
    full = ProtocolFieldsWrite.model_validate({"protocol_metadata": {"review_stage": _SIX}})
    assert submitted_values(full)["protocol_metadata.review_stage"] == _SIX
    other = ProtocolFieldsWrite.model_validate({"protocol_metadata": {"funding": "x"}})
    assert "protocol_metadata.review_stage" not in submitted_values(other)


@pytest.mark.parametrize(
    ("column", "key", "edit"),
    [
        ("protocol_metadata", "protocol_metadata.funding", "CNPq"),
        ("eligibility_criteria", "eligibility_criteria.notes", "n"),
        ("study_design", "study_design.notes", "n"),
    ],
)
def test_unknown_stored_keys_survive_an_edit(column: str, key: str, edit: str) -> None:
    snapshot = _snap(**{column: {"legacy_key": "keep"}})
    merged = merged_columns(snapshot, {key: edit})[column]
    assert merged["legacy_key"] == "keep"
    assert merged[key.split(".", 1)[1]] == edit


@pytest.mark.parametrize(
    ("column", "key"),
    [
        ("protocol_metadata", "protocol_metadata.funding"),
        ("eligibility_criteria", "eligibility_criteria.notes"),
        ("study_design", "study_design.notes"),
    ],
)
def test_a_non_mapping_column_becomes_a_clean_mapping(column: str, key: str) -> None:
    merged = merged_columns(_snap(**{column: "junk"}), {key: "v"})[column]
    assert isinstance(merged, dict)
    assert merged[key.split(".", 1)[1]] == "v"


def test_explicit_null_review_type_counts_as_submitted() -> None:
    fields = ProtocolFieldsWrite.model_validate({"review_type": None})
    assert submitted_values(fields) == {"review_type": None}


def test_editing_a_leaf_of_a_legacy_timing_keeps_the_other_text() -> None:
    legacy = {"prediction_moment": "admission", "prediction_horizon": "30 days"}
    snapshot = _snap(picots_config_ai_review={"timing": legacy})
    column = merged_columns(snapshot, {"picots.timing.inclusion": ["ICU"]})[
        "picots_config_ai_review"
    ]
    assert column["timing"] == {
        "description": "admission; 30 days",
        "inclusion": ["ICU"],
        "exclusion": [],
    }


def test_a_callers_copy_of_a_value_reads_in_canonical_form() -> None:
    assert canonical_value("picots.population.inclusion", ["adults"]) == ["adults"]
    assert canonical_value("review_title", None) == ""
    assert canonical_value("picots_enabled", False) is False
    assert (
        canonical_value("protocol_metadata.review_stage", {"pilot": "started"})["searching"]
        == "not_started"
    )


def test_keep_can_name_every_field() -> None:
    limits = [
        meta.max_length
        for meta in ProtocolSave.model_fields["keep"].metadata
        if isinstance(meta, annotated_types.MaxLen)
    ]

    assert limits == [len(PROTOCOL_FIELDS)]


def test_restored_columns_are_the_raw_target_of_the_changed_columns() -> None:
    legacy = {"timing": {"prediction_moment": "admission"}}
    current = _snap(review_title="B", picots_enabled=False, picots_config_ai_review={})
    target = _snap(review_title="A", picots_enabled=True, picots_config_ai_review=legacy)

    assert restored_columns(current, target) == {
        "review_title": "A",
        "picots_config_ai_review": legacy,
    }


def test_restored_columns_leave_what_did_not_change_and_never_the_switch() -> None:
    current = _snap(picots_enabled=False)
    target = _snap(picots_enabled=True)

    assert restored_columns(current, target) == {}
    assert restored_columns(target, target) == {}


def test_restored_columns_are_detached_from_the_target() -> None:
    target = _snap(review_keywords=["k"])

    columns = restored_columns(_snap(), target)
    columns["review_keywords"].append("x")

    assert target["review_keywords"] == ["k"]


def test_restored_columns_leave_a_column_an_old_snapshot_does_not_have() -> None:
    target = _snap(review_title="A")
    del target["review_keywords"]

    columns = restored_columns(_snap(review_title="B", review_keywords=["k"]), target)

    assert columns == {"review_title": "A"}
