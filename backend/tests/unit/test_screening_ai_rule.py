"""What the AI alone would decide about a record, and what a check of ten can say of it."""

from __future__ import annotations

import itertools
from datetime import UTC, datetime
from math import comb
from typing import Any
from uuid import uuid4

import pytest

from app.schemas.screening_match import CheckedFinding, MatchCriterion
from app.services.screening_ai_checks import shown_side, speaks_against
from app.services.screening_ai_results import Reading
from app.services.screening_ai_rule import ai_decision, shown_percent, upper_bound

# --- the bound ------------------------------------------------------------------------

#: Dropped of 10 kept: the exact bound in percent, and the one shown.
ROWS_OF_TEN = [
    (0, 25.887, 26),
    (1, 39.416, 40),
    (2, 50.690, 51),
    (3, 60.662, 61),
    (4, 69.646, 70),
    (5, 77.756, 78),
    (6, 84.997, 85),
    (7, 91.274, 92),
    (8, 96.323, 97),
    (9, 99.488, 100),
    (10, 100.0, 100),
]


@pytest.mark.parametrize(("dropped", "exact", "shown"), ROWS_OF_TEN)
def test_the_bound_of_every_row_of_ten(dropped: int, exact: float, shown: int) -> None:
    bound = upper_bound(dropped, 10)

    assert round(100 * bound, 3) == exact
    assert shown_percent(bound) == shown


def test_one_of_eleven_is_36_436() -> None:
    bound = upper_bound(1, 11)

    assert round(100 * bound, 3) == 36.436
    assert shown_percent(bound) == 37


def test_none_of_thirty_is_9_503() -> None:
    assert round(100 * upper_bound(0, 30), 3) == 9.503


def test_the_two_hand_equations_hold() -> None:
    none, one = upper_bound(0, 10), upper_bound(1, 10)

    assert none == pytest.approx(1 - 0.05 ** (1 / 10), abs=1e-12)
    assert (1 - one) ** 9 * (1 + 9 * one) == pytest.approx(0.05, abs=1e-12)


@pytest.mark.parametrize("kept", [1, 10, 30])
def test_all_dropped_is_100(kept: int) -> None:
    assert upper_bound(kept, kept) == 1
    assert shown_percent(1.0) == 100


def test_a_whole_percent_is_not_rounded_further() -> None:
    # 100 * 0.07 is 7.000000000000001 in floating point.
    assert [shown_percent(percent / 100) for percent in range(101)] == list(range(101))
    assert shown_percent(0.0700001) == 8


@pytest.mark.parametrize(("dropped", "kept"), [(0, 0), (11, 10), (-1, 10)])
def test_wrong_input_is_refused(dropped: int, kept: int) -> None:
    with pytest.raises(ValueError, match="dropped"):
        upper_bound(dropped, kept)


def test_the_bound_misses_at_most_5_percent() -> None:
    """Ten kept records drawn from every pool with 10 to 60 of them, by exact counts: how
    often the percent shown is below the share the AI would drop of the whole pool."""
    shown = [shown_percent(upper_bound(dropped, 10)) for dropped in range(11)]
    for pool in range(10, 61):
        for would_drop in range(pool + 1):
            draws_that_miss = sum(
                comb(would_drop, seen) * comb(pool - would_drop, 10 - seen)
                for seen in range(11)
                if shown[seen] * pool < 100 * would_drop
            )
            assert 20 * draws_that_miss <= comb(pool, 10), (pool, would_drop)


# --- the decision ---------------------------------------------------------------------

INCLUSION = MatchCriterion(id="1-a", kind="inclusion", text="Randomised trial")
EXCLUSION = MatchCriterion(id="1-b", kind="exclusion", text="Animal study")


def _finding(criterion: MatchCriterion, verdict: str) -> CheckedFinding:
    """``lost:met`` is a verdict of Met whose quote was not found."""
    said = verdict.removeprefix("lost:") if verdict.startswith("lost:") else None
    return CheckedFinding.model_validate(
        {
            "id": criterion.id,
            "verdict": "unclear" if said else verdict,
            "quotes": [],
            "lost": said is not None,
            "said": said,
        }
    )


def _reading(
    side: str | None, *verdicts: tuple[MatchCriterion, str], outcome: str = "read", match: int = 50
) -> Reading:
    fields: dict[str, Any] = {
        "id": uuid4(),
        "assignment_id": uuid4(),
        "at": datetime(2026, 12, 28, tzinfo=UTC),
        "outcome": outcome,
        "input_hash": "text",
        "match": match if outcome == "read" else None,
        "side": side,
        "run": None,  # the rule reads nothing of the run
        "findings": tuple((_finding(c, verdict), c) for c, verdict in verdicts),
    }
    return Reading(**fields)


IN_MET, IN_NOT_MET, IN_UNCLEAR = ((INCLUSION, verdict) for verdict in ("met", "not_met", "unclear"))
EX_MET, EX_NOT_MET, EX_SILENT, EX_UNCLEAR = (
    (EXCLUSION, verdict) for verdict in ("met", "not_met", "not_mentioned", "unclear")
)

DECISIONS = [
    # side, findings, decision
    ("exclude", [IN_NOT_MET, EX_SILENT], "exclude"),
    ("exclude", [IN_MET, EX_MET], "exclude"),
    ("exclude", [IN_MET, EX_SILENT], "person"),  # nothing speaks against
    ("exclude", [(INCLUSION, "lost:not_met"), EX_SILENT], "person"),
    ("exclude", [IN_MET, (EXCLUSION, "lost:met")], "person"),
    ("exclude", [IN_NOT_MET, (EXCLUSION, "lost:met")], "exclude"),  # one quote was found
    ("exclude", [IN_UNCLEAR, EX_MET], "exclude"),  # half
    ("exclude", [IN_UNCLEAR, IN_UNCLEAR, EX_MET], "person"),  # more than half
    ("include", [IN_MET, EX_SILENT], "include"),
    ("include", [IN_MET, EX_NOT_MET], "include"),
    ("include", [IN_MET, EX_UNCLEAR], "include"),  # half
    ("include", [IN_MET, IN_UNCLEAR, EX_UNCLEAR], "person"),  # more than half
    ("include", [IN_NOT_MET, EX_SILENT], "person"),
    ("include", [IN_MET, EX_MET], "person"),
    ("include", [IN_MET, (INCLUSION, "lost:met"), EX_SILENT], "person"),
    ("unsure", [IN_NOT_MET, EX_MET], "person"),
    ("unsure", [IN_MET, EX_SILENT], "person"),
]


@pytest.mark.parametrize(("side", "verdicts", "decision"), DECISIONS)
def test_ai_decision(side: str, verdicts: list[tuple[MatchCriterion, str]], decision: str) -> None:
    assert ai_decision(_reading(side, *verdicts)) == decision


@pytest.mark.parametrize("outcome", ["failed", "no_abstract"])
def test_a_record_without_a_result_is_left_to_a_person(outcome: str) -> None:
    assert ai_decision(_reading(None, outcome=outcome)) == "person"


@pytest.mark.parametrize(("side", "verdicts", "decision"), DECISIONS)
def test_a_match_or_a_line_never_changes_it(
    side: str, verdicts: list[tuple[MatchCriterion, str]], decision: str
) -> None:
    decided = {ai_decision(_reading(side, *verdicts, match=match)) for match in range(101)}

    assert decided == {decision}


def test_shown_side_is_unchanged() -> None:
    """Every reading of up to three criteria, against the rule as it was written before its
    shared part was taken out."""
    criteria = [INCLUSION, INCLUSION, EXCLUSION]
    verdicts = ("met", "not_met", "unclear", "not_mentioned", "lost:met", "lost:not_met")
    for count, side in itertools.product(range(4), ("include", "exclude", "unsure")):
        asked = criteria[:count]
        for given, match in itertools.product(
            itertools.product(verdicts, repeat=count), (0, 49, 50, 100)
        ):
            findings = [_finding(c, v) for c, v in zip(asked, given, strict=True)]
            unclear = sum(f.verdict == "unclear" for f in findings)
            against = any(speaks_against(f, c) for f, c in zip(findings, asked, strict=True))
            lost = any(f.lost for f in findings)
            expected = "unsure"
            if 2 * unclear <= count:
                if side == "exclude" and against and match < 50:
                    expected = "exclude"
                if side == "include" and not against and not lost and match >= 50:
                    expected = "include"

            assert shown_side(side, findings, asked, match) == expected  # type: ignore[arg-type]
