"""The facts of a protocol, from a snapshot. The criterion ids here are a contract:
other modules store them."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from hashlib import sha256
from typing import Any

import pytest
from pydantic import ValidationError

from app.models.project import Project
from app.repositories.protocol_version_repository import VersionFacts
from app.schemas.protocol_facts import ProtocolFacts, ProtocolFinal
from app.services.project_ai_context import (
    labels_for,
    protocol_exclusion_reasons,
    protocol_inclusion_criteria,
)
from app.services.protocol_facts_service import counts_of, criterion_id, facts_of
from app.services.protocol_fields import SNAPSHOT_COLUMNS, snapshot_of

_SEPSIS = "1-f664f4dceaea7761"  # include, "Adults with sepsis"
_ANIMALS = "1-fdaa6cc9a2272b35"  # exclude, "Animal studies"

_PICOTS = "picots_config_ai_review"


def _facts(
    history: Sequence[VersionFacts] = (), stale: Collection[str] = (), **columns: Any
) -> ProtocolFacts:
    return facts_of(columns, version=None, revision=1, history=history, stale=stale)


def _edit(*changed: str) -> VersionFacts:
    return VersionFacts(
        number=2,
        origin="edit",
        restored_from=None,
        changed_fields=list(changed),
        created_at=datetime(2026, 12, 22, tzinfo=UTC),
    )


def _criterion(side: str, text: str) -> dict[str, str]:
    return {"id": criterion_id(side, text), "text": text}


def test_every_field_of_a_full_protocol():
    columns = {
        "review_title": "The title",
        "condition_studied": "The condition",
        "review_rationale": "The rationale",
        "review_context": "The context",
        "search_strategy": "The strategy",
        "review_type": "interventional",
        "review_keywords": ["first keyword", "second keyword"],
        _PICOTS: {
            "population": {
                "description": "The population",
                "inclusion": ["Population in"],
                "exclusion": ["Population out"],
            }
        },
        "eligibility_criteria": {
            "inclusion": ["General in"],
            "exclusion": ["General out"],
            "notes": "The notes",
        },
        "study_design": {"types": ["The design"], "notes": "The design notes"},
        "protocol_metadata": {
            "review_question": "The question",
            "study_date_restrictions": "The date restrictions",
            "search_date_from": "The search start",
            "search_date_to": "The search end",
            "language_restrictions": "The languages",
            "databases": ["The database"],
            "other_id_methods": "The other sources",
            "unpublished_studies": "The unpublished studies",
        },
    }

    facts = facts_of(columns, version=4, revision=9, history=[_edit("review_type")], stale=())

    ids = sorted(
        criterion_id(side, text)
        for side, text in (
            ("include", "Population in"),
            ("exclude", "Population out"),
            ("include", "General in"),
            ("exclude", "General out"),
        )
    )
    dumped = facts.model_dump(mode="json")
    assert dumped == {
        "version": 4,
        "revision": 9,
        "final": None,
        "review_type": "interventional",
        "title": "The title",
        "question": "The question",
        "condition": "The condition",
        "keywords": ["first keyword", "second keyword"],
        "elements": [
            {
                "key": "population",
                "label": "Population",
                "description": "The population",
                "include": [_criterion("include", "Population in")],
                "exclude": [_criterion("exclude", "Population out")],
            }
        ],
        "general": {
            "include": [_criterion("include", "General in")],
            "exclude": [_criterion("exclude", "General out")],
            "notes": "The notes",
        },
        "study_designs": ["The design"],
        "date_restrictions": "The date restrictions",
        "search_dates": {"start": "The search start", "end": "The search end"},
        "languages": "The languages",
        "databases": ["The database"],
        "strategy": "The strategy",
        "other_sources": "The other sources",
        "criteria_hash": "1-" + sha256("\n".join(ids).encode()).hexdigest()[:16],
        "has_criteria": True,
    }
    assert "The unpublished studies" not in facts.model_dump_json()


@pytest.mark.parametrize("columns", [{}, dict.fromkeys(SNAPSHOT_COLUMNS)])
def test_an_empty_protocol_gives_empty_lists_and_nulls(columns):
    assert _facts(**columns).model_dump(mode="json") == {
        "version": None,
        "revision": 1,
        "final": None,
        "review_type": None,
        "title": None,
        "question": None,
        "condition": None,
        "keywords": [],
        "elements": [],
        "general": {"include": [], "exclude": [], "notes": None},
        "study_designs": [],
        "date_restrictions": None,
        "search_dates": {"start": None, "end": None},
        "languages": None,
        "databases": [],
        "strategy": None,
        "other_sources": None,
        "criteria_hash": None,
        "has_criteria": False,
    }


def test_old_shapes_are_read_and_never_an_error():
    facts = _facts(
        picots_config_ai_review={
            "population": "Adults",
            "index_models": None,
            "outcomes": ["junk"],
            "timing": {
                "prediction_moment": {
                    "description": "admission",
                    "exclusion": ["After discharge"],
                },
                "prediction_horizon": "",
            },
        },
        eligibility_criteria=["junk"],
        study_design={"types": ["RCT", 7, None, " "]},
        protocol_metadata=None,
        review_keywords=None,
        review_title="  ",
    )

    assert [element.key for element in facts.elements] == ["population", "timing"]
    population, timing = facts.elements
    assert population.description == "Adults"
    assert [criterion.text for criterion in timing.exclude] == ["After discharge"]
    assert facts.study_designs == ("RCT",)
    assert facts.title is None


def test_order_is_the_documents():
    facts = _facts(
        picots_config_ai_review={
            "setting_and_intended_use": {"description": "ward"},
            "timing": {"description": "admission"},
            "outcomes": {"description": "death"},
            "comparator_models": {"description": "usual care"},
            "index_models": {"description": "lactate"},
            "population": {"inclusion": ["b", "a", "b"]},
        }
    )

    assert [element.key for element in facts.elements] == [
        "population",
        "index_models",
        "comparator_models",
        "outcomes",
        "timing",
        "setting_and_intended_use",
    ]
    first, second, third = facts.elements[0].include
    assert [first.text, second.text, third.text] == ["b", "a", "b"]
    assert first.id == third.id != second.id


def test_the_id_is_pinned():
    assert criterion_id("include", "Adults with sepsis") == _SEPSIS
    assert criterion_id("exclude", "Animal studies") == _ANIMALS
    assert criterion_id("exclude", "Adults with sepsis") == "1-f0879f71861aa5b1"


@pytest.mark.parametrize("text", ["ADULTS with sepsis", "  Adults   with\u00a0sepsis\n"])
def test_the_id_survives_case_and_spacing(text):
    assert criterion_id("include", text) == _SEPSIS


def test_composed_and_split_accents_share_an_id():
    assert criterion_id("include", "Caf\u00e9") == criterion_id("include", "CAFE\u0301")


@pytest.mark.parametrize(
    "text",
    ["Adults with sep\u200bsis", "Adults with sep\u00adsis", "\ufeffAdults with sepsis"],
    ids=["zero width space", "soft hyphen", "bom"],
)
def test_invisible_characters_do_not_change_the_id(text):
    assert criterion_id("include", text) == _SEPSIS
    assert _facts(eligibility_criteria={"inclusion": [text]}).general.include[0].text == text


def test_a_joiner_is_part_of_the_text():
    assert criterion_id("include", "Adults with sep\u200dsis") != _SEPSIS


@pytest.mark.parametrize("text", ["Adults with severe sepsis", "Adults with sepsis."])
def test_a_rewording_makes_a_new_id(text):
    assert criterion_id("include", text) != _SEPSIS


def test_a_move_keeps_the_id_and_the_hash():
    criteria = {"inclusion": ["Adults with sepsis"]}
    in_population = _facts(picots_config_ai_review={"population": criteria})
    in_outcomes = _facts(picots_config_ai_review={"outcomes": criteria})
    in_general = _facts(eligibility_criteria=criteria)

    assert {
        in_population.elements[0].include[0].id,
        in_outcomes.elements[0].include[0].id,
        in_general.general.include[0].id,
    } == {_SEPSIS}
    assert in_population.criteria_hash is not None
    assert in_population.criteria_hash == in_outcomes.criteria_hash == in_general.criteria_hash


def test_the_hash_is_of_the_unique_ids():
    population = {"inclusion": ["Adults with sepsis"]}
    general = {"exclusion": ["Animal studies"]}

    def hash_of(picots: dict[str, Any], eligibility: dict[str, Any]) -> str | None:
        return _facts(
            picots_config_ai_review=picots, eligibility_criteria=eligibility
        ).criteria_hash

    base = hash_of({"population": population}, general)

    assert base == "1-6a1a7b9a890914a8"
    assert hash_of({"population": population, "outcomes": population}, general) == base
    assert hash_of({"outcomes": {"exclusion": ["Animal studies"]}}, population) == base
    assert hash_of({"population": {**population, "description": "New"}}, general) == base
    assert hash_of({"population": population}, {**general, "inclusion": ["One more"]}) != base
    assert hash_of({"population": population}, {"inclusion": ["Animal studies"]}) != base


@pytest.mark.parametrize(
    "columns",
    [
        {_PICOTS: {"population": {"description": "Adults"}}},
        {"eligibility_criteria": {"inclusion": [" "], "exclusion": None, "notes": "Ask Ana"}},
        {"study_design": {"types": ["RCT"]}},
    ],
)
def test_text_that_is_not_a_criterion_is_not_one(columns):
    facts = _facts(**columns)

    assert facts.has_criteria is False
    assert facts.criteria_hash is None


@pytest.mark.parametrize("stored", [None, "interventional", "other"])
def test_a_type_nobody_chose_is_null_and_keeps_the_labels_of_the_prompt(stored):
    facts = _facts(
        review_type=stored,
        picots_config_ai_review={"index_models": {"description": "Lactate"}},
    )

    assert facts.review_type is None
    assert facts.elements[0].label == labels_for(stored)["index_models"] == "Intervention"


def test_a_chosen_type_names_the_elements():
    picots = {"index_models": {"description": "Lactate"}}

    by_value = _facts(review_type="diagnostic", picots_config_ai_review=picots)
    by_history = _facts(
        history=[_edit("review_type")],
        review_type="interventional",
        picots_config_ai_review=picots,
    )
    outside_versions = _facts(
        stale={"review_type"}, review_type="other", picots_config_ai_review=picots
    )

    assert (by_value.review_type, by_value.elements[0].label) == ("diagnostic", "Index test")
    assert by_history.review_type == "interventional"
    assert outside_versions.review_type == "other"


def test_final_is_null_until_marked_and_then_as_given():
    given = ProtocolFinal(
        version=3, date=datetime(2026, 12, 24, tzinfo=UTC), amendment=1, changed_since=2
    )

    plain = facts_of({}, version=None, revision=1, history=[])
    marked = facts_of({}, version=None, revision=1, history=[], final=given)

    assert plain.final is None
    assert marked.final == given
    with pytest.raises(ValidationError):
        given.version = 4


def test_facts_are_frozen():
    facts = _facts(
        review_keywords=["sepsis"],
        picots_config_ai_review={"population": {"inclusion": ["Adults"]}},
    )

    with pytest.raises(ValidationError):
        facts.title = "New"
    assert hash(facts)


@pytest.mark.parametrize(
    ("picots", "eligibility"),
    [
        (None, None),
        (
            {"population": {"inclusion": [" ", "", None], "exclusion": ["\t", "Children "]}},
            {"inclusion": ["  "], "exclusion": [None, "Animals"]},
        ),
        (
            {"population": {"inclusion": ["Adults", "Adults", "adults", " Adults "]}},
            {"inclusion": ["Adults", "A  b", "A b"], "exclusion": ["Animals", "Animals"]},
        ),
        (
            {
                "population": {"inclusion": ["Adults"], "exclusion": ["Children"]},
                "timing": {"inclusion": ["At admission"], "exclusion": ["After discharge"]},
                "outcomes": {"inclusion": ["Mortality"], "exclusion": ["Children"]},
            },
            {"inclusion": ["Adults", "English"], "exclusion": ["After discharge", "Not ML"]},
        ),
    ],
)
def test_the_overview_counts_what_screening_lists(picots: Any, eligibility: Any):
    """Two rules count the criteria; they must not drift apart."""
    project = Project(
        protocol_revision=1, picots_config_ai_review=picots, eligibility_criteria=eligibility
    )

    counts = counts_of(snapshot_of(project), revision=1, history=(), stale=())

    assert (counts.inclusion_criteria, counts.exclusion_reasons) == (
        len(protocol_inclusion_criteria(picots, eligibility)),
        len(protocol_exclusion_reasons(picots, eligibility)),
    )
