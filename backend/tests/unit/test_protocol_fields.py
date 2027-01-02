"""The protocol field registry and its pure rules (no database)."""

from __future__ import annotations

import json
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
    assert len(keys) == len(set(keys)) == 69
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
        "searches": 9,
        "methods": 8,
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


_QUERIES = "protocol_metadata.database_queries"
_CONVERTED = {"query": "'asthma':ti,ab", "state": "converted", "base": "1f0c"}


def _written(query: str) -> dict[str, str]:
    return {"query": query, "state": "written", "base": ""}


def test_the_queries_come_right_after_the_search_strategy() -> None:
    keys = [f.key for f in PROTOCOL_FIELDS]
    assert keys[keys.index("search_strategy") + 1] == _QUERIES


@pytest.mark.parametrize(
    ("raw", "value"),
    [
        ({"Embase": _CONVERTED}, {"Embase": _CONVERTED}),
        ({"Embase": {"query": " a\n"}}, {"Embase": _written(" a\n")}),
        ({"Embase": {**_CONVERTED, "later": 1}}, {"Embase": _CONVERTED}),
        ({"Embase": {"query": "a", "state": "tested", "base": 5}}, {"Embase": _written("a")}),
        ({"Embase": {"query": "a", "state": ["edited"]}}, {"Embase": _written("a")}),
        ({"A": {"query": " \n"}, "B": {"query": 5}, "C": {}, "D": "text", "E": None}, {}),
        ({"a.b": {"query": "x"}, "__proto__": {"query": "y"}},)
        + ({"a.b": _written("x"), "__proto__": _written("y")},),
        ([["Embase", "a"]], {}),
        ("text", {}),
        (None, {}),
    ],
    ids=["whole", "defaults", "unknown-key", "bad-state-and-base", "state-not-text", "left-out"]
    + ["names", "list", "text", "missing"],
)
def test_the_queries_read_in_canonical_form(raw: Any, value: dict[str, Any]) -> None:
    assert canonical_value(_QUERIES, raw) == value
    snapshot = _snap(protocol_metadata={"database_queries": raw})
    assert field_values(snapshot)[_QUERIES] == value
    assert document_of(snapshot).protocol_metadata.database_queries == value


def test_the_order_of_the_queries_is_no_change() -> None:
    one, two = {"query": "a"}, {"query": "b"}
    before = _snap(protocol_metadata={"database_queries": {"A": one, "B": two}})
    after = _snap(protocol_metadata={"database_queries": {"B": two, "A": _written("a")}})
    assert changed_keys(before, after) == []


@pytest.mark.parametrize(
    "stored",
    [
        {},
        {"database_queries": None},
        {"database_queries": "text"},
        {"database_queries": {"B": {"query": "b", "later": 1}, "A": {"query": " "}, "C": 5}},
    ],
    ids=["missing", "null", "text", "entries"],
)
def test_an_edit_of_another_field_leaves_the_queries_as_stored(stored: dict[str, Any]) -> None:
    edit = {"protocol_metadata.funding": "CNPq"}
    column = merged_columns(_snap(protocol_metadata=stored), edit)["protocol_metadata"]

    assert {k: v for k, v in column.items() if k == "database_queries"} == stored
    assert json.dumps(column.get("database_queries")) == json.dumps(stored.get("database_queries"))
    assert column["funding"] == "CNPq"


def test_an_edit_of_the_queries_writes_the_whole_map() -> None:
    stored = {"database_queries": {"A": {"query": "a"}, "B": {"query": " "}}}
    edit = {_QUERIES: {"Embase": _CONVERTED}}
    column = merged_columns(_snap(protocol_metadata=stored), edit)["protocol_metadata"]
    assert column["database_queries"] == {"Embase": _CONVERTED}


def test_a_query_sent_in_part_is_filled() -> None:
    body = {"protocol_metadata": {"database_queries": {"LILACS": {"query": "a"}}}}
    fields = ProtocolFieldsWrite.model_validate(body)
    assert submitted_values(fields) == {_QUERIES: {"LILACS": _written("a")}}


def _queries_body(queries: Any) -> dict[str, Any]:
    return {"protocol_metadata": {"database_queries": queries}}


def test_queries_at_every_bound_are_accepted() -> None:
    full = {f"{i:0120}": {"query": "q" * 10_000, "base": "b" * 32} for i in range(20)}
    for queries in ({}, full, {"A": {"query": "q" * 50_000}}):
        ProtocolFieldsWrite.model_validate(_queries_body(queries))


@pytest.mark.parametrize(
    "queries",
    [
        {f"ZZNAME{i}": {"query": "zzquery"} for i in range(21)},
        {"": {"query": "zzquery"}},
        {"ZZNAME".ljust(121, "x"): {"query": "zzquery"}},
        {"ZZNAME": {"query": ""}},
        {"ZZNAME": {"query": "zzquery".ljust(50_001, "q")}},
        {"ZZNAME": {"state": "written"}},
        {"ZZNAME": {"query": "zzquery", "base": "b" * 33}},
        {"ZZNAME": {"query": "zzquery", "state": "zzquery"}},
        {"ZZNAME": {"query": "zzquery", "zzquery": "x"}},
        {"ZZNAME": "zzquery"},
        {f"ZZNAME{i}": {"query": "zzquery".ljust(40_001, "q")} for i in range(5)},
        None,
    ],
    ids=["entries", "no-name", "long-name", "no-text", "long-text", "no-query", "base", "state"]
    + ["unknown-key", "not-an-entry", "all-together", "null"],
)
def test_queries_out_of_bounds_are_refused_without_their_text(queries: Any) -> None:
    with pytest.raises(ValidationError) as refused:
        ProtocolFieldsWrite.model_validate(_queries_body(queries))

    for error in refused.value.errors():
        assert error["loc"][:2] == ("protocol_metadata", "database_queries")
        assert "zz" not in error["msg"].lower()
