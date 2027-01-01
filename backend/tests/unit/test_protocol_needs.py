"""What a protocol still needs: one list for the page and the Overview (no database)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from app.services.protocol_blanks import BLANKS
from app.services.protocol_fields import field_values
from app.services.protocol_needs import protocol_needs

_M = "protocol_metadata."
NEEDED = {
    ("question", "review_title"),
    ("question", f"{_M}review_question"),
    ("question", "review_type"),
    ("question", "condition_studied"),
    ("question", "review_rationale"),
    ("question", "review_keywords"),
    ("eligibility", "picots.population.description"),
    ("eligibility", "picots.index_models.description"),
    ("eligibility", "picots.outcomes.description"),
    ("eligibility", "study_design.types"),
    ("searches", f"{_M}databases"),
    ("searches", "search_strategy"),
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


SIX_TYPES = (
    "interventional",
    "predictive_model",
    "diagnostic",
    "prognostic",
    "qualitative",
    "other",
)
_NOT_FOR_SCOPING = {"picots.outcomes.description", f"{_M}rob_plan"}


def _values(**snapshot: Any):
    return field_values(snapshot)


def _needs(*, type_chosen: bool = False, **snapshot: Any):
    return protocol_needs(_values(**snapshot), type_chosen=type_chosen)


def _outside_registration(needs) -> set[str]:
    return {n.key for n in needs if n.section != "registration"}


def _missing(needs, key: str) -> bool:
    return next(n for n in needs if n.key == key).missing


def test_the_needed_fields_and_their_sections() -> None:
    needs = _needs()

    assert {(n.section, n.key) for n in needs} == NEEDED
    assert len(needs) == 23
    assert len(_outside_registration(needs)) == 16
    assert all(n.missing for n in needs)
    assert {n.key: n.minimum for n in needs if n.minimum != 1} == {"review_keywords": 3}


@pytest.mark.parametrize(
    ("keywords", "missing"),
    [([], True), (["a", "b"], True), (["a", "b", " "], True), (["a", "b", "c"], False)],
)
def test_three_keywords_are_needed(keywords: list[str], missing: bool) -> None:
    needs = _needs(review_keywords=keywords)

    assert _missing(needs, "review_keywords") is missing


def test_blank_text_is_missing_and_the_comparator_is_never_needed() -> None:
    needs = _needs(condition_studied="  ", review_rationale="Why")

    assert _missing(needs, "condition_studied") is True
    assert _missing(needs, "review_rationale") is False
    assert not any(n.key.startswith("picots.comparator_models") for n in needs)


def test_the_needs_follow_registry_order() -> None:
    keys = [n.key for n in _needs()]

    assert keys[:3] == ["review_title", f"{_M}review_question", "review_type"]
    assert keys[keys.index(f"{_M}databases") + 1] == "search_strategy"
    assert keys[-1] == f"{_M}country"


def test_a_type_nobody_chose_is_missing() -> None:
    held = {"review_type": "interventional"}

    assert _missing(_needs(type_chosen=False, **held), "review_type") is True
    assert _missing(_needs(type_chosen=True, **held), "review_type") is False


def test_scoping_needs_neither_outcomes_nor_risk_of_bias() -> None:
    for extra in ({}, {"picots_config_ai_review": {"outcomes": {"description": "Mortality"}}}):
        needs = _needs(type_chosen=True, review_type="scoping", **extra)

        assert not _NOT_FOR_SCOPING & {n.key for n in needs}
        assert len(_outside_registration(needs)) == 14
        assert len(needs) == 21


@pytest.mark.parametrize("review_type", SIX_TYPES)
def test_every_other_type_needs_the_same_sixteen(review_type: str) -> None:
    needs = _needs(type_chosen=True, review_type=review_type)

    assert _outside_registration(needs) == {k for s, k in NEEDED if s != "registration"}
    assert f"{_M}certainty" not in {n.key for n in needs}


def test_a_field_with_a_blank_of_a_starting_text_is_still_open() -> None:
    def plan(text: str) -> bool:
        return _missing(_needs(protocol_metadata={"screening_plan": text}), f"{_M}screening_plan")

    assert plan("Two reviewers, or if needed [a third reviewer].") is True
    assert plan("Two reviewers, or if needed a third one.") is False


def test_other_brackets_are_the_persons_own_text() -> None:
    needs = _needs(
        search_strategy='"back pain"[tiab] AND exercise[MeSH Terms]',
        review_rationale="As others found [12], effects vary [0.5 to 0.9].",
    )

    assert _missing(needs, "search_strategy") is False
    assert _missing(needs, "review_rationale") is False


def test_a_field_nobody_needs_is_listed_while_it_holds_a_blank() -> None:
    other = f"{_M}other_id_methods"
    needs = _needs(
        protocol_metadata={"other_id_methods": "Only two will be searched, [name the two]."}
    )

    assert next((n.minimum, n.missing) for n in needs if n.key == other) == (0, True)
    assert other not in {n.key for n in _needs(protocol_metadata={"other_id_methods": "Experts"})}


def test_the_blanks_are_those_of_the_starting_texts() -> None:
    texts = Path(__file__).parents[3] / "frontend/lib/copy/protocolTexts.ts"
    inserted = re.findall(r"^\s+\w+Text: '(.*)',$", texts.read_text(), re.MULTILINE)

    assert inserted
    assert set(BLANKS) == {b for text in inserted for b in re.findall(r"\[[^\]]+\]", text)}
