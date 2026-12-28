"""The protocol's exclusion reasons and inclusion criteria a screening reviewer reads."""

from __future__ import annotations

from typing import Any

import pytest

from app.services.project_ai_context import (
    full_text_exclusion_reasons,
    protocol_exclusion_reasons,
    protocol_inclusion_criteria,
)


def test_reasons_in_slot_order_then_eligibility_deduplicated() -> None:
    picots = {
        "population": {"exclusion": ["Children", " "]},
        "timing": {"prediction_moment": {"exclusion": ["After discharge"]}},
    }
    eligibility = {"exclusion": ["Not ML", "Children"]}

    assert protocol_exclusion_reasons(picots, eligibility) == [
        "Children",
        "After discharge",
        "Not ML",
    ]


@pytest.mark.parametrize(
    ("picots", "eligibility"),
    [(None, None), ("junk", 3), ({"population": 7}, {"exclusion": "Not a list"}), ({}, [])],
    ids=["none", "scalars", "junk-shapes", "empty"],
)
def test_no_or_junk_protocol_has_no_reasons(picots: Any, eligibility: Any) -> None:
    assert protocol_exclusion_reasons(picots, eligibility) == []


def test_inclusion_criteria_in_slot_order_then_eligibility() -> None:
    picots = {
        "population": {"inclusion": ["Adults"]},
        "outcomes": {"inclusion": ["Mortality", "Adults"]},
    }
    eligibility = {"inclusion": ["RCT", "Mortality"]}

    assert protocol_inclusion_criteria(picots, eligibility) == ["Adults", "Mortality", "RCT"]


def test_inclusion_criteria_empty_and_junk() -> None:
    assert protocol_inclusion_criteria(None, "x") == []


def test_full_text_reasons_are_the_criteria_then_other() -> None:
    picots = {"population": {"inclusion": ["Adults"], "exclusion": ["Children"]}}
    eligibility = {
        "inclusion": ["RCT", "Adults", "x" * 1200],
        "exclusion": ["Children", "Not ML"],
    }

    reasons = full_text_exclusion_reasons(picots, eligibility)

    assert reasons == [
        "Not met: Adults",
        "Not met: RCT",
        "Not met: " + "x" * 991,
        "Children",
        "Not ML",
        "Other",
    ]
    assert len(reasons[2]) == 1000


def test_the_same_reason_is_offered_once() -> None:
    eligibility = {"exclusion": ["Other", "Not ML", "y" * 1000 + "a", "y" * 1000 + "b"]}

    assert full_text_exclusion_reasons(None, eligibility) == ["Other", "Not ML", "y" * 1000]


@pytest.mark.parametrize(
    "eligibility", [None, {"inclusion": ["Adults"]}], ids=["no-protocol", "inclusion-only"]
)
def test_seven_usual_reasons_without_exclusion_criteria(eligibility: Any) -> None:
    assert full_text_exclusion_reasons(None, eligibility) == [
        "Wrong population",
        "Wrong intervention or exposure",
        "Wrong comparator",
        "Wrong outcome",
        "Wrong study design",
        "Wrong publication type",
        "Other",
    ]
