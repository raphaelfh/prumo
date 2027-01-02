"""The PRISMA arithmetic identities that can break, asserted server-side (spec 5.10)."""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead, PrismaReasonCount
from app.services.prisma_invariants import invariant_violations


def _counts(**over: object) -> PrismaCountsRead:
    base: dict[str, object] = {
        "identified": [],
        "identified_total": 9,
        "duplicates_removed": 1,
        "records_not_found": 0,
        "other_removed": 1,
        "externally_selected": 0,
        "selected_outside": 0,
        "selected_outside_groups": [],
        "screening_began": True,
        "screened": 6,
        "not_yet_screened": 1,
        "screened_decided": 6,
        "excluded": 3,
        "excluded_by_automation": 0,
        "kept_by_automation": 0,
        "excluded_by_reason": [PrismaReasonCount(reason="wrong population", count=2)],
        "excluded_reasons_differ": 1,
        "excluded_without_reason": 0,
        "sought_for_retrieval": 3,
        "ta_included": 2,
        "ta_maybe": 1,
        "reports_not_retrieved": None,
        "reports_assessed": None,
        "reports_excluded_by_reason": None,
        "reports_included": None,
        "full_text_in_progress": None,
        "studies_included": None,
        "studies_reconciled_at": None,
        "studies_reconciled_reports": None,
        "studies_current_reports": None,
        "invariant_violations": [],
    }
    base.update(over)
    return PrismaCountsRead.model_construct(**base)  # type: ignore[arg-type]


def test_consistent_counts_have_no_violation() -> None:
    assert invariant_violations(_counts()) == []


def test_identified_total_must_equal_its_parts() -> None:
    assert invariant_violations(_counts(identified_total=11)) == ["identified_total"]


def test_records_not_yet_screened_are_a_part_of_the_total() -> None:
    assert invariant_violations(_counts(not_yet_screened=0)) == ["identified_total"]


def test_negative_removed_counts_are_violations() -> None:
    assert "duplicates_removed_negative" in invariant_violations(
        _counts(duplicates_removed=-1, identified_total=7)
    )
    assert "other_removed_negative" in invariant_violations(
        _counts(other_removed=-1, identified_total=7)
    )


def test_full_text_identity_is_checked_only_when_full_text_is_on() -> None:
    on = _counts(
        reports_assessed=3,
        reports_included=2,
        reports_excluded_by_reason=[PrismaReasonCount(reason="x", count=2)],
    )
    assert invariant_violations(on) == ["reports_assessed"]
    assert invariant_violations(_counts()) == []


def test_every_exclusion_is_of_a_person_or_of_the_ai() -> None:
    assert invariant_violations(_counts(excluded=5)) == ["excluded"]
    assert invariant_violations(_counts(excluded=5, excluded_by_automation=2)) == []
