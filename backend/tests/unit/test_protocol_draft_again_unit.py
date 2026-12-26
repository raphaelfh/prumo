"""What a redraw writes and what it keeps, on states made by hand."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from app.repositories.protocol_draft_repository import IdeaDraft
from app.repositories.protocol_version_repository import VersionFacts
from app.services.protocol_draft_again import Basis, Redraw, redraw
from app.services.protocol_page_service import LiveState

_NOW = datetime(2026, 12, 25, tzinfo=UTC)
_QUESTION = "protocol_metadata.review_question"
_DESCRIPTION = "picots.population.description"
_INCLUSION = "picots.population.inclusion"
_EXCLUSION = "picots.population.exclusion"

#: What the idea draft wrote, as columns and as the field keys it wrote.
_SNAPSHOT: dict[str, Any] = {
    "review_title": "Old title",
    "review_type": "prognostic",
    "condition_studied": "Stroke",
    "protocol_metadata": {"review_question": "Old question?"},
    "picots_config_ai_review": {
        "population": {
            "description": "Old adults",
            "inclusion": ["Old rule"],
            "exclusion": ["Old exclusion"],
        }
    },
}
_DRAFTED = [
    "review_title",
    _QUESTION,
    "review_type",
    "condition_studied",
    _DESCRIPTION,
    _INCLUSION,
    _EXCLUSION,
]


def _version(number: int, origin: str, *changed: str) -> VersionFacts:
    return VersionFacts(number, origin, None, list(changed), _NOW)


def _basis(
    *later: VersionFacts,
    snapshot: dict[str, Any] | None = None,
    stale: tuple[str, ...] = (),
    idea: tuple[str, ...] = tuple(_DRAFTED),
) -> Basis:
    """The draft wrote version 2; ``later`` versions follow; ``idea``: its idea text now."""
    history = [_version(1, "baseline"), _version(2, "ai_draft", *_DRAFTED), *later]
    state = LiveState(
        project=None,  # type: ignore[arg-type]  # a redraw reads no row
        snapshot=snapshot or _SNAPSHOT,
        latest=None,
        history=history,
        stale=list(stale),
        base_version=history[-1].number,
    )
    draft = IdeaDraft(uuid4(), uuid4(), _NOW, 2, "Old question?")
    return Basis(draft=draft, state=state, idea_fields=frozenset(idea))


def _redraw(
    basis: Basis,
    values: dict[str, Any],
    empty: dict[str, Any] | None = None,
    *,
    replied: set[str] | None = None,
    seen: int | None = None,
) -> Redraw:
    return redraw(
        basis,
        values,
        empty or {},
        replied=set(values) if replied is None else replied,
        seen_version=basis.state.history[-1].number if seen is None else seen,
    )


_REPLY: dict[str, Any] = {
    "review_title": "New title",
    _QUESTION: "New question?",
    "review_type": "diagnostic",
    "condition_studied": "Aphasia",
    _DESCRIPTION: "New adults",
    _INCLUSION: ["New rule"],
    _EXCLUSION: ["New exclusion"],
}


def test_replaces_idea_text_and_fills_what_is_empty() -> None:
    values = {**_REPLY, "review_keywords": ["walking"]}

    result = _redraw(_basis(), values, {"review_keywords": ["walking"]})

    assert result.edits == values
    assert sorted(result.filled) == sorted(values)
    assert result.kept == []


def test_a_field_with_nothing_new_is_emptied() -> None:
    result = _redraw(_basis(), {"review_title": "New title"})

    assert result.edits == {
        "review_title": "New title",
        _QUESTION: "",
        "review_type": None,
        "condition_studied": "",
        _DESCRIPTION: "",
        _INCLUSION: [],
        _EXCLUSION: [],
    }
    assert result.filled == ["review_title"]


def test_an_emptied_field_is_not_written_again() -> None:
    snapshot = {**_SNAPSHOT, "condition_studied": ""}

    result = _redraw(_basis(snapshot=snapshot), {"review_title": "New title"})

    assert "condition_studied" not in result.edits


def test_a_reply_with_nothing_replaceable_changes_nothing() -> None:
    edited = _version(3, "edit", "condition_studied")
    basis = _basis(edited, idea=tuple(k for k in _DRAFTED if k != "condition_studied"))
    empty = {"review_keywords": ["walking"]}

    only_kept = _redraw(basis, {"condition_studied": "Aphasia", **empty}, empty)
    only_invalid = _redraw(basis, {})  # what was invalid is not among the values
    # A chosen question: code sets it and the type, so they are not the reply's.
    only_chosen = _redraw(basis, {_QUESTION: "Chosen?", "review_type": "diagnostic"}, replied=set())

    for result in (only_kept, only_invalid, only_chosen):
        assert (result.edits, result.filled, result.kept) == ({}, [], ["condition_studied"])


def test_a_list_with_one_item_edited_is_the_persons() -> None:
    basis = _basis(
        _version(3, "edit", _INCLUSION), idea=tuple(k for k in _DRAFTED if k != _INCLUSION)
    )

    result = _redraw(basis, _REPLY)

    assert _INCLUSION not in result.edits
    assert _INCLUSION not in result.filled
    assert result.edits[_EXCLUSION] == ["New exclusion"]
    assert result.kept == [_INCLUSION]


def test_what_changed_since_the_start_is_not_replaced() -> None:
    """Idea text in the basis, yet a version after the start changed it."""
    basis = _basis(_version(3, "restore", "review_title"))

    result = _redraw(basis, _REPLY, seen=2)

    assert "review_title" not in result.edits
    assert result.edits["condition_studied"] == "Aphasia"


def test_agent_pasted_and_outside_text_stays_unnamed() -> None:
    later = (
        _version(3, "edit", "review_title"),
        _version(4, "agent", "condition_studied"),
        _version(5, "ai_draft", _DESCRIPTION),  # a pasted text's draft
        _version(6, "external", _INCLUSION),
    )
    # ``review_title``: a person's, then changed outside and not yet in a version.
    basis = _basis(*later, stale=("review_title",), idea=(_QUESTION, "review_type", _EXCLUSION))

    result = _redraw(basis, _REPLY)

    assert set(result.edits) == {_QUESTION, "review_type", _EXCLUSION}
    assert result.kept == []


def test_an_empty_field_or_one_this_redraw_fills_is_not_named() -> None:
    later = _version(3, "edit", "condition_studied", _DESCRIPTION, "review_rationale")
    snapshot = {
        **_SNAPSHOT,
        "condition_studied": "",
        _DESCRIPTION: "",
        "picots_config_ai_review": {},
        "review_rationale": "Mine",  # no idea draft can fill it
    }
    basis = _basis(later, snapshot=snapshot, idea=(_QUESTION,))
    empty = {"condition_studied": "Aphasia"}

    result = _redraw(basis, {**empty, _QUESTION: "New question?"}, empty)

    assert result.edits == {**empty, _QUESTION: "New question?"}
    assert result.kept == []


def test_the_same_text_counts_as_filled_when_something_else_changed() -> None:
    same = {
        "review_title": "Old title",
        _QUESTION: "Old question?",
        "review_type": "prognostic",
        "condition_studied": "Aphasia",
        _DESCRIPTION: "Old adults",
        _INCLUSION: ["Old rule"],
        _EXCLUSION: ["Old exclusion"],
    }

    changed = _redraw(_basis(), same)
    unchanged = _redraw(_basis(), {**same, "condition_studied": "Stroke"})

    assert changed.edits == {"condition_studied": "Aphasia"}
    assert sorted(changed.filled) == sorted(same)
    assert (unchanged.edits, unchanged.filled) == ({}, [])
