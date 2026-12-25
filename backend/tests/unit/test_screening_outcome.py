"""Screening outcome derivation: the pure rules every screening read goes through."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from itertools import product
from uuid import UUID, uuid4

import pytest

from app.services.screening_outcome import (
    AssignmentState,
    CurrentDecision,
    CurrentRuling,
    Outcome,
    caller_status,
    derive_state,
    record_status,
    reveals_peers,
)
from app.services.screening_policy import PhasePolicy, PolicyChoice

A, B, C = uuid4(), uuid4(), uuid4()
_AT = datetime(2026, 1, 1, tzinfo=UTC)

# An answer is "include", "exclude:<reason>", "maybe" or "not_retrieved".
_TA = ("include", "exclude:A", "maybe")
_FT = ("include", "exclude:A", "exclude:B", "not_retrieved")


def _policy(*decides: str) -> PhasePolicy:
    """One choice a day from ``_AT`` on, oldest first."""
    return PhasePolicy(
        tuple(PolicyChoice(None, d, _AT + timedelta(days=i)) for i, d in enumerate(decides))  # type: ignore[arg-type]
    )


def _d(reviewer: UUID, answer: str, day: float = 0.5) -> CurrentDecision:
    decision, _, reason = answer.partition(":")
    return CurrentDecision(
        id=uuid4(),
        reviewer_id=reviewer,
        decision=decision,  # type: ignore[arg-type]
        exclusion_reason=reason or None,
        created_at=_AT + timedelta(days=day),
    )


def _ruling(answer: str) -> CurrentRuling:
    decision, _, reason = answer.partition(":")
    return CurrentRuling(
        id=uuid4(),
        decision=decision,  # type: ignore[arg-type]
        exclusion_reason=reason or None,
        created_at=_AT + timedelta(days=1),
        decided_by=C,
    )


def _derive(
    policy: PhasePolicy,
    answers: list[CurrentDecision],
    ruling: CurrentRuling | None = None,
    *,
    full_text: bool = False,
    step: bool = True,
) -> AssignmentState:
    return derive_state(policy, answers, ruling, is_full_text=full_text, has_full_text=step)


def _read(state: AssignmentState) -> str:
    """ "pending", "conflict", or the decided outcome's decision."""
    return state.outcome.decision if state.outcome else state.phase


# (first, second) -> (with a full-text step, without one)
_TA_PAIRS = {
    ("include", "include"): ("include", "include"),
    ("include", "exclude:A"): ("conflict", "conflict"),
    ("include", "maybe"): ("maybe", "conflict"),
    ("exclude:A", "include"): ("conflict", "conflict"),
    ("exclude:A", "exclude:A"): ("exclude", "exclude"),
    ("exclude:A", "maybe"): ("conflict", "conflict"),
    ("maybe", "include"): ("maybe", "conflict"),
    ("maybe", "exclude:A"): ("conflict", "conflict"),
    ("maybe", "maybe"): ("maybe", "conflict"),
}
_FT_PAIRS = {
    ("include", "include"): "include",
    ("include", "exclude:A"): "conflict",
    ("include", "exclude:B"): "conflict",
    ("include", "not_retrieved"): "conflict",
    ("exclude:A", "include"): "conflict",
    ("exclude:A", "exclude:A"): "exclude",
    ("exclude:A", "exclude:B"): "conflict",
    ("exclude:A", "not_retrieved"): "conflict",
    ("exclude:B", "include"): "conflict",
    ("exclude:B", "exclude:A"): "conflict",
    ("exclude:B", "exclude:B"): "exclude",
    ("exclude:B", "not_retrieved"): "conflict",
    ("not_retrieved", "include"): "conflict",
    ("not_retrieved", "exclude:A"): "conflict",
    ("not_retrieved", "exclude:B"): "conflict",
    ("not_retrieved", "not_retrieved"): "not_retrieved",
}


def test_the_pair_tables_cover_every_ordered_pair() -> None:
    assert set(_TA_PAIRS) == set(product(_TA, repeat=2))
    assert set(_FT_PAIRS) == set(product(_FT, repeat=2))


@pytest.mark.parametrize("step", [True, False], ids=["step", "no-step"])
@pytest.mark.parametrize("pair", _TA_PAIRS, ids="+".join)
def test_two_answers_at_title_abstract(pair: tuple[str, str], step: bool) -> None:
    answers = [_d(A, pair[0]), _d(B, pair[1])]

    state = _derive(_policy("two_people"), answers, step=step)

    assert _read(state) == _TA_PAIRS[pair][0 if step else 1]
    if state.outcome:
        assert state.outcome.kind == "consensus"


@pytest.mark.parametrize("pair", _FT_PAIRS, ids="+".join)
def test_two_answers_at_full_text(pair: tuple[str, str]) -> None:
    state = _derive(_policy("two_people"), [_d(A, pair[0]), _d(B, pair[1])], full_text=True)

    assert _read(state) == _FT_PAIRS[pair]
    if _FT_PAIRS[pair] == "exclude":
        assert state.outcome == Outcome("consensus", "exclude", pair[0][-1], False)


def test_title_abstract_exclusions_may_differ_in_reason() -> None:
    state = _derive(_policy("two_people"), [_d(A, "exclude:A"), _d(B, "exclude:B")])

    assert state.outcome == Outcome("consensus", "exclude", None, True)


@pytest.mark.parametrize(
    ("answer", "step", "full_text", "expected"),
    [
        ("include", True, False, "include"),
        ("include", False, False, "include"),
        ("exclude:A", True, False, "exclude"),
        ("exclude:A", False, False, "exclude"),
        ("maybe", True, False, "maybe"),
        ("maybe", False, False, "conflict"),
        ("include", True, True, "include"),
        ("exclude:A", True, True, "exclude"),
        ("exclude:B", True, True, "exclude"),
        ("not_retrieved", True, True, "not_retrieved"),
    ],
)
def test_one_answer(answer: str, step: bool, full_text: bool, expected: str) -> None:
    state = _derive(_policy("one_person"), [_d(A, answer)], step=step, full_text=full_text)

    assert _read(state) == expected
    if state.outcome:
        assert state.outcome.kind == "solo"
    assert _derive(
        _policy("two_people"), [_d(A, answer)], step=step, full_text=full_text
    ) == AssignmentState("pending", None)


@pytest.mark.parametrize(
    ("third", "expected"), [("include", "include"), ("maybe", "maybe"), ("exclude:A", "conflict")]
)
def test_a_third_answer_counts(third: str, expected: str) -> None:
    answers = [_d(A, "include"), _d(B, "include"), _d(C, third)]

    assert _read(_derive(_policy("two_people"), answers)) == expected


@pytest.mark.parametrize("policy", [_policy(), _policy("none")], ids=["unset", "off"])
def test_a_phase_nobody_chose_is_pending(policy: PhasePolicy) -> None:
    assert _derive(policy, [_d(A, "include")]) == AssignmentState("pending", None)


@pytest.mark.parametrize(
    ("answer", "step", "full_text", "expected"),
    [
        ("include", True, False, "include"),
        ("include", False, False, "include"),
        ("exclude:A", True, False, "exclude"),
        ("exclude:A", False, False, "exclude"),
        ("maybe", True, False, "maybe"),
        ("maybe", False, False, "conflict"),
        ("include", True, True, "include"),
        ("exclude:B", True, True, "exclude"),
        ("not_retrieved", True, True, "not_retrieved"),
    ],
)
def test_a_ruling_wins_except_a_maybe_with_no_full_text_step(
    answer: str, step: bool, full_text: bool, expected: str
) -> None:
    answers = [_d(A, "include"), _d(B, "exclude:A")]

    state = _derive(_policy("two_people"), answers, _ruling(answer), step=step, full_text=full_text)

    assert _read(state) == expected
    if state.outcome:
        assert state.outcome.kind == "arbitrated"


@pytest.mark.parametrize("history", [("one_person", "two_people"), ("two_people", "one_person")])
@pytest.mark.parametrize("full_text", [False, True], ids=["title-abstract", "full-text"])
@pytest.mark.parametrize("day", [0.5, 1.5], ids=["first-choice", "second-choice"])
def test_no_decided_record_changes_with_later_choices(
    history: tuple[str, str], full_text: bool, day: float
) -> None:
    """one-two-one and two-one-two over every single answer and every pair."""
    choices = (*history, history[0])
    values = _FT if full_text else _TA
    records = [(v,) for v in values] + list(product(values, repeat=2))
    for record, step in product(records, (True, False)):
        answers = [_d(r, v, day) for r, v in zip((A, B), record, strict=False)]
        decided = None
        for length in range(int(day) + 1, len(choices) + 1):
            state = _derive(_policy(*choices[:length]), answers, step=step, full_text=full_text)
            assert decided in (None, state), (record, step, choices[:length])
            decided = state if state.outcome else None


_PENDING = AssignmentState("pending", None)
_CONFLICT = AssignmentState("conflict", None)
_HELD = AssignmentState("held", None)
_DECIDED = AssignmentState("decided", Outcome("consensus", "include", None, False))


def test_caller_status() -> None:
    assert caller_status(_PENDING, seated=True, is_arbitrator=False, can_review=True) == (
        "awaiting_others"
    )
    assert caller_status(_PENDING, seated=False, is_arbitrator=False, can_review=True) == (
        "awaiting_me"
    )
    assert caller_status(_PENDING, seated=False, is_arbitrator=False, can_review=False) == (
        "awaiting_others"
    )
    assert caller_status(_CONFLICT, seated=False, is_arbitrator=True, can_review=True) == (
        "conflict"
    )
    assert caller_status(_CONFLICT, seated=True, is_arbitrator=False, can_review=True) == (
        "conflict"
    )
    assert caller_status(_CONFLICT, seated=False, is_arbitrator=False, can_review=True) == (
        "awaiting_others"
    )
    assert caller_status(_CONFLICT, seated=True, is_arbitrator=False, can_review=False) == (
        "awaiting_others"
    )
    assert caller_status(_DECIDED, seated=True, is_arbitrator=False, can_review=True) == "decided"


def test_a_seated_arbitrator_sees_their_own_conflict() -> None:
    assert caller_status(_CONFLICT, seated=True, is_arbitrator=True, can_review=True) == "conflict"
    assert caller_status(_DECIDED, seated=True, is_arbitrator=True, can_review=True) == "decided"


@pytest.mark.parametrize(
    ("state", "seated", "is_arbitrator", "can_review", "revealed"),
    [
        (_CONFLICT, False, True, True, True),
        (_CONFLICT, False, False, True, False),
        (_CONFLICT, True, True, True, True),
        (_CONFLICT, True, False, True, True),
        (_CONFLICT, True, False, False, False),
        (_PENDING, False, True, True, False),
        (_PENDING, True, True, True, False),
        (_PENDING, False, False, True, False),
        (_HELD, True, True, True, False),
        (_HELD, False, True, True, False),
        (_DECIDED, False, True, True, True),
        (_DECIDED, True, True, True, True),
        (_DECIDED, True, False, True, True),
    ],
    ids=[
        "conflict-arbitrator",
        "conflict-reviewer",
        "conflict-seated-arbitrator",
        "conflict-seated-reviewer",
        "conflict-seated-viewer",
        "pending-arbitrator",
        "pending-seated-arbitrator",
        "pending-reviewer",
        "held-seated-arbitrator",
        "held-arbitrator",
        "decided-arbitrator",
        "decided-seated-arbitrator",
        "decided-seated-reviewer",
    ],
)
def test_reveals_peers(
    state: AssignmentState, seated: bool, is_arbitrator: bool, can_review: bool, revealed: bool
) -> None:
    assert (
        reveals_peers(state, seated=seated, is_arbitrator=is_arbitrator, can_review=can_review)
        is revealed
    )


def _decided(decision: str) -> AssignmentState:
    return AssignmentState("decided", Outcome("consensus", decision, None, False))  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("state", "seated", "is_arbitrator", "can_review", "expected"),
    [
        (_decided("include"), True, False, True, "included"),
        (_decided("exclude"), False, False, True, "excluded"),
        (_decided("maybe"), False, False, False, "maybe"),
        (_decided("not_retrieved"), False, False, True, "not_retrieved"),
        (_PENDING, False, False, True, "to_screen"),
        (_PENDING, True, False, True, "waiting"),
        (_PENDING, False, False, False, "in_review"),
        (_CONFLICT, False, True, True, "conflict"),
        (_CONFLICT, True, True, True, "conflict"),
        (_CONFLICT, True, False, True, "conflict"),
        (_CONFLICT, True, False, False, "waiting"),
        (_CONFLICT, False, False, True, "in_review"),
    ],
    ids=[
        "decided-include",
        "decided-exclude",
        "decided-maybe",
        "decided-not-retrieved",
        "pending-unseated-reviewer",
        "pending-seated",
        "pending-viewer",
        "conflict-unseated-arbitrator",
        "conflict-seated-arbitrator",
        "conflict-seated-reviewer",
        "conflict-seated-viewer",
        "conflict-unseated-non-arbitrator",
    ],
)
def test_record_status(
    state: AssignmentState, seated: bool, is_arbitrator: bool, can_review: bool, expected: str
) -> None:
    assert (
        record_status(state, seated=seated, is_arbitrator=is_arbitrator, can_review=can_review)
        == expected
    )
