"""Pure calibration maths: Wilson interval and the 2x2, against hand-computed values."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.services.screening_ai_calibration import confusion, hidden_outcome, wilson_interval
from app.services.screening_assignment_states import AssignmentSnapshot
from app.services.screening_outcome import AssignmentState, CurrentDecision, CurrentRuling, Outcome

NOW = datetime(2026, 1, 1, tzinfo=UTC)


def test_wilson_matches_hand_computed_values() -> None:
    interval = wilson_interval(4, 5)  # 4 of 5
    assert interval is not None
    assert interval[0] == pytest.approx(0.376, abs=0.002)
    assert interval[1] == pytest.approx(0.964, abs=0.002)
    interval = wilson_interval(3, 5)
    assert interval is not None
    assert interval[0] == pytest.approx(0.231, abs=0.002)
    assert interval[1] == pytest.approx(0.882, abs=0.002)


def test_wilson_is_none_without_a_denominator() -> None:
    assert wilson_interval(0, 0) is None


def test_wilson_stays_inside_zero_and_one() -> None:
    low, high = wilson_interval(10, 10) or (None, None)
    assert low is not None and high is not None and 0 <= low < high <= 1
    low, high = wilson_interval(0, 10) or (None, None)
    assert low == 0 and high is not None and 0 < high < 1


def test_confusion_counts_include_or_maybe_as_positive_on_both_sides() -> None:
    pairs = [  # (human, ai)
        ("include", "include"),
        ("include", "maybe"),
        ("maybe", "exclude"),  # tp, tp, fn
        ("exclude", "exclude"),
        ("exclude", "exclude"),
        ("exclude", "exclude"),  # tn x3
        ("exclude", "include"),
        ("exclude", "maybe"),  # fp x2
    ]
    assert confusion(pairs) == (2, 1, 2, 3)  # (tp, fn, fp, tn): recall 2/3, specificity 3/5


def test_confusion_of_nothing_is_zeros() -> None:
    assert confusion([]) == (0, 0, 0, 0)


def _decision(*, visible: bool) -> CurrentDecision:
    return CurrentDecision(
        id=uuid4(),
        reviewer_id=uuid4(),
        decision="include",
        exclusion_reason=None,
        created_at=NOW,
        ai_visible_at_decision=visible,
    )


def _snapshot(
    decisions: tuple[CurrentDecision, ...],
    *,
    phase: str = "decided",
    kind: str = "consensus",
    ruling_visible: bool | None = None,
) -> AssignmentSnapshot:
    outcome = Outcome(kind, "include", None, False) if phase == "decided" else None  # type: ignore[arg-type]
    ruling = (
        None
        if ruling_visible is None
        else CurrentRuling(
            id=uuid4(),
            decision="include",
            exclusion_reason=None,
            created_at=NOW,
            decided_by=uuid4(),
            ai_visible_at_decision=ruling_visible,
        )
    )
    return AssignmentSnapshot(uuid4(), uuid4(), decisions, ruling, AssignmentState(phase, outcome))  # type: ignore[arg-type]


def test_hidden_outcome_needs_a_decided_record_made_with_the_ai_hidden() -> None:
    assert hidden_outcome(_snapshot((_decision(visible=False), _decision(visible=False)))) is True
    assert hidden_outcome(_snapshot((_decision(visible=False), _decision(visible=True)))) is False
    assert hidden_outcome(_snapshot((_decision(visible=False),), phase="pending")) is False
    assert hidden_outcome(_snapshot((_decision(visible=False),), phase="conflict")) is False


def test_an_arbitrated_outcome_is_judged_by_the_ruling_alone() -> None:
    exposed_decisions = (_decision(visible=True), _decision(visible=True))
    assert (
        hidden_outcome(_snapshot(exposed_decisions, kind="arbitrated", ruling_visible=False))
        is True
    )
    hidden_decisions = (_decision(visible=False), _decision(visible=False))
    assert (
        hidden_outcome(_snapshot(hidden_decisions, kind="arbitrated", ruling_visible=True)) is False
    )


def test_an_outcome_is_final_only_when_neither_write_path_is_open() -> None:
    from app.services.screening_assignment_states import outcome_is_final

    two = (_decision(visible=False), _decision(visible=False))
    assert outcome_is_final(_snapshot(two), "title_abstract", in_waiting_group=False) is True
    # a merge can reopen it
    assert outcome_is_final(_snapshot(two), "title_abstract", in_waiting_group=True) is False
    assert (
        outcome_is_final(_snapshot(two[:1]), "title_abstract", in_waiting_group=False) is False
    )  # one answer may be redecided
    assert (
        outcome_is_final(
            _snapshot(two, kind="arbitrated", ruling_visible=False),
            "title_abstract",
            in_waiting_group=False,
        )
        is False
    )
    assert (
        outcome_is_final(_snapshot(two, phase="conflict"), "title_abstract", in_waiting_group=False)
        is False
    )
    assert (
        outcome_is_final(_snapshot(two, phase="pending"), "title_abstract", in_waiting_group=False)
        is False
    )
