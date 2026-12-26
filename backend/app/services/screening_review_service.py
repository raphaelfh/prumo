"""Blind title/abstract review: the records, one record, decisions and rulings.

State is loaded and derived in ``screening_assignment_states``. Another reviewer's
decision leaves this module only when ``reveals_peers`` allows it.

Answers are append-only: ``undo`` adds a withdrawal. A pair's answers are held for
``screening_outcome.HOLD``.

Lock order is always project row (``FOR SHARE``; ``FOR UPDATE`` for the first
title/abstract answer, which stores the choice), then the article's key (``FOR KEY
SHARE``), then its title/abstract assignment, then its full-text one (``FOR NO KEY
UPDATE``): the share lock makes a change of who decides wait for an in-flight answer, the
article is taken first because a deletion takes it before its rows, and the assignment locks
serialize answers on one record, so ``may_join`` holds, a ruling sees the answers it
rules on, and a title/abstract change sees a full-text answer.

``owned_decisions`` is THE decision-in-assignment guard: a ruling's decision
ids reach the database only through it. ``included_article_ids`` is THE
included-set rule; no consumer re-derives it.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningDecision,
)
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import (
    LastAnswer,
    RecordSource,
    ScreeningRepository,
)
from app.schemas.common import ApiErrorCode
from app.schemas.screening import (
    PeerDecisionRead,
    ScreeningArbitrationCreate,
    ScreeningArticle,
    ScreeningAssignmentRead,
    ScreeningAssignmentRef,
    ScreeningDecisionCreate,
    ScreeningDecisionRead,
    ScreeningOutcomeRead,
    ScreeningPhase,
    ScreeningRecordRow,
    ScreeningRecordsRead,
    ScreeningRecordStatus,
    ScreeningSecondLook,
    ScreeningSecondLookAnswer,
    ScreeningSecondLookReason,
    ScreeningUndo,
    ScreeningUndoable,
    ScreeningUndoResult,
)
from app.services.duplicate_groups import held_in_phase
from app.services.duplicate_read_service import held_copies
from app.services.profile_names import profile_names
from app.services.project_ai_context import exclusion_reasons_for, load_inclusion_criteria
from app.services.screening_ai_service import Caller, suggestion_to_record, visible_suggestion
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    may_join,
    may_redecide,
    may_rule,
    may_undo,
    selected_without_outcome,
)
from app.services.screening_errors import ScreeningStateError, not_configured
from app.services.screening_outcome import (
    CurrentDecision,
    Outcome,
    caller_status,
    is_exclude,
    is_include,
    record_status,
    reveals_peers,
)
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_settings import ScreeningRoles, screening_roles


class AssignmentNotFoundError(Exception):
    """The assignment is missing, or its article was deleted or moved out of the project."""


class DecisionNotFoundError(Exception):
    """A decision id is missing or belongs to another assignment (one error for both)."""


async def owned_decisions(
    db: AsyncSession, *, assignment_id: UUID, decision_ids: Sequence[UUID]
) -> list[ScreeningDecision]:
    """THE decision-in-assignment guard: the decisions, deduplicated, in input order.

    Only when every id belongs to ``assignment_id`` (bound by the caller's
    guard); a missing and a foreign id raise the same error.
    """
    wanted = list(dict.fromkeys(decision_ids))
    rows = await ScreeningRepository(db).decisions_in_assignment(assignment_id, wanted)
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(wanted):
        raise DecisionNotFoundError("Decision not found")
    return [by_id[decision_id] for decision_id in wanted]


async def get_assignment_ref(db: AsyncSession, assignment_id: UUID) -> ScreeningAssignmentRef:
    """The by-id guard's lookup (``api/deps/scope.load_assignment_for_member``)."""
    row = await ScreeningRepository(db).get_assignment(assignment_id)
    if row is None:
        raise AssignmentNotFoundError
    return ScreeningAssignmentRef.model_validate(row, from_attributes=True)


@dataclass(frozen=True, slots=True)
class ScopeResolution:
    """The included set and what the caller needs to explain it; outcomes only."""

    screening: Literal["configured", "unconfigured"]
    ids: tuple[UUID, ...]
    awaiting_full_text: int


def included_among(snapshots: dict[UUID, AssignmentSnapshot]) -> set[UUID]:
    """The articles the included phase's ``snapshots`` include."""
    return {snap.article_id for snap in snapshots.values() if is_include(snap.state)}


async def included_article_ids(
    db: AsyncSession, project_id: UUID, *, policy: ProjectPolicy | None = None
) -> ScopeResolution:
    """THE included-set rule, built on ``assignment_states``; ``policy`` None loads the stored one.

    With a full-text step: the full-text outcome is ``include``. Without: the
    title/abstract outcome is. Never included: a removed duplicate or moved article
    (``assignment_states`` drops them), ``maybe``, pending, conflict, ``not_retrieved``,
    and a title/abstract include whose full-text record has no include yet.
    A project with no choice resolves to no ids. ``awaiting_full_text`` counts the live
    full-text records with no outcome (pending, held and conflict alike). Ids are sorted; no decision, reviewer
    or conflict leaves this function. The phases are read without a shared snapshot, so
    a transition committed between them can show for one fetch only.
    """
    policy = policy or await load_policy(db, project_id)
    if not policy.configured:
        return ScopeResolution("unconfigured", (), 0)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=policy.gives_included, policy=policy
    )
    ids = tuple(sorted(included_among(snapshots)))
    awaiting = (
        sum(snapshot.state.outcome is None for snapshot in snapshots.values())
        if policy.has_full_text
        else 0
    )
    return ScopeResolution("configured", ids, awaiting)


async def excluded_article_ids(db: AsyncSession, project_id: UUID) -> frozenset[UUID]:
    """Articles whose CURRENT outcome in a live phase is ``exclude``: THE "internally excluded" rule.

    The sibling of ``included_article_ids``: title/abstract always (when configured),
    full text only while it is on. Pending, conflict and ``not_retrieved`` have no
    ``exclude`` outcome, so they never appear here. Outcomes only: no decision,
    reviewer or conflict leaves this function.
    """
    policy = await load_policy(db, project_id)
    excluded: set[UUID] = set()
    for phase in (TITLE_ABSTRACT, FULL_TEXT):
        if policy.phase(phase).required is None:
            continue
        snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
        excluded |= {snap.article_id for snap in snapshots.values() if is_exclude(snap.state)}
    return frozenset(excluded)


def _check_decision_for_phase(
    phase: ScreeningPhase, decision: str, exclusion_reason: str | None
) -> None:
    """A decision the phase accepts: no ``not_retrieved`` at title/abstract, no ``maybe`` at full text."""
    if (phase == TITLE_ABSTRACT and decision == "not_retrieved") or (
        phase == FULL_TEXT and decision == "maybe"
    ):
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_DECISION_NOT_IN_PHASE,
            "This decision is not available in this screening phase.",
        )
    if phase == FULL_TEXT and decision == "exclude" and exclusion_reason is None:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_REASON_REQUIRED, "Pick an exclusion reason."
        )


def _phase_advanced() -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.SCREENING_PHASE_ADVANCED, "This article is already in full-text screening."
    )


def _decision_read(decision: CurrentDecision) -> ScreeningDecisionRead:
    return ScreeningDecisionRead(
        id=decision.id,
        decision=decision.decision,
        exclusion_reason=decision.exclusion_reason,
        rationale=decision.rationale,
        created_at=decision.created_at,
    )


def _peer_read(decision: CurrentDecision, names: dict[UUID, str | None]) -> PeerDecisionRead:
    return PeerDecisionRead(
        **_decision_read(decision).model_dump(),
        reviewer_id=decision.reviewer_id,
        reviewer_name=names.get(decision.reviewer_id),
    )


def _status_for(
    snapshot: AssignmentSnapshot, viewer_id: UUID, roles: ScreeningRoles
) -> ScreeningRecordStatus:
    return record_status(
        snapshot.state,
        seated=snapshot.seats(viewer_id),
        is_arbitrator=roles.can_arbitrate,
        can_review=roles.can_review,
    )


def _second_look(
    snapshot: AssignmentSnapshot, viewer_id: UUID, names: dict[UUID, str | None]
) -> ScreeningSecondLook:
    """Why a record the caller reads as ``conflict`` needs a second look, and its answers."""
    given = {d.decision for d in snapshot.decisions}
    why: ScreeningSecondLookReason = "people_differ"
    if snapshot.copies_differ:
        why = "copies_differ"
    elif snapshot.ruling is not None or ("maybe" in given and "exclude" not in given):
        why = "maybe"  # with no full-text step, a Maybe (a ruled one too) settles nothing
    return ScreeningSecondLook(
        why=why,
        answers=[
            ScreeningSecondLookAnswer(
                reviewer_name=names.get(d.reviewer_id),
                mine=d.reviewer_id == viewer_id,
                decision=d.decision,
            )
            for d in snapshot.decisions
        ],
    )


def _record_row(
    rank: int,
    phase: ScreeningPhase,
    source: RecordSource,
    snapshot: AssignmentSnapshot,
    viewer_id: UUID,
    roles: ScreeningRoles,
    held: set[UUID],
    selected: set[UUID],
    names: dict[UUID, str | None],
    ta: tuple[Outcome, int] | None = None,
) -> ScreeningRecordRow:
    """One records-list row; of another reviewer only the outcome leaves here, and their
    answer and name on a row the caller reads as ``conflict``.

    ``ta`` is a full-text row's title/abstract outcome and the number of answers that
    decided it, else ``None``. ``held`` are the copies that wait outside the queue,
    ``selected`` the records an external selection keeps out of it.
    """
    mine = next((d for d in snapshot.decisions if d.reviewer_id == viewer_id), None)
    outcome = snapshot.state.outcome
    ta_outcome, ta_reviewer_count = ta if ta is not None else (None, None)
    status = _status_for(snapshot, viewer_id, roles)
    return ScreeningRecordRow(
        article_id=source.article_id,
        assignment_id=source.assignment_id,
        phase=phase,
        queue_rank=rank,
        title=source.title,
        first_author=source.authors[0] if source.authors else None,
        publication_year=source.publication_year,
        journal_title=source.journal_title,
        pmid=source.pmid,
        doi=source.doi,
        ingestion_source=source.ingestion_source,
        has_pdf=source.has_pdf,
        status=status,
        my_decision=mine.decision if mine is not None else None,
        my_exclusion_reason=mine.exclusion_reason if mine is not None else None,
        outcome=outcome.decision if outcome is not None else None,
        outcome_exclusion_reason=outcome.exclusion_reason if outcome is not None else None,
        outcome_kind=outcome.kind if outcome is not None else None,
        ta_outcome=ta_outcome.decision if ta_outcome is not None else None,
        ta_outcome_kind=ta_outcome.kind if ta_outcome is not None else None,
        ta_reviewer_count=ta_reviewer_count,
        held_as_duplicate=status == "to_screen" and source.article_id in held,
        selected_elsewhere=source.article_id in selected,
        my_answered_at=mine.created_at if mine is not None else None,
        second_look=_second_look(snapshot, viewer_id, names) if status == "conflict" else None,
    )


def _merge_phases(
    title_abstract: list[ScreeningRecordRow], full_text: list[ScreeningRecordRow]
) -> list[ScreeningRecordRow]:
    """One row per article in title/abstract order, the full-text row replacing the
    title/abstract one; ``queue_rank`` re-ranked to the merged position."""
    by_article = {row.article_id: row for row in full_text}
    # A full-text row with no title/abstract counterpart exists only through read skew.
    merged = [by_article.pop(row.article_id, row) for row in title_abstract]
    merged.extend(by_article.values())
    return [row.model_copy(update={"queue_rank": rank}) for rank, row in enumerate(merged)]


class ScreeningReviewService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.projects = ProjectRepository(db)
        self.policies = ScreeningPolicyRepository(db)
        self.screening = ScreeningRepository(db)

    async def records(
        self, project_id: UUID, viewer_id: UUID, phase: ScreeningPhase | None
    ) -> ScreeningRecordsRead:
        """Every record of ``phase``, in queue order, as ``viewer_id`` may see it.

        Without ``phase``: the title/abstract rows, each replaced by the article's
        full-text row once full text is on and the article has one,
        re-ranked, plus the removed duplicates' ids. Each row keeps its own
        phase's snapshot. The phase reads share no snapshot: a
        transition committed between them can show an overlap for one fetch;
        read-only, it self-heals on the next fetch. While nobody has chosen who decides,
        every record is pending.
        """
        policy = await load_policy(self.db, project_id)
        reviewer_count = policy.phase(phase or TITLE_ABSTRACT).required
        if policy.configured and reviewer_count is None:
            raise not_configured()
        roles = await screening_roles(self.db, project_id, viewer_id)
        # Only who reviews has a queue.
        held = await held_copies(self.db, project_id) if roles.can_review else {}
        rows = await self._phase_rows(
            project_id, viewer_id, phase or TITLE_ABSTRACT, policy, roles, held
        )
        removed: list[UUID] = []
        if phase is None:
            if policy.has_full_text:
                full_text_rows = await self._phase_rows(
                    project_id, viewer_id, FULL_TEXT, policy, roles, held
                )
                rows = _merge_phases(rows, full_text_rows)
            removed = await self.screening.removed_duplicate_ids(project_id=project_id)
        return ScreeningRecordsRead(
            undoable=(
                await self._undoable(project_id, viewer_id, phase, policy)
                if phase and roles.can_review and policy.configured  # else ``undo`` refuses
                else None
            ),
            phase=phase,
            reviewer_count=reviewer_count,
            inclusion_criteria=await load_inclusion_criteria(self.db, project_id),
            exclusion_reasons=await exclusion_reasons_for(
                self.db, project_id, phase or TITLE_ABSTRACT
            ),
            rows=rows,
            removed_duplicate_ids=removed,
        )

    async def _phase_rows(
        self,
        project_id: UUID,
        viewer_id: UUID,
        phase: ScreeningPhase,
        policy: ProjectPolicy,
        roles: ScreeningRoles,
        held: dict[UUID, UUID],
    ) -> list[ScreeningRecordRow]:
        """The ``phase`` rows in queue order, from that phase's own snapshots."""
        snapshots = await assignment_states(
            self.db, project_id=project_id, phase=phase, policy=policy
        )
        selected = await selected_without_outcome(
            self.db, project_id=project_id, phase=phase, snapshots=snapshots
        )
        waiting = held_in_phase(held, {snap.article_id for snap in snapshots.values()} - selected)
        # The two reads are unlocked: a record with no snapshot is not listed.
        sources = [
            source
            for source in await self.screening.record_rows(project_id=project_id, phase=phase)
            if source.assignment_id in snapshots
        ]
        # Only for the rows that show them: one more query would tell the others, by its
        # time, that a conflict exists.
        answered_by = {
            d.reviewer_id
            for snap in snapshots.values()
            if _status_for(snap, viewer_id, roles) == "conflict"
            for d in snap.decisions
        }
        names = await profile_names(self.db, answered_by) if answered_by else {}
        ta_outcomes: dict[UUID, tuple[Outcome, int]] = {}
        if phase == FULL_TEXT:
            ta_outcomes = await self._title_abstract_outcomes(project_id, policy)
        return [
            _record_row(
                rank,
                phase,
                source,
                snapshots[source.assignment_id],
                viewer_id,
                roles,
                waiting,
                selected,
                names,
                ta_outcomes.get(source.article_id),
            )
            for rank, source in enumerate(sources)
        ]

    async def _title_abstract_outcomes(
        self, project_id: UUID, policy: ProjectPolicy
    ) -> dict[UUID, tuple[Outcome, int]]:
        """Each decided article's title/abstract outcome and the number of answers behind it."""
        snapshots = await assignment_states(
            self.db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
        )
        return {
            snap.article_id: (snap.state.outcome, len(snap.decisions))
            for snap in snapshots.values()
            if snap.state.outcome
        }

    async def get_assignment(self, assignment_id: UUID, viewer_id: UUID) -> ScreeningAssignmentRead:
        ref = await get_assignment_ref(self.db, assignment_id)
        return await self._read(ref, viewer_id, await load_policy(self.db, ref.project_id))

    async def decide(
        self, assignment_id: UUID, reviewer_id: UUID, body: ScreeningDecisionCreate
    ) -> ScreeningAssignmentRead:
        ref = await get_assignment_ref(self.db, assignment_id)
        if ref.phase == TITLE_ABSTRACT:
            await self._start_if_first(ref.project_id, reviewer_id)
        policy = await self._policy_for_write(ref.project_id, ref.phase)
        _check_decision_for_phase(ref.phase, body.decision, body.exclusion_reason)
        await self._lock(ref)
        snapshot = await self._snapshot(ref, policy)
        mine = next((d for d in snapshot.decisions if d.reviewer_id == reviewer_id), None)
        if mine is not None and (mine.decision, mine.exclusion_reason, mine.rationale) == (
            body.decision,
            body.exclusion_reason,
            body.rationale,
        ):
            return await self._read(ref, reviewer_id, policy)  # sent twice: one row
        if body.exclusion_reason is not None and body.exclusion_reason not in (
            await exclusion_reasons_for(self.db, ref.project_id, ref.phase)
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_UNKNOWN_EXCLUSION_REASON,
                "The protocol's exclusion reasons changed. Reload and pick again.",
            )
        re_deciding = mine is not None
        phase_policy = policy.phase(ref.phase)
        if (
            re_deciding
            and phase_policy.current == "one_person"
            and ref.phase == TITLE_ABSTRACT
            and await self._answered_at_full_text(ref)
        ):
            raise _phase_advanced()
        if re_deciding and not may_redecide(snapshot, phase_policy, reviewer_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_DECISION_FINAL, "You already decided on this record."
            )
        if not re_deciding and not may_join(snapshot, reviewer_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_REVIEWER_CAP, "This record already has all its reviewers."
            )
        ai_id = await suggestion_to_record(
            self.db,
            assignment=ref,
            caller=Caller.of(
                reviewer_id,
                await screening_roles(self.db, ref.project_id, reviewer_id),
                seated=await self.screening.has_answered(
                    assignment_id=assignment_id, reviewer_id=reviewer_id
                ),
            ),
            claimed_id=body.ai_suggestion_id,
        )
        await self.screening.add_decision(
            assignment_id,
            reviewer_id,
            body.decision,
            body.exclusion_reason,
            body.rationale,
            ai_suggestion_id=ai_id,
            ai_visible_at_decision=ai_id is not None,
        )
        return await self._read(ref, reviewer_id, policy)

    async def arbitrate(
        self, assignment_id: UUID, arbitrator_id: UUID, body: ScreeningArbitrationCreate
    ) -> ScreeningAssignmentRead:
        """Append a ruling on exactly the current decisions; a re-ruling is a new row.

        By one of those who answered the record, or an arbitrator. A ruling that was made
        since the caller read the record is not overridden, when they say which one they saw.
        """
        ref = await get_assignment_ref(self.db, assignment_id)
        policy = await self._policy_for_write(ref.project_id, ref.phase)
        await self._lock(ref)
        snapshot = await self._snapshot(ref, policy)
        roles = await screening_roles(self.db, ref.project_id, arbitrator_id)
        seated = snapshot.seats(arbitrator_id)
        if not (seated or roles.can_arbitrate):
            raise AuthorizationError(
                "Only those who screened this record, or a manager or consensus member, "
                "can record what was agreed."
            )
        if ref.phase == TITLE_ABSTRACT and await self._answered_at_full_text(ref):
            raise _phase_advanced()
        ruled_on = await owned_decisions(
            self.db, assignment_id=assignment_id, decision_ids=body.ruled_on_decision_ids
        )
        if not may_rule(snapshot, ref.phase, seated=seated, is_arbitrator=roles.can_arbitrate):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_NOT_IN_CONFLICT, "This record is not in conflict."
            )
        if set(body.ruled_on_decision_ids) != {d.id for d in snapshot.decisions}:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_STALE_DECISIONS,
                "The decisions changed since you opened this conflict. Reload it.",
            )
        if body.selected_decision_id is not None:
            selected = next(d for d in ruled_on if d.id == body.selected_decision_id)
            decision, reason = selected.decision, selected.exclusion_reason
        else:
            assert body.decision is not None  # the schema requires one of the two
            decision, reason = body.decision, body.exclusion_reason
            _check_decision_for_phase(ref.phase, decision, reason)
            if reason is not None and reason not in (
                await exclusion_reasons_for(self.db, ref.project_id, ref.phase)
            ):
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_UNKNOWN_EXCLUSION_REASON,
                    "The protocol's exclusion reasons changed. Reload and pick again.",
                )
        if decision == "maybe" and not policy.has_full_text:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_DECISION_NOT_IN_PHASE,
                "Maybe cannot settle a record: there is no full-text step.",
            )
        stands = snapshot.ruling
        if "seen_ruling_id" in body.model_fields_set and body.seen_ruling_id != (
            stands and stands.id
        ):
            if stands is not None and (
                stands.decided_by,
                stands.decision,
                stands.exclusion_reason,
                stands.rationale,
            ) == (arbitrator_id, decision, reason, body.rationale):
                return await self._read(ref, arbitrator_id, policy)  # sent twice: one row
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_STALE_DECISIONS,
                "This record was settled since you opened it. Reload it.",
            )
        # A manager who never answered is blinded by the predicate, so their ruling
        # is stored hidden; one who answered and undid it may have seen the suggestion.
        ai_id = await suggestion_to_record(
            self.db,
            assignment=ref,
            caller=Caller.of(
                arbitrator_id,
                roles,
                seated=await self.screening.has_answered(
                    assignment_id=assignment_id, reviewer_id=arbitrator_id
                ),
            ),
            claimed_id=body.ai_suggestion_id,
        )
        await self.screening.add_arbitration(
            assignment_id,
            decision,
            reason,
            body.selected_decision_id,
            body.rationale,
            decided_by=arbitrator_id,
            ai_suggestion_id=ai_id,
            ai_visible_at_decision=ai_id is not None,
        )
        return await self.get_assignment(assignment_id, arbitrator_id)

    async def undo(
        self, project_id: UUID, reviewer_id: UUID, body: ScreeningUndo
    ) -> ScreeningUndoResult:
        """Append the withdrawal of the caller's newest answer of the phase.

        ``decision_id`` is compared with that answer and never looked up, so a foreign id and
        an old one are refused alike.
        """
        policy = await self._policy_for_write(project_id, body.phase)

        async def newest() -> LastAnswer:
            found = await self.screening.newest_answer(
                project_id=project_id, phase=body.phase, reviewer_id=reviewer_id
            )
            if found is None or found.decision_id != body.decision_id:
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_NOT_LAST_ANSWER,
                    "Only your latest answer can be undone. Reload and try again.",
                )
            return found

        answer = await newest()
        ref = ScreeningAssignmentRef(
            id=answer.assignment_id,
            project_id=project_id,
            article_id=answer.article_id,
            phase=body.phase,
        )
        await self._lock(ref)
        await newest()  # again under the lock: the same undo may have just committed
        if not await self._can_undo(ref, await self._snapshot(ref, policy)):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_UNDO_CLOSED, "This answer can no longer be undone."
            )
        await self.screening.withdraw_decision(ref.id, reviewer_id, body.decision_id)
        return ScreeningUndoResult(
            assignment=await self._read(ref, reviewer_id, policy),
            undoable=await self._undoable(project_id, reviewer_id, body.phase, policy),
        )

    async def _can_undo(self, ref: ScreeningAssignmentRef, snapshot: AssignmentSnapshot) -> bool:
        return may_undo(snapshot) and not (
            ref.phase == TITLE_ABSTRACT and await self._answered_at_full_text(ref)
        )

    async def _undoable(
        self, project_id: UUID, reviewer_id: UUID, phase: ScreeningPhase, policy: ProjectPolicy
    ) -> ScreeningUndoable | None:
        """The answer ``undo`` would take back now, else ``None``."""
        answer = await self.screening.newest_answer(
            project_id=project_id, phase=phase, reviewer_id=reviewer_id
        )
        if answer is None:
            return None
        ref = ScreeningAssignmentRef(
            id=answer.assignment_id,
            project_id=project_id,
            article_id=answer.article_id,
            phase=phase,
        )
        snapshots = await assignment_states(
            self.db, project_id=project_id, phase=phase, policy=policy, assignment_ids=[ref.id]
        )
        if ref.id not in snapshots or not await self._can_undo(ref, snapshots[ref.id]):
            return None
        return ScreeningUndoable(decision_id=answer.decision_id, assignment_id=ref.id)

    async def _snapshot(
        self, ref: ScreeningAssignmentRef, policy: ProjectPolicy
    ) -> AssignmentSnapshot:
        snapshots = await assignment_states(
            self.db,
            project_id=ref.project_id,
            phase=ref.phase,
            policy=policy,
            assignment_ids=[ref.id],
        )
        if ref.id not in snapshots:
            raise AssignmentNotFoundError
        return snapshots[ref.id]

    async def _start_if_first(self, project_id: UUID, reviewer_id: UUID) -> None:
        """With no choice stored, store the default, one person in both phases.

        Call it before the share lock: two first answers that both held it would each wait
        for the other here. A project with extraction or quality data is started by a manager.
        """
        if (await load_policy(self.db, project_id)).configured:
            return
        if await self.projects.lock_for_update(project_id) is None:  # deleted meanwhile
            raise AssignmentNotFoundError
        if (await load_policy(self.db, project_id)).configured:
            return
        if leaving := await self.policies.leaving_at_start(project_id=project_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_CONFIRM_NEEDED,
                "This project already has extraction data. A manager starts screening in "
                "Who decides.",
                details={"affected": len(leaving)},
            )
        for phase in (TITLE_ABSTRACT, FULL_TEXT):
            await self.policies.add(
                project_id=project_id, phase=phase, decides="one_person", set_by=reviewer_id
            )

    async def _policy_for_write(self, project_id: UUID, phase: ScreeningPhase) -> ProjectPolicy:
        """Lock the project row ``FOR SHARE``, then read who decides: read earlier, it could
        be a choice that a waiting change has just replaced."""
        await self.projects.settings_for_share(project_id)
        policy = await load_policy(self.db, project_id)
        if policy.phase(phase).required is None:
            raise not_configured()
        return policy

    async def _lock(self, ref: ScreeningAssignmentRef) -> None:
        """The article's key, its title/abstract assignment, then the written one (the lock
        order). A record deleted meanwhile is gone from every later read."""
        await DuplicateRepository(self.db).lock_articles(
            project_id=ref.project_id, article_ids=[ref.article_id]
        )
        if ref.phase == FULL_TEXT:
            title_abstract = await self.screening.assignment_id_of(
                project_id=ref.project_id, phase=TITLE_ABSTRACT, article_id=ref.article_id
            )
            if title_abstract is not None:
                await self.screening.lock_assignment(title_abstract)
        await self.screening.lock_assignment(ref.id)

    async def _answered_at_full_text(self, ref: ScreeningAssignmentRef) -> bool:
        return bool(
            await self.screening.answered_at_full_text(
                project_id=ref.project_id, article_ids=[ref.article_id]
            )
        )

    async def _read(
        self, ref: ScreeningAssignmentRef, viewer_id: UUID, policy: ProjectPolicy
    ) -> ScreeningAssignmentRead:
        """One record as ``viewer_id`` may see it; peers only when ``reveals_peers``."""
        project_id, assignment_id = ref.project_id, ref.id
        snapshot = (
            await assignment_states(
                self.db,
                project_id=project_id,
                phase=ref.phase,
                policy=policy,
                assignment_ids=[assignment_id],
            )
        ).get(assignment_id)
        articles = await self.screening.assignments_with_articles(
            project_id=project_id, phase=ref.phase, assignment_ids=[assignment_id]
        )
        if snapshot is None or not articles:
            raise AssignmentNotFoundError
        roles = await screening_roles(self.db, project_id, viewer_id)
        state = snapshot.state
        mine = next((d for d in snapshot.decisions if d.reviewer_id == viewer_id), None)
        seated = mine is not None  # the seat rule: a decision on this record
        peers = (
            [d for d in snapshot.decisions if d.reviewer_id != viewer_id]
            if reveals_peers(
                state,
                seated=seated,
                is_arbitrator=roles.can_arbitrate,
                can_review=roles.can_review,
            )
            else []
        )
        names = await profile_names(self.db, {d.reviewer_id for d in peers}) if peers else {}
        outcome = state.outcome
        answered = seated or await self.screening.has_answered(
            assignment_id=assignment_id, reviewer_id=viewer_id
        )
        ai_suggestion = await visible_suggestion(
            self.db, assignment=ref, caller=Caller.of(viewer_id, roles, seated=answered)
        )
        # Both writes are closed to a viewer, and at title/abstract once full text is answered.
        may_write = roles.can_review and not (
            ref.phase == TITLE_ABSTRACT and await self._answered_at_full_text(ref)
        )
        can_resolve = may_write and may_rule(
            snapshot, ref.phase, seated=seated, is_arbitrator=roles.can_arbitrate
        )
        status = caller_status(
            state,
            seated=seated,
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        return ScreeningAssignmentRead(
            id=assignment_id,
            project_id=project_id,
            article=ScreeningArticle.model_validate(articles[0][1], from_attributes=True),
            status=status,
            # Anyone else reads awaiting_others and learns of no disagreement.
            copies_differ=snapshot.copies_differ and status == "conflict",
            my_decision=_decision_read(mine) if mine is not None else None,
            outcome=(
                ScreeningOutcomeRead(
                    kind=outcome.kind,
                    decision=outcome.decision,
                    exclusion_reason=outcome.exclusion_reason,
                    reasons_differ=outcome.reasons_differ,
                    settled_by_me=snapshot.ruling is not None
                    and snapshot.ruling.decided_by == viewer_id,
                )
                if outcome is not None
                else None
            ),
            peer_decisions=[_peer_read(d, names) for d in peers],
            exclusion_reasons=await exclusion_reasons_for(self.db, project_id, ref.phase),
            ai_suggestion=ai_suggestion,
            can_change=may_write and may_redecide(snapshot, policy.phase(ref.phase), viewer_id),
            can_resolve=can_resolve,
            ruling_id=snapshot.ruling.id if can_resolve and snapshot.ruling else None,
        )
