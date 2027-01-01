"""Live screening assignments, derived, and what may still be done to one.

``load_assignments`` and ``LoadedAssignments.states`` are THE one place that loads and
derives assignment state (``assignment_states`` does both); the review, arbitration,
preview and PRISMA reads all go through them. The ``may_*`` rules are read off a snapshot.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningDecision,
)
from app.models.screening_ai import ScreeningAiDecision
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.screening import ScreeningPhase
from app.services.screening_merged_answers import (
    MergedAnswers,
    copies_need_second_look,
    differs,
    load_merged_answers,
    ruled_while_merged,
)
from app.services.screening_outcome import (
    CONFLICT,
    HOLD,
    AiDecision,
    AssignmentState,
    CurrentDecision,
    CurrentRuling,
    derive_state,
    is_kept,
)
from app.services.screening_policy import PhasePolicy, ProjectPolicy


@dataclass(frozen=True, slots=True)
class AssignmentSnapshot:
    assignment_id: UUID
    article_id: UUID
    decisions: tuple[CurrentDecision, ...]
    ruling: CurrentRuling | None
    state: AssignmentState
    copies_differ: bool = False
    """Decided, but a removed copy was answered differently and nobody has settled it since;
    ``state`` is then ``conflict``."""
    settled_after_merge: bool = False
    """The answers alone decide the record, a removed copy differed from that, and the ruling
    was made with the copy merged in."""
    ai: AiDecision | None = None
    """The decision of the AI alone that gives the record its outcome."""

    def seats(self, reviewer_id: UUID) -> bool:
        """THE seat rule: ``reviewer_id`` has a decision on this record."""
        return any(d.reviewer_id == reviewer_id for d in self.decisions)

    @property
    def reached_at(self) -> datetime:
        """When the record got the outcome it has: by its ruling, else by its last answer, else
        by the AI."""
        if self.ruling is not None:
            return self.ruling.created_at
        if self.ai is not None:
            return self.ai.created_at
        return max(d.created_at for d in self.decisions)


def may_join(snapshot: AssignmentSnapshot, reviewer_id: UUID) -> bool:
    """Someone without a counted answer may add one only while the record is pending, or only
    the AI decided it."""
    return not snapshot.seats(reviewer_id) and (
        snapshot.state.phase == "pending" or snapshot.ai is not None
    )


def may_redecide(snapshot: AssignmentSnapshot, policy: PhasePolicy, reviewer_id: UUID) -> bool:
    """A reviewer may replace their answer: one answer is needed now, it is the record's only
    answer, and there is no ruling. Not while a removed copy differs: the same answer again
    would settle nothing (``may_rule`` does)."""
    return (
        policy.required == 1
        and snapshot.ruling is None
        and not snapshot.copies_differ
        and [d.reviewer_id for d in snapshot.decisions] == [reviewer_id]
    )


def may_rule(
    snapshot: AssignmentSnapshot, phase: ScreeningPhase, *, seated: bool, is_arbitrator: bool
) -> bool:
    """One who answered the record, or an arbitrator, may record what was agreed: in
    conflict, a re-ruling, or a full-text PDF found later."""
    outcome = snapshot.state.outcome
    return (seated or is_arbitrator) and (
        snapshot.state.phase == "conflict"
        or (outcome is not None and outcome.kind == "arbitrated")
        or (phase == FULL_TEXT and outcome is not None and outcome.decision == "not_retrieved")
    )


def may_undo(snapshot: AssignmentSnapshot) -> bool:
    """The author of an answer may take it back: no ruling, and it is the only counted answer
    or the record is held. At title/abstract no full-text answer either (the service asks).

    So a refusal only meets somebody to whom the outcome or the difference already shows.
    Accepted limit: one person's outcome shows to the team, so if it is withdrawn and two
    people decide by then, the second may have seen the first answer.
    """
    return snapshot.ruling is None and (
        len(snapshot.decisions) == 1 or snapshot.state.phase == "held"
    )


def may_end_outcome(
    snapshot: AssignmentSnapshot, phase: ScreeningPhase, reviewer_id: UUID, *, is_arbitrator: bool
) -> bool:
    """Somebody who reviews may end the outcome the record has now: by taking back or replacing
    their answer (``may_redecide`` is part of ``may_undo``), or by a ruling."""
    seated = snapshot.seats(reviewer_id)
    return (seated and may_undo(snapshot)) or may_rule(
        snapshot, phase, seated=seated, is_arbitrator=is_arbitrator
    )


def _current_decision(row: ScreeningDecision, settled: bool) -> CurrentDecision:
    return CurrentDecision(
        id=row.id,
        reviewer_id=row.reviewer_id,
        decision=row.decision,  # type: ignore[arg-type]  # CHECK-constrained text
        exclusion_reason=row.exclusion_reason,
        created_at=row.created_at,
        rationale=row.rationale,
        sorting_version=row.sorting_version,
        settled=settled,
    )


def _ai_decisions(rows: Sequence[ScreeningAiDecision]) -> dict[UUID, tuple[AiDecision, ...]]:
    """What the AI decided about each record, taken back or not."""
    withdrawn = {row.withdraws_id: row.created_at for row in rows if row.decision == "withdrawn"}
    made: dict[UUID, list[AiDecision]] = defaultdict(list)
    for row in rows:
        if row.decision != "withdrawn":
            made[row.assignment_id].append(
                AiDecision(
                    id=row.id,
                    check_id=row.check_id,
                    decision=row.decision,  # type: ignore[arg-type]  # CHECK-constrained text
                    criterion=row.criterion,
                    created_at=row.created_at,
                    withdrawn_at=withdrawn.get(row.id),
                )
            )
    return {assignment_id: tuple(found) for assignment_id, found in made.items()}


def _current_ruling(row: ScreeningArbitration) -> CurrentRuling:
    return CurrentRuling(
        id=row.id,
        decision=row.decision,  # type: ignore[arg-type]  # CHECK-constrained text
        exclusion_reason=row.exclusion_reason,
        created_at=row.created_at,
        decided_by=row.decided_by,
        rationale=row.rationale,
    )


@dataclass(frozen=True, slots=True)
class LoadedAssignments:
    """Live assignments with their answers and rulings, read once and derived under any
    history of who decides."""

    title_abstract: dict[UUID, UUID]  # article id -> assignment id
    full_text: dict[UUID, UUID]
    decisions: dict[UUID, tuple[CurrentDecision, ...]]  # by assignment id, oldest first
    rulings: dict[UUID, CurrentRuling]
    # Both the same whatever phase or subset was loaded, so a record has one state everywhere.
    merged: MergedAnswers = field(default_factory=dict)
    answered_at_full_text: frozenset[UUID] = frozenset()  # of the records in ``merged``
    ai: dict[UUID, tuple[AiDecision, ...]] = field(default_factory=dict)  # by assignment id
    selected: frozenset[UUID] = frozenset()  # articles; read only where the AI excluded some

    def _ai_speaks(self, article_id: UUID, assignment_id: UUID) -> AiDecision | None:
        """The standing decision of the AI, where nothing a person did for this report wins: an
        answer to a removed copy, or, over an exclusion, a selection outside prumo. A copy's
        answer stops counting once the record has a full-text answer, as in
        ``copies_need_second_look``: people read the report because the AI kept it."""
        standing = next((d for d in self.ai.get(assignment_id, ()) if d.withdrawn_at is None), None)
        if standing is None:
            return None
        if (
            article_id,
            TITLE_ABSTRACT,
        ) in self.merged and article_id not in self.answered_at_full_text:
            return None
        if standing.decision == "exclude" and article_id in self.selected:
            return None
        return standing

    def states(
        self, phase: ScreeningPhase, policy: ProjectPolicy
    ) -> dict[UUID, AssignmentSnapshot]:
        """The loaded ``phase`` assignments, derived; at full text only the articles kept
        at title/abstract, and none without a full-text step. A phase nobody chose reads as
        pending everywhere."""

        def snapshot(
            article_id: UUID, assignment_id: UUID, of: ScreeningPhase
        ) -> AssignmentSnapshot:
            current = self.decisions.get(assignment_id, ())
            ruling = self.rulings.get(assignment_id)
            ai = self._ai_speaks(article_id, assignment_id)
            one_is_enough = any(
                made.stood_at(answer.created_at)
                for made in self.ai.get(assignment_id, ())
                for answer in current
            )

            def derived(ruling: CurrentRuling | None) -> AssignmentState:
                return derive_state(
                    policy.phase(of),
                    current,
                    ruling,
                    is_full_text=of == FULL_TEXT,
                    has_full_text=policy.has_full_text,
                    ai=ai,
                    one_is_enough=one_is_enough,
                )

            state = derived(ruling)
            if state.outcome is not None and state.outcome.kind == "ai":
                return AssignmentSnapshot(assignment_id, article_id, (), None, state, ai=ai)
            merged = self.merged.get((article_id, of), ())
            if not merged or state.outcome is None:
                return AssignmentSnapshot(assignment_id, article_id, current, ruling, state)
            if copies_need_second_look(
                state.outcome,
                ruling,
                merged,
                of,
                answered_at_full_text=article_id in self.answered_at_full_text,
            ):
                return AssignmentSnapshot(
                    assignment_id, article_id, current, ruling, CONFLICT, copies_differ=True
                )
            own = derived(None).outcome
            settled = own is not None and any(
                differs(own, answer, of) and ruled_while_merged(ruling, answer) for answer in merged
            )
            return AssignmentSnapshot(
                assignment_id, article_id, current, ruling, state, settled_after_merge=settled
            )

        if phase == TITLE_ABSTRACT:
            return {
                assignment_id: snapshot(article_id, assignment_id, phase)
                for article_id, assignment_id in self.title_abstract.items()
            }
        if not policy.has_full_text:
            return {}
        return {
            assignment_id: snapshot(article_id, assignment_id, phase)
            for article_id, assignment_id in self.full_text.items()
            if (other := self.title_abstract.get(article_id)) is not None
            and is_kept(snapshot(article_id, other, TITLE_ABSTRACT).state)
        }


async def load_assignments(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    assignment_ids: Sequence[UUID] | None = None,
    every_phase: bool = False,
    without_answer: UUID | None = None,
) -> LoadedAssignments:
    """What deriving the project's live ``phase`` assignments (or the given subset) needs:
    for full text, the same articles' title/abstract assignments too. A moved or deleted
    article's assignment is absent. ``every_phase`` (with ``full_text``) reads title/abstract
    even when no record is in full text. ``without_answer``: as if that answer were taken back.
    """
    repo = ScreeningRepository(db)
    merged = await load_merged_answers(db, project_id)
    answered_at_full_text = (
        await repo.answered_at_full_text(
            project_id=project_id, article_ids=list({article for article, _ in merged})
        )
        if merged
        else frozenset()
    )
    full_text: dict[UUID, UUID] = {}
    article_ids: list[UUID] | None = None
    ta_ids = assignment_ids
    if phase == FULL_TEXT:
        full_text = await repo.live_assignment_ids_by_article(
            project_id=project_id, phase=FULL_TEXT, assignment_ids=assignment_ids
        )
        if not full_text and not every_phase:
            return LoadedAssignments({}, {}, {}, {}, merged, answered_at_full_text)
        ta_ids = None
        article_ids = None if assignment_ids is None else list(full_text)
    title_abstract = await repo.live_assignment_ids_by_article(
        project_id=project_id,
        phase=TITLE_ABSTRACT,
        assignment_ids=ta_ids,
        article_ids=article_ids,
    )
    read_ids = None if assignment_ids is None else [*full_text.values(), *title_abstract.values()]
    decisions = await repo.current_decisions(
        project_id=project_id, assignment_ids=read_ids, hold=HOLD, without=without_answer
    )
    rulings = await repo.latest_rulings(project_id=project_id, assignment_ids=read_ids)
    ai = _ai_decisions(
        await ScreeningAiOnlyRepository(db).decisions(project_id, assignment_ids=read_ids)
    )
    selected: frozenset[UUID] = frozenset()
    if any(
        d.decision == "exclude" and d.withdrawn_at is None for made in ai.values() for d in made
    ):
        selected = frozenset(await repo.selected_elsewhere_ids(project_id=project_id))
    grouped: dict[UUID, list[CurrentDecision]] = defaultdict(list)
    for row, settled in decisions:
        grouped[row.assignment_id].append(_current_decision(row, settled))
    return LoadedAssignments(
        title_abstract,
        full_text,
        {a: tuple(sorted(d, key=lambda d: (d.created_at, d.id))) for a, d in grouped.items()},
        {a: _current_ruling(row) for a, row in rulings.items()},
        merged,
        answered_at_full_text,
        ai,
        selected,
    )


async def assignment_states(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    assignment_ids: Sequence[UUID] | None = None,
    without_answer: UUID | None = None,
) -> dict[UUID, AssignmentSnapshot]:
    """The derived state of the project's live ``phase`` assignments (or the given subset);
    see ``LoadedAssignments.states`` and, for ``without_answer``, ``load_assignments``."""
    loaded = await load_assignments(
        db,
        project_id=project_id,
        phase=phase,
        assignment_ids=assignment_ids,
        without_answer=without_answer,
    )
    return loaded.states(phase, policy)


async def selected_without_outcome(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    snapshots: dict[UUID, AssignmentSnapshot],
) -> set[UUID]:
    """THE articles kept out of the ``phase`` queue by an active external selection.

    Only while the record has no outcome, which shows to everyone anyway. It never asks whether
    somebody answered: a record that left or entered a queue would tell that a colleague did.
    Title/abstract only: a report is at full text because somebody kept it.
    """
    if phase != TITLE_ABSTRACT:
        return set()
    selected = await ScreeningRepository(db).selected_elsewhere_ids(project_id=project_id)
    return selected - {s.article_id for s in snapshots.values() if s.state.outcome is not None}
