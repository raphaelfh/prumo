"""Which words of a protocol are key terms without anybody asking: few, and only short ones."""

from __future__ import annotations

from typing import Any

import pytest

from app.schemas.protocol_facts import ProtocolFacts
from app.services.project_ai_context import (
    protocol_exclusion_reasons,
    protocol_inclusion_criteria,
)
from app.services.protocol_facts_service import criterion_id, facts_of
from app.services.screening_protocol_terms import (
    protocol_criteria,
    protocol_elements,
    protocol_terms,
)

_PICOTS = "picots_config_ai_review"


def _facts(**columns: Any) -> ProtocolFacts:
    return facts_of(columns, version=None, revision=1, history=())


def _of_criterion(*texts: str, side: str = "inclusion") -> list[str]:
    facts = _facts(eligibility_criteria={side: list(texts)})
    return [term.text for term in protocol_terms(facts)]


@pytest.mark.parametrize(
    ("text", "terms"),
    [
        ("Placebo", ["Placebo"]),
        ("Home based cardiac rehabilitation", ["Home based cardiac rehabilitation"]),
        ("Adults.", ["Adults"]),
        ("usual care, placebo; sham", ["usual care", "placebo", "sham"]),
        ("stroke, heart failure, or atrial fibrillation", None),
        ("stroke, heart failure or angina", ["stroke"]),
        ("ictus, infarto y angina", ["ictus"]),
        ("COVID-19", []),
        ("糖尿病", ["糖尿病"]),
        ("糖尿病、高血压", ["糖尿病", "高血压"]),
        ("二型糖尿病患者的心血管", []),
        ("Adults aged 18 years or older", []),
        ("Studies with 10 or more participants", []),
        ("Trials with or without placebo", []),
        ("Randomised trials that compare exercise with usual care", []),
        ("placebo, a drug that is given to every participant", []),
        ("not randomised", []),
        ("sem placebo", []),
        ("sin grupo control", []),
        ("older adults", []),
        ("at least moderate pain", []),
        ("usual/care", []),
        ("Studies", []),
        ("human patients", []),
        ("Estudos", []),
        ("Pacientes humanos", []),
        ("x", []),
    ],
)
def test_short_texts_and_plain_lists_give_terms(text: str, terms: list[str] | None) -> None:
    expected = ["stroke", "heart failure", "atrial fibrillation"] if terms is None else terms
    assert _of_criterion(text) == expected
    assert _of_criterion(text, side="exclusion") == expected


def test_a_term_knows_its_criterion() -> None:
    facts = _facts(
        **{
            _PICOTS: {
                "population": {"description": "Heart failure", "inclusion": ["Adults"]},
                "outcomes": {"description": "Mortality, quality of life"},
            }
        },
        eligibility_criteria={"exclusion": ["Placebo"]},
        review_keywords=["telehealth or e-health", "home-based", "--"],
    )
    include, exclude = criterion_id("include", "Adults"), criterion_id("exclude", "Placebo")
    outcomes = next(e.label for e in facts.elements if e.key == "outcomes")
    population = next(e.label for e in facts.elements if e.key == "population")
    assert [
        (t.text, t.criterion_id, t.criterion_text, t.side, t.element) for t in protocol_terms(facts)
    ] == [
        ("Adults", include, "Adults", "include", None),
        ("Placebo", exclude, "Placebo", "exclude", None),
        ("Heart failure", None, population, None, "population"),
        ("Mortality", None, outcomes, None, "outcomes"),
        ("quality of life", None, outcomes, None, "outcomes"),
        # As written: nobody has to split a keyword.
        ("telehealth or e-health", None, None, None, None),
        ("home-based", None, None, None, None),
    ]


def test_one_word_of_one_criterion_is_one_term() -> None:
    assert _of_criterion("Adults", "adults", "ADULTS") == ["Adults"]


def test_the_criteria_are_those_the_records_show() -> None:
    picots = {
        "population": {"description": "", "inclusion": ["Adults", "Stroke"], "exclusion": ["Rats"]},
        "comparator_models": {"inclusion": ["Stroke", "adults"], "exclusion": ["Rats", "Mice"]},
        "outcomes": {"description": "Death"},
    }
    general = {"inclusion": ["Adults", "Trials"], "exclusion": ["Letters", "Mice"]}
    facts = _facts(**{_PICOTS: picots}, eligibility_criteria=general)
    criteria = protocol_criteria(facts)

    def texts(side: str) -> list[str]:
        return [criterion.text for criterion in criteria if criterion.side == side]

    assert texts("include") == protocol_inclusion_criteria(picots, general)
    assert texts("exclude") == protocol_exclusion_reasons(picots, general)
    assert [c.side for c in criteria] == sorted((c.side for c in criteria), reverse=True)
    assert [(c.text, c.element) for c in criteria if c.side == "include"] == [
        ("Adults", "population"),
        ("Stroke", "population"),
        ("adults", "comparator_models"),
        ("Trials", None),
    ]
    by_text = {c.text: c.id for c in criteria}
    assert by_text["Adults"] == by_text["adults"]


def test_an_element_is_offered_only_without_a_criterion_of_its_own() -> None:
    facts = _facts(
        **{
            _PICOTS: {
                "population": {"description": "Adults", "inclusion": ["Adults"]},
                "outcomes": {"description": "Death in the first year after the event"},
            }
        }
    )
    assert [element.key for element in protocol_elements(facts)] == ["outcomes"]


def test_an_empty_protocol_gives_nothing() -> None:
    facts = _facts()
    assert (protocol_terms(facts), protocol_criteria(facts), protocol_elements(facts)) == (
        [],
        [],
        [],
    )
