from app.schemas.screening_ai import CriterionSnapshot
from app.services.screening_ai_snapshot import snapshot_criteria


def test_numbers_inclusion_then_exclusion_continuously() -> None:
    assert snapshot_criteria(["Adults", "Sepsis"], ["Animal study", "Case report"]) == [
        CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
        CriterionSnapshot(n=2, kind="inclusion", text="Sepsis"),
        CriterionSnapshot(n=3, kind="exclusion", text="Animal study"),
        CriterionSnapshot(n=4, kind="exclusion", text="Case report"),
    ]


def test_blank_entries_are_dropped_before_numbering() -> None:
    assert [c.n for c in snapshot_criteria(["Adults", "  "], ["", "Animal study"])] == [1, 2]


def test_only_exclusion_criteria_start_at_one() -> None:
    assert snapshot_criteria([], ["Animal study"]) == [
        CriterionSnapshot(n=1, kind="exclusion", text="Animal study")
    ]


def test_no_criteria_is_an_empty_snapshot() -> None:
    assert snapshot_criteria([], [" "]) == []
