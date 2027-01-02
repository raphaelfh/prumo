"""Who last wrote each protocol field, and when the protocol counts as empty."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from app.repositories.protocol_version_repository import VersionFacts
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values
from app.services.protocol_history import (
    AiDraft,
    ai_drafts,
    ai_marked_fields,
    changed_since,
    eligibility_changes_since,
    field_is_empty,
    field_origins,
    last_writes,
    protocol_is_empty,
    protocol_is_unstarted,
    review_type_chosen,
    was_chosen,
)


def _v(
    number: int, origin: str, changed: list[str], restored_from: int | None = None
) -> VersionFacts:
    return VersionFacts(
        number=number,
        origin=origin,
        restored_from=restored_from,
        changed_fields=changed,
        created_at=datetime(2026, 12, 22, tzinfo=UTC),
    )


def test_a_mark_appears_with_ai_and_goes_with_a_person():
    h = [
        _v(1, "baseline", []),
        _v(2, "ai_draft", ["review_title", "condition_studied"]),
        _v(3, "edit", ["review_title"]),
    ]
    assert ai_marked_fields(h, stale=()) == ["condition_studied"]


def test_an_agent_write_marks_and_an_outside_change_clears():
    h = [_v(1, "baseline", []), _v(2, "agent", ["review_title", "review_rationale"])]
    assert ai_marked_fields(h, stale=()) == ["review_title", "review_rationale"]
    h.append(_v(3, "external", ["review_title"]))
    assert ai_marked_fields(h, stale=()) == ["review_rationale"]
    assert "review_title" not in field_origins(h)


def test_a_restore_brings_back_the_marks_of_that_version():
    h = [
        _v(1, "baseline", []),
        _v(2, "agent", ["review_title"]),
        _v(3, "edit", ["review_title"]),
        _v(4, "restore", ["review_title"], restored_from=2),
    ]
    assert ai_marked_fields(h, stale=()) == ["review_title"]


def test_a_restore_of_a_person_version_drops_the_marks_written_since():
    h = [
        _v(1, "baseline", []),
        _v(2, "edit", ["review_title"]),
        _v(3, "ai_draft", ["review_title"]),
        _v(4, "restore", ["review_title"], restored_from=2),
    ]
    assert ai_marked_fields(h, stale=()) == []
    assert field_origins(h) == {"review_title": "person"}


def test_a_restore_of_a_restore_follows_the_chain_to_the_marks_it_copies():
    h = [
        _v(1, "baseline", []),
        _v(2, "agent", ["review_title"]),
        _v(3, "edit", ["review_title"]),
        _v(4, "restore", ["review_title"], restored_from=2),
        _v(5, "edit", ["review_title"]),
        _v(6, "restore", ["review_title"], restored_from=4),
    ]
    assert ai_marked_fields(h, stale=()) == ["review_title"]
    assert field_origins(h) == {"review_title": "ai"}


def test_a_restore_to_the_baseline_forgets_every_writer():
    h = [
        _v(1, "baseline", []),
        _v(2, "agent", ["review_title"]),
        _v(3, "edit", ["review_rationale"]),
        _v(4, "restore", ["review_title", "review_rationale"], restored_from=1),
    ]
    assert field_origins(h) == {}
    assert ai_marked_fields(h, stale=()) == []


def test_a_field_changed_live_has_no_mark():
    h = [_v(1, "baseline", []), _v(2, "agent", ["review_title"])]
    assert ai_marked_fields(h, stale={"review_title"}) == []


def test_the_switch_never_carries_a_mark():
    h = [_v(1, "baseline", []), _v(2, "agent", ["picots_enabled"])]
    assert ai_marked_fields(h, stale=()) == []


@pytest.mark.parametrize(
    ("over", "history", "empty"),
    [
        ({}, [], True),
        ({"review_type": "diagnostic"}, [], True),
        (
            {"review_type": "diagnostic"},
            [_v(1, "baseline", []), _v(2, "edit", ["review_type"])],
            False,
        ),
        (
            {"review_type": "diagnostic"},
            [_v(1, "baseline", []), _v(2, "external", ["review_type"])],
            True,
        ),
        (
            {"picots_enabled": False},
            [_v(1, "baseline", []), _v(2, "edit", ["picots_enabled"])],
            True,
        ),
        (
            {"protocol_metadata": {"review_stage": {"pilot": "started"}}},
            [_v(1, "baseline", []), _v(2, "edit", ["protocol_metadata.review_stage"])],
            False,
        ),
        (
            {"protocol_metadata": {"is_living_review": True}},
            [_v(1, "baseline", []), _v(2, "edit", ["protocol_metadata.is_living_review"])],
            False,
        ),
        ({"review_rationale": "   "}, [], True),
        ({"protocol_metadata": {"planned_ai_use": "Screening"}}, [], False),
        ({"review_keywords": ["sepsis"]}, [], False),
        ({"picots_config_ai_review": {"timing": {"exclusion": ["day case"]}}}, [], False),
    ],
)
def test_protocol_is_empty(over, history, empty):
    values = field_values({"picots_enabled": True, **over})
    assert protocol_is_empty(values, history) is empty


def test_a_protocol_with_only_a_search_is_unstarted():
    searched = {
        "picots_enabled": True,
        "search_strategy": "asthma AND child",
        "published_search_url": "https://example.org/search",
        "protocol_metadata": {"databases": ["PubMed"], "search_date_from": "2020-01-01"},
    }
    values = field_values(searched)
    assert protocol_is_unstarted(values, []) is True
    assert protocol_is_empty(values, []) is False

    begun = field_values(
        {**searched, "picots_config_ai_review": {"population": {"description": "Adults"}}}
    )
    assert protocol_is_unstarted(begun, []) is False
    assert protocol_is_empty(begun, []) is False


def test_only_criteria_and_slot_changes_after_the_start_count():
    began = datetime(2026, 12, 22, 12, 0, tzinfo=UTC)

    def at(number: int, origin: str, changed: list[str], minutes: int, **kw) -> VersionFacts:
        version = _v(number, origin, changed, **kw)
        return replace(version, created_at=began + timedelta(minutes=minutes))

    history = [
        at(1, "baseline", [], -60),
        at(2, "edit", ["eligibility_criteria.inclusion"], -30),
        at(3, "edit", ["picots.population.description"], 1),
        at(4, "edit", ["eligibility_criteria.exclusion"], 2),
        at(5, "edit", ["study_design.types"], 3),
        at(6, "edit", ["eligibility_criteria.notes"], 4),
        at(7, "edit", ["review_type"], 5),
        at(8, "edit", ["protocol_metadata.funding"], 6),
        at(9, "restore", ["picots.timing.inclusion", "review_title"], 7, restored_from=1),
        at(10, "agent", ["picots.outcomes.exclusion"], 8),
        at(11, "agent", ["eligibility_criteria.inclusion"], 9),
        at(12, "external", ["picots.population.exclusion"], 10),
    ]

    found = eligibility_changes_since(history, began)

    assert len(found) == 6
    assert found == sorted(found)
    assert found[0] == began + timedelta(minutes=1)
    assert found[-1] == began + timedelta(minutes=10)
    assert eligibility_changes_since(history, began + timedelta(hours=1)) == []


_START = _v(1, "baseline", [])


@pytest.mark.parametrize(
    ("key", "value", "history", "stale", "chosen"),
    [
        ("review_type", "interventional", [], (), False),
        ("review_type", "other", [], (), False),
        ("review_type", None, [], (), False),
        ("review_type", "diagnostic", [], (), True),
        ("review_type", "interventional", [_START, _v(2, "edit", ["review_title"])], (), False),
        ("review_type", "interventional", [_START, _v(2, "edit", ["review_type"])], (), True),
        ("review_type", "other", [_START, _v(2, "external", ["review_type"])], (), True),
        ("review_type", "other", [_START], ("review_type",), True),
        ("protocol_metadata.review_status", "", [], (), False),
        ("protocol_metadata.review_status", "completed", [], (), True),
    ],
)
def test_a_value_counts_as_chosen_only_when_something_says_so(key, value, history, stale, chosen):
    assert was_chosen(key, value, history=history, stale=stale) is chosen


@pytest.mark.parametrize(
    ("value", "history", "chosen"),
    [
        (None, [_START, _v(2, "edit", ["review_type"])], False),
        ("scoping", [], True),
        ("other", [_START, _v(2, "edit", ["review_type"])], True),
        ("other", [], False),
    ],
)
def test_a_review_type_is_chosen_only_when_there_is_one(value, history, chosen):
    assert review_type_chosen(value, history=history, stale=()) is chosen


def _numbers(history: list[VersionFacts]) -> dict[str, int]:
    return {key: version.number for key, version in last_writes(history).items()}


def test_the_last_write_is_the_version_that_made_it():
    h = [_v(1, "ai_draft", ["a", "b"]), _v(2, "edit", ["b"])]
    assert _numbers(h) == {"a": 1, "b": 2}
    assert last_writes(h)["b"] is h[1]


def test_restores_bring_back_and_nobodys_versions_forget():
    h = [_v(1, "ai_draft", ["a", "b"]), _v(2, "edit", ["a"])]
    h.append(_v(3, "restore", ["a"], restored_from=1))
    assert _numbers(h) == {"a": 1, "b": 1}
    h.append(_v(4, "external", ["a"]))
    assert _numbers(h) == {"b": 1}
    h.append(_v(5, "baseline", ["b"]))
    assert _numbers(h) == {}


def test_changed_since_a_version_is_what_every_later_one_changed():
    h = [_v(1, "edit", ["a"]), _v(2, "edit", ["b"]), _v(3, "external", ["c"])]
    assert changed_since(h, 1) == {"b", "c"}
    assert changed_since(h, 3) == set()


_T = "review_title"
_DRAFT = _v(2, "ai_draft", [_T])
_AGENT = _v(2, "agent", [_T])


def _restore(number: int, of: int) -> VersionFacts:
    return _v(number, "restore", [_T], restored_from=of)


@pytest.mark.parametrize(
    ("history", "stale", "expected"),
    [
        pytest.param([_DRAFT], (), (2, "untouched"), id="drafted"),
        pytest.param([_DRAFT, _v(3, "ai_draft", [_T])], (), (3, "untouched"), id="redraw"),
        pytest.param([_DRAFT, _v(3, "edit", [_T])], (), (2, "person"), id="person"),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _v(4, "edit", [_T])], (), (2, "person"), id="twice"
        ),
        pytest.param([_DRAFT, _v(3, "agent", [_T])], (), (3, "untouched"), id="agent-over-draft"),
        pytest.param([_v(2, "edit", [_T]), _v(3, "agent", [_T])], (), (3, "untouched"), id="agent"),
        pytest.param([_AGENT, _v(3, "edit", [_T])], (), (2, "person"), id="agent-then-person"),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _restore(4, 2)],
            (),
            (2, "untouched"),
            id="restore-of-the-draft",
        ),
        pytest.param(
            [_v(2, "edit", [_T]), _v(3, "ai_draft", [_T]), _restore(4, 2)],
            (),
            None,
            id="restore-older-than-the-draft",
        ),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _v(4, "ai_draft", [_T]), _restore(5, 3)],
            (),
            (2, "person"),
            id="restore-of-an-edited-draft",
        ),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _restore(4, 2), _v(5, "edit", [_T]), _restore(6, 4)],
            (),
            (2, "untouched"),
            id="restore-of-a-restore",
        ),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _v(4, "ai_draft", [_T])],
            (),
            (4, "untouched"),
            id="edit-then-redraw",
        ),
        pytest.param([_DRAFT, _v(3, "external", [_T])], (), (2, "outside"), id="external"),
        pytest.param([_DRAFT], (_T,), (2, "outside"), id="stale"),
        pytest.param(
            [_DRAFT, _v(3, "external", [_T]), _v(4, "edit", [_T]), _restore(5, 3)],
            (),
            (2, "outside"),
            id="restore-of-an-external-version",
        ),
        pytest.param(
            [_DRAFT, _v(3, "external", [_T]), _v(4, "edit", [_T])],
            (),
            (2, "person"),
            id="external-then-person",
        ),
        pytest.param(
            [_DRAFT, _v(3, "edit", [_T]), _v(4, "external", [_T])],
            (),
            (2, "outside"),
            id="person-then-external",
        ),
        pytest.param([_v(2, "baseline", [_T])], (), None, id="baseline"),
        pytest.param([_DRAFT, _v(3, "baseline", [_T])], (), None, id="baseline-over-a-draft"),
        pytest.param([_v(2, "edit", [_T])], (), None, id="edit-without-a-draft"),
        pytest.param([_v(2, "external", [_T])], (_T,), None, id="outside-without-a-draft"),
    ],
)
def test_who_drafted(history, stale, expected):
    drafts = ai_drafts([_START, *history], stale, {})

    if expected is None:
        assert drafts == {}
        return
    number, since = expected
    version = next(v for v in history if v.number == number)
    assert drafts == {_T: AiDraft(version=version, since=since)}


_EMPTYING = _v(3, "ai_draft", [_T])


@pytest.mark.parametrize(
    ("history", "expected"),
    [
        pytest.param(
            [_DRAFT, _EMPTYING, _v(4, "edit", [_T])], None, id="redraw-empties-person-fills"
        ),
        pytest.param(
            [_v(2, "edit", [_T]), _v(3, "agent", [_T]), _v(4, "edit", [_T])],
            None,
            id="agent-clears-person-fills",
        ),
        pytest.param(
            [_DRAFT, _EMPTYING, _v(4, "edit", [_T]), _restore(5, 3), _v(6, "edit", [_T])],
            None,
            id="restore-of-the-emptying-then-person-fills",
        ),
        pytest.param(
            [_DRAFT, _EMPTYING, _v(4, "ai_draft", [_T])], 4, id="redraw-empties-redraw-fills"
        ),
    ],
)
def test_a_field_the_ai_emptied_is_not_drafted(history, expected):
    drafts = ai_drafts([_START, *history], (), {3: {_T}})

    assert {key: draft.version.number for key, draft in drafts.items()} == (
        {} if expected is None else {_T: expected}
    )


def test_the_queries_are_empty_without_an_entry():
    (field,) = [f for f in PROTOCOL_FIELDS if f.kind == "queries"]
    entry = {"Embase": {"query": "a", "state": "written", "base": ""}}
    for was_set in (True, False):
        assert field_is_empty(field, {}, was_set=was_set)
        assert not field_is_empty(field, entry, was_set=was_set)
