"""The line of the AI match, from the matches of the kept records."""

from __future__ import annotations

from app.services.screening_ai_line import line_of, suggested_line


def test_58_kept_give_56_above() -> None:
    line = line_of(list(range(20, 78)), by_hand=None)
    assert (line.value, line.suggested, line.kept, line.kept_above) == (22, 22, 58, 56)


def test_no_line_under_10() -> None:
    assert suggested_line([50] * 9) is None
    assert suggested_line([50] * 10) == 50
    assert line_of([50] * 9, None).value is None


def test_ties_stand_above() -> None:
    kept = [10] * 5 + [80] * 95
    line = line_of(kept, None)
    assert (line.value, line.kept_above) == (80, 95)
    assert line_of([10] * 6 + [80] * 94, None).kept_above == 100


def test_order_does_not_matter() -> None:
    kept = [90, 3, 55, 41, 8, 77, 60, 12, 99, 31]
    assert suggested_line(kept) == suggested_line(sorted(kept)) == 3


def test_by_hand_wins_and_the_suggested_one_stays_known() -> None:
    line = line_of(list(range(20, 78)), by_hand=50)
    assert (line.value, line.by_hand, line.suggested, line.kept_above) == (50, True, 22, 28)


def test_few_kept_records_are_not_told_apart_by_moving_the_line() -> None:
    assert line_of([42], by_hand=42).kept_above is None
    assert line_of([42], by_hand=43).kept_above is None
