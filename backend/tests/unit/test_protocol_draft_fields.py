"""What an AI draft asks the model for, and what of the reply it keeps."""

from __future__ import annotations

from collections import Counter
from typing import Any

import pytest
from pydantic import BaseModel

from app.services.protocol_draft_fields import (
    DraftSource,
    SkippedField,
    accepted_values,
    drafted_fields,
    output_model,
    source_of,
)
from app.services.protocol_fields import DRAFT_RULES, PROTOCOL_FIELDS

HINTS = {f.key: f"Hint for {f.key}." for f in PROTOCOL_FIELDS}

QUOTE_KEYS = {
    f"protocol_metadata.{name}"
    for name in (
        "search_date_from",
        "search_date_to",
        "start_date",
        "completion_date",
        "review_status",
        "named_contact",
        "named_contact_email",
        "organisational_affiliation",
        "funding",
        "registration_id",
        "published_search_url",
        "conflicts_of_interest",
        "country",
        "published_protocol_url",
        "other_registration_details",
        "same_author_existing_review",
    )
}


def _names(model: type[BaseModel]) -> set[str]:
    return {name.replace("__", ".") for name in model.model_json_schema()["properties"]}


def _accept(
    reply: dict[str, Any], *, text: str = "q", source: DraftSource = "idea"
) -> tuple[dict[str, Any], list[SkippedField]]:
    wire = {key.replace(".", "__"): value for key, value in reply.items()}
    return accepted_values(source, text, output_model(source, HINTS).model_validate(wire))


def test_every_registry_field_has_a_draft_rule() -> None:
    assert set(DRAFT_RULES) == {f.key for f in PROTOCOL_FIELDS}
    assert Counter(DRAFT_RULES.values()) == {"idea": 24, "paste": 24, "quote": 16, "never": 5}


def test_a_question_has_no_place_for_a_fact_about_the_review() -> None:
    assert not QUOTE_KEYS & _names(output_model("idea", HINTS))
    assert _names(output_model("protocol", HINTS)) >= QUOTE_KEYS


def test_the_fields_no_draft_fills_are_in_neither_schema() -> None:
    never = {
        "picots_enabled",
        "protocol_metadata.is_living_review",
        "protocol_metadata.review_stage",
        "protocol_metadata.planned_ai_use",
        "protocol_metadata.database_queries",
    }
    assert _names(output_model("protocol", HINTS)) == {f.key for f in PROTOCOL_FIELDS} - never


def test_a_question_drafts_no_rationale_no_method_and_no_literature() -> None:
    assert {f.section for f in drafted_fields("idea")} == {"question", "eligibility"}
    assert not {
        "review_rationale",
        "protocol_metadata.check_similar",
        "eligibility_criteria.inclusion",
    } & {f.key for f in drafted_fields("idea")}


@pytest.mark.parametrize(("n", "source"), [(1, "idea"), (999, "idea"), (1000, "protocol")])
def test_the_length_decides_the_source(n: int, source: str) -> None:
    assert source_of("a" * n) == source


def test_the_schema_has_no_place_for_a_forbidden_field() -> None:
    model = output_model("idea", HINTS)
    assert "protocol_metadata__funding" not in model.model_json_schema()["properties"]
    out = model.model_validate({"protocol_metadata__funding": "Invented Fund", "review_title": "T"})
    assert accepted_values("idea", "q", out)[0] == {"review_title": "T"}


def test_each_property_carries_its_hint_and_no_length_bound() -> None:
    properties = output_model("protocol", HINTS).model_json_schema()["properties"]
    assert properties["review_title"]["description"] == "Hint for review_title."
    assert "maxLength" not in str(properties) and "maxItems" not in str(properties)


def test_a_missing_hint_is_an_error() -> None:
    with pytest.raises(KeyError):
        output_model("idea", {})


def test_an_empty_reply_is_valid_and_fills_nothing() -> None:
    assert accepted_values("idea", "q", output_model("idea", HINTS)()) == ({}, [])


def test_a_value_over_its_limit_is_left_out_and_named_and_the_rest_stays() -> None:
    values, skipped = _accept(
        {"picots.population.description": "a" * 2001, "review_title": " Title "}
    )
    assert values == {"review_title": "Title"}
    assert skipped == [SkippedField("picots.population.description", "too_long")]


def test_one_long_criterion_leaves_out_the_whole_list() -> None:
    values, skipped = _accept(
        {"picots.population.inclusion": ["a" * 10, "b" * 501]},
    )
    assert values == {}
    assert skipped == [SkippedField("picots.population.inclusion", "too_long")]


def test_blank_and_repeated_items_go_and_lines_are_folded() -> None:
    values, skipped = _accept(
        {"picots.population.inclusion": [" Adults ", "", "adults", "Aged 18\nor older"]}
    )
    assert values == {"picots.population.inclusion": ["Adults", "Aged 18 or older"]}
    assert skipped == []


def test_a_text_keeps_its_line_breaks() -> None:
    values, _ = _accept({"picots.population.description": "Adults.\nWith heart failure."})
    assert values == {"picots.population.description": "Adults.\nWith heart failure."}


def test_a_value_the_database_cannot_store_is_named_invalid() -> None:
    values, skipped = _accept({"review_title": "a\x00b", "condition_studied": "Sepsis"})
    assert values == {"condition_studied": "Sepsis"}
    assert skipped == [SkippedField("review_title", "invalid")]


def test_a_fact_not_in_the_text_is_left_out_and_named_and_the_rest_stays() -> None:
    values, skipped = _accept(
        {
            "protocol_metadata.funding": "National Science Fund",
            "protocol_metadata.registration_id": "CRD42026000001",
            "protocol_metadata.start_date": "3 April 2026",
            "protocol_metadata.review_status": "Ongoing",
        },
        source="protocol",
        text="PROSPERO CRD42026000001. Start: 3 April 2026.\nReview status: Ongoing",
    )
    assert values == {
        "protocol_metadata.registration_id": "CRD42026000001",
        "protocol_metadata.start_date": "2026-04-03",
        "protocol_metadata.review_status": "ongoing",
    }
    assert skipped == [SkippedField("protocol_metadata.funding", "not_in_text")]


def test_a_quoted_fact_is_checked_before_its_limit() -> None:
    _, skipped = _accept({"protocol_metadata.country": "a" * 301}, source="protocol", text="Brazil")
    assert skipped == [SkippedField("protocol_metadata.country", "not_in_text")]


def test_no_draft_can_fill_the_planned_use_of_ai() -> None:
    sources: tuple[DraftSource, ...] = ("idea", "protocol")
    for source in sources:
        model = output_model(source, HINTS)
        assert "protocol_metadata__planned_ai_use" not in model.model_json_schema()["properties"]
        out = model.model_validate(
            {"protocol_metadata__planned_ai_use": "Screening with AI", "review_title": "T"}
        )
        assert accepted_values(source, "Screening with AI", out) == ({"review_title": "T"}, [])
