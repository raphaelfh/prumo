"""Screening outcome derivation: pure rules over each reviewer's current decision.

Nothing here touches the database. ``derive_state`` turns the current decisions, the latest
ruling, what the AI decided alone and the history of who decides into a phase and an outcome;
``caller_status`` and
``reveals_peers`` decide what one caller is told about it; ``record_status``
is the records list's reading of ``caller_status``. ``reveals_peers`` is
THE blind-review rule: every read that could show another reviewer's decision
asks it.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from app.schemas.screening import (
    ScreeningCallerStatus,
    ScreeningDecisionValue,
    ScreeningOutcomeKind,
    ScreeningRecordStatus,
)
from app.services.screening_policy import PhasePolicy

# THE hold. Two or more answers on one record are held, with no outcome, until each is settled:
# ``HOLD`` old, or followed by its author's next answer on another record of the phase. Until
# then its author may undo it, and nothing they read tells whether the colleague answered.
# Accepted limit: after a change to one person during a hold, for at most ``HOLD`` the record
# reads decided when the colleague has not answered and waiting when they have. PRISMA's
# ``screened`` counts every record with an answer, held or not, so after an undo it tells that
# the colleague answered, not what. A released record is held again if the next answer's record is deleted
# within ``HOLD``.
HOLD = timedelta(minutes=5)


@dataclass(frozen=True, slots=True)
class CurrentDecision:
    """One reviewer's latest decision on one assignment.

    ``rationale`` and ``sorting_version`` play no part in the derivation; they ride along so
    a read that shows the one, or counts the other, needs no second query. No response gives
    ``sorting_version`` of an answer.
    """

    id: UUID
    reviewer_id: UUID
    decision: ScreeningDecisionValue
    exclusion_reason: str | None
    created_at: datetime
    rationale: str | None = None
    sorting_version: int | None = None  # see ``ScreeningDecision.sorting_version``
    settled: bool = True  # past the hold, computed in SQL by ``current_decisions``


@dataclass(frozen=True, slots=True)
class CurrentRuling:
    """The latest arbitration on one assignment."""

    id: UUID
    decision: ScreeningDecisionValue
    exclusion_reason: str | None
    created_at: datetime
    decided_by: UUID
    rationale: str | None = None


@dataclass(frozen=True, slots=True)
class AiDecision:
    """What the AI decided alone about one record, after a random check was accepted."""

    id: UUID
    check_id: UUID
    decision: Literal["include", "exclude"]
    criterion: str | None  # of an exclusion
    created_at: datetime
    withdrawn_at: datetime | None = None

    def stood_at(self, moment: datetime) -> bool:
        """Whether it was made by then and not taken back yet."""
        return self.created_at <= moment and (
            self.withdrawn_at is None or moment < self.withdrawn_at
        )


@dataclass(frozen=True, slots=True)
class Outcome:
    kind: ScreeningOutcomeKind
    decision: ScreeningDecisionValue
    exclusion_reason: str | None
    reasons_differ: bool


@dataclass(frozen=True, slots=True)
class AssignmentState:
    phase: Literal["pending", "held", "conflict", "decided"]
    outcome: Outcome | None


_PENDING = AssignmentState("pending", None)
_HELD = AssignmentState("held", None)
CONFLICT = AssignmentState("conflict", None)


def is_include(state: AssignmentState) -> bool:
    """THE included-outcome test: a decided state whose outcome is ``include``.

    Pending, conflict, maybe, exclude and not_retrieved are never included, so
    a conflict reads like a pending record. Every included count and set asks this.
    """
    return state.outcome is not None and state.outcome.decision == "include"


def is_exclude(state: AssignmentState) -> bool:
    """THE excluded-outcome test: a decided state whose outcome is ``exclude``."""
    return state.outcome is not None and state.outcome.decision == "exclude"


def by_people(state: AssignmentState) -> bool:
    """THE test of an outcome that people reached. What compares the AI with people, or learns
    from them, asks it: an AI outcome says nothing of the AI."""
    return state.outcome is not None and state.outcome.kind != "ai"


def is_kept(state: AssignmentState) -> bool:
    """THE title/abstract outcome that goes on to full text: include or maybe."""
    return state.outcome is not None and state.outcome.decision in ("include", "maybe")


def derive_state(
    phase: PhasePolicy,
    decisions: Sequence[CurrentDecision],
    ruling: CurrentRuling | None,
    *,
    is_full_text: bool,
    has_full_text: bool,
    ai: AiDecision | None = None,
    one_is_enough: bool = False,
) -> AssignmentState:
    """The assignment's phase and outcome; ``decisions`` holds each reviewer's counted answer.

    ``phase`` is the history of who decides in the record's phase: the answers needed are
    the fewest asked since the newest one (``needed_since``), so a later choice reopens
    nothing. A ruling wins, except a Maybe with no full-text step, which is a conflict.
    Without one, a pair's answers are held until all are settled (``HOLD``).

    ``ai`` is the standing decision of the AI where it may speak (``LoadedAssignments.states``).
    It counts only without an answer or a ruling, and an include only with a full-text step,
    where people read the report. ``one_is_enough``: one stood when an answer here was given.
    """
    if phase.current in (None, "none"):
        return _PENDING
    if ruling is not None:
        if ruling.decision == "maybe" and not has_full_text:
            return CONFLICT
        return AssignmentState(
            "decided", Outcome("arbitrated", ruling.decision, ruling.exclusion_reason, False)
        )
    if len(decisions) > 1 and not all(d.settled for d in decisions):
        return _HELD
    if not decisions:
        if ai is None or (ai.decision == "include" and not has_full_text):
            return _PENDING
        return AssignmentState("decided", Outcome("ai", ai.decision, None, False))
    if not one_is_enough and len(decisions) < phase.needed_since(
        max(d.created_at for d in decisions)
    ):
        return _PENDING
    values = {d.decision for d in decisions}
    reasons = {d.exclusion_reason for d in decisions}
    differ = len(reasons) > 1
    decision: ScreeningDecisionValue
    if values == {"exclude"} and not (is_full_text and differ):
        decision = "exclude"
    elif is_full_text:
        if len(values) != 1 or values == {"exclude"}:
            return CONFLICT
        decision = next(iter(values))
    elif "exclude" in values or (not has_full_text and "maybe" in values):
        return CONFLICT
    else:
        decision = "maybe" if "maybe" in values else "include"
    kind: ScreeningOutcomeKind = "solo" if len(decisions) == 1 else "consensus"
    reason = None if differ else next(iter(reasons))
    return AssignmentState("decided", Outcome(kind, decision, reason, differ))


def caller_status(
    state: AssignmentState,
    *,
    seated: bool,
    is_arbitrator: bool,
    can_review: bool,
) -> ScreeningCallerStatus:
    """What the assignment asks of the caller; ``seated`` = the caller has a decision on it.

    A conflict shows to an arbitrator and to the reviewers who answered it; anyone else
    reads ``awaiting_others``, so learns of no disagreement. A viewer is never asked to
    act. A held record reads ``awaiting_others`` to everybody.
    """
    if state.outcome is not None:
        return "decided"
    if state.phase == "held":
        return "awaiting_others"
    if state.phase == "conflict":
        return "conflict" if is_arbitrator or (seated and can_review) else "awaiting_others"
    return "awaiting_me" if can_review and not seated else "awaiting_others"


_DECIDED_STATUS: dict[ScreeningDecisionValue, ScreeningRecordStatus] = {
    "include": "included",
    "exclude": "excluded",
    "maybe": "maybe",
    "not_retrieved": "not_retrieved",
}


def record_status(
    state: AssignmentState,
    *,
    seated: bool,
    is_arbitrator: bool,
    can_review: bool,
) -> ScreeningRecordStatus:
    """The records-list status of a record for one caller, through ``caller_status``.

    ``awaiting_others`` splits on the seat rule: ``waiting`` for a caller who
    decided, ``in_review`` for anyone else, so a conflict never shows to a
    reviewer as anything but those two.
    """
    status = caller_status(state, seated=seated, is_arbitrator=is_arbitrator, can_review=can_review)
    if status == "decided":
        assert state.outcome is not None  # caller_status answers decided only with an outcome
        return _DECIDED_STATUS[state.outcome.decision]
    if status == "awaiting_me":
        return "to_screen"
    if status == "conflict":
        return "conflict"
    return "waiting" if seated else "in_review"


def reveals_peers(
    state: AssignmentState, *, seated: bool, is_arbitrator: bool, can_review: bool
) -> bool:
    """THE blind-review rule: peers show once there is an outcome, or in conflict to whom
    ``caller_status`` shows the conflict."""
    return state.outcome is not None or (
        caller_status(state, seated=seated, is_arbitrator=is_arbitrator, can_review=can_review)
        == "conflict"
    )
