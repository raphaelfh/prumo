"""The PRISMA screening box: pure counting over derived assignment states."""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead
from app.services.prisma_service import ReportsBox, ScreeningBox, reports_box, screening_box
from app.services.screening_outcome import AssignmentState, Outcome

PENDING = AssignmentState("pending", None)
CONFLICT = AssignmentState("conflict", None)


def _decided(kind: str, decision: str, reason: str | None = None, differ: bool = False):
    return AssignmentState("decided", Outcome(kind, decision, reason, differ))  # type: ignore[arg-type]


def test_screening_box_counts_outcomes_only() -> None:
    states = [
        PENDING,
        CONFLICT,
        _decided("solo", "exclude", "Not ML"),
        _decided("solo", "exclude", "Not ML"),
        _decided("consensus", "exclude", None, differ=True),
        _decided("consensus", "exclude", None),
        _decided("consensus", "include"),
        _decided("consensus", "include"),
        _decided("arbitrated", "maybe"),
    ]

    assert screening_box(states) == ScreeningBox(
        decided=7,
        excluded=4,
        excluded_by_automation=0,
        kept_by_automation=0,
        excluded_by_reason={"Not ML": 2},
        excluded_reasons_differ=1,
        excluded_without_reason=1,
        sought_for_retrieval=3,
    )


def test_what_the_ai_alone_decided_is_counted_apart() -> None:
    box = screening_box(
        [_decided("ai", "exclude"), _decided("ai", "include"), _decided("solo", "exclude")]
    )

    assert (box.decided, box.excluded, box.sought_for_retrieval) == (3, 2, 1)
    assert (box.excluded_by_automation, box.kept_by_automation) == (1, 1)
    assert box.excluded_without_reason == 1


def test_pending_and_conflict_are_indistinguishable() -> None:
    only_one = ScreeningBox(
        decided=0,
        excluded=0,
        excluded_by_automation=0,
        kept_by_automation=0,
        excluded_by_reason={},
        excluded_reasons_differ=0,
        excluded_without_reason=0,
        sought_for_retrieval=0,
    )

    assert screening_box([PENDING]) == only_one
    assert screening_box([CONFLICT]) == only_one


def test_prisma_payload_has_one_in_progress_flag_and_no_pending_or_conflict_count() -> None:
    fields = set(PrismaCountsRead.model_fields)

    assert fields == {
        "identified",
        "identified_total",
        "duplicates_removed",
        "records_not_found",
        "other_removed",
        "externally_selected",
        "externally_selected_groups",
        "selected_outside",
        "selected_outside_groups",
        "screening_began",
        "screened",
        "not_yet_screened",
        "screened_decided",
        "excluded",
        "excluded_by_automation",
        "kept_by_automation",
        "excluded_by_reason",
        "excluded_reasons_differ",
        "excluded_without_reason",
        "sought_for_retrieval",
        "ta_included",
        "ta_maybe",
        "reports_not_retrieved",
        "reports_assessed",
        "reports_excluded_by_reason",
        "reports_included",
        "full_text_in_progress",
        "studies_included",
        "studies_reconciled_at",
        "studies_reconciled_reports",
        "studies_current_reports",
        "invariant_violations",
    }
    assert not [f for f in fields if "pending" in f or "conflict" in f]


def test_reports_box_arithmetic() -> None:
    states = [
        _decided("consensus", "include"),
        _decided("consensus", "include"),
        _decided("consensus", "exclude", "Wrong outcome"),
        _decided("solo", "not_retrieved"),
        PENDING,
        CONFLICT,
    ]

    assert reports_box(states) == ReportsBox(
        not_retrieved=1,
        assessed=3,
        excluded_by_reason={"Wrong outcome": 1},
        included=2,
        without_outcome=2,
    )
