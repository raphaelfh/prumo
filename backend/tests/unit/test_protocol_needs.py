"""What a protocol still needs: one list for the page and the Overview (no database)."""

from __future__ import annotations

from typing import Any

import pytest

from app.services.protocol_fields import field_values
from app.services.protocol_needs import protocol_needs

_M = "protocol_metadata."
NEEDED = {
    ("question", "review_title"),
    ("question", f"{_M}review_question"),
    ("question", "condition_studied"),
    ("question", "review_rationale"),
    ("question", "review_keywords"),
    ("eligibility", "picots.population.description"),
    ("eligibility", "picots.index_models.description"),
    ("eligibility", "picots.outcomes.description"),
    ("eligibility", "study_design.types"),
    ("searches", f"{_M}databases"),
    ("methods", f"{_M}screening_plan"),
    ("methods", f"{_M}data_extraction_plan"),
    ("methods", f"{_M}rob_plan"),
    ("methods", f"{_M}data_synthesis_strategy"),
    ("registration", f"{_M}start_date"),
    ("registration", f"{_M}named_contact"),
    ("registration", f"{_M}named_contact_email"),
    ("registration", f"{_M}organisational_affiliation"),
    ("registration", f"{_M}funding"),
    ("registration", f"{_M}conflicts_of_interest"),
    ("registration", f"{_M}country"),
}


def _values(**snapshot: Any):
    return field_values(snapshot)


def _missing(needs, key: str) -> bool:
    return next(n for n in needs if n.key == key).missing


def test_the_needed_fields_and_their_sections() -> None:
    needs = protocol_needs(_values())

    assert {(n.section, n.key) for n in needs} == NEEDED
    assert len(needs) == 21
    assert all(n.missing for n in needs)
    assert {n.key: n.minimum for n in needs if n.minimum != 1} == {"review_keywords": 3}


@pytest.mark.parametrize(
    ("keywords", "missing"),
    [([], True), (["a", "b"], True), (["a", "b", " "], True), (["a", "b", "c"], False)],
)
def test_three_keywords_are_needed(keywords: list[str], missing: bool) -> None:
    needs = protocol_needs(_values(review_keywords=keywords))

    assert _missing(needs, "review_keywords") is missing


def test_blank_text_is_missing_and_the_comparator_is_never_needed() -> None:
    needs = protocol_needs(_values(condition_studied="  ", review_rationale="Why"))

    assert _missing(needs, "condition_studied") is True
    assert _missing(needs, "review_rationale") is False
    assert not any(n.key.startswith("picots.comparator_models") for n in needs)


def test_the_needs_follow_registry_order() -> None:
    keys = [n.key for n in protocol_needs(_values())]

    assert keys[:2] == ["review_title", f"{_M}review_question"]
    assert keys[-1] == f"{_M}country"
