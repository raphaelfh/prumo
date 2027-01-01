"""Blind title/abstract review: the records, one record, decisions and rulings.

State is loaded and derived in ``screening_assignment_states``. Another reviewer's
decision leaves this module only when ``reveals_peers`` allows it, and
``screening_record_rows`` only on a row the caller reads as ``conflict``.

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
    ScreeningUndo,
    ScreeningUndoable,
    ScreeningUndoResult,
)
from app.services.duplicate_groups import held_in_phase
from app.services.duplicate_read_service import held_copies
from app.services.profile_names import profile_names
from app.services.project_ai_context import exclusion_reasons_for, load_inclusion_criteria
from app.services.screening_ai_differences import shown_difference
from app.services.screening_ai_results import check_open
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    may_end_outcome,
    may_join,
    may_redecide,
    may_rule,
    may_undo,
    selected_without_outcome,
)
from app.services.screening_errors import ScreeningStateError, not_configured
from app.services.screening_order_service import MyOrder, ScreeningOrderService
from app.services.screening_outcome import (
    CurrentDecision,
    CurrentRuling,
    Outcome,
    by_people,
    caller_status,
    is_exclude,
    is_include,
    reveals_peers,
)
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_record_rows import merge_phases, record_row, status_for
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


def _ref_of(answer: LastAnswer, project_id: UUID, phase: ScreeningPhase) -> ScreeningAssignmentRef:
    return ScreeningAssignmentRef(
        id=answer.assignment_id, project_id=project_id, article_id=answer.article_id, phase=phase
    )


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
    ``exclude`` outcome, so they never appear here, nor does an exclusion by the AI alone: a
    person's selection outside prumo wins over it. Outcomes only: no decision,
    reviewer or conflict leaves this function.
    """
    policy = await load_policy(db, project_id)
    excluded: set[UUID] = set()
    for phase in (TITLE_ABSTRACT, FULL_TEXT):
        if policy.phase(phase).required is None:
            continue
        snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
        excluded |= {
            snap.article_id
            for snap in snapshots.values()
            if is_exclude(snap.state) and by_people(snap.state)
        }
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
        every record is pending. During a random check nobody has an order of their own: all
        read in the order of the draw.
        """
        policy = await load_policy(self.db, project_id)
        reviewer_count = policy.phase(phase or TITLE_ABSTRACT).required
        if policy.configured and reviewer_count is None:
            raise not_configured()
        roles = await screening_roles(self.db, project_id, viewer_id)
        # Only who reviews has a queue.
        held = await held_copies(self.db, project_id) if roles.can_review else {}
        mine = (
            await ScreeningOrderService(self.db).order_for(project_id, viewer_id)
            if phase == TITLE_ABSTRACT
            and roles.can_review
            and not await check_open(self.db, project_id)
            else None
        )
        rows = await self._phase_rows(
            project_id, viewer_id, phase or TITLE_ABSTRACT, policy, roles, held, mine
        )
        removed: list[UUID] = []
        if phase is None:
            if policy.has_full_text:
                full_text_rows = await self._phase_rows(
                    project_id, viewer_id, FULL_TEXT, policy, roles, held
                )
                rows = merge_phases(rows, full_text_rows)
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
            my_order_at=None if mine is None else mine.learned_at,
        )

    async def _phase_rows(
        self,
        project_id: UUID,
        viewer_id: UUID,
        phase: ScreeningPhase,
        policy: ProjectPolicy,
        roles: ScreeningRoles,
        held: dict[UUID, UUID],
        mine: MyOrder | None = None,
    ) -> list[ScreeningRecordRow]:
        """The ``phase`` rows in queue order, from that phase's own snapshots. ``mine``, the
        viewer's own order, gives each its ``my_place`` and moves none."""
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
            if status_for(snap, viewer_id, roles) == "conflict"
            for d in snap.decisions
        }
        names = await profile_names(self.db, answered_by) if answered_by else {}
        ta_outcomes: dict[UUID, tuple[Outcome, int]] = {}
        if phase == FULL_TEXT:
            ta_outcomes = await self._title_abstract_outcomes(project_id, policy)
        checking = any(snap.ai is not None for snap in snapshots.values()) and await check_open(
            self.db, project_id
        )
        # Told only to who can take the article out now: to others it would say that a colleague
        # has begun its form.
        asks = roles.can_review and policy.configured and phase == policy.gives_included
        answered_in_forms = await DuplicateRepository(self.db).with_form_answers(
            project_id=project_id,
            article_ids=[
                snap.article_id
                for snap in snapshots.values()
                if asks
                and is_include(snap.state)
                and may_end_outcome(snap, phase, viewer_id, is_arbitrator=roles.can_arbitrate)
            ],
        )
        places = mine.places(source.assignment_id for source in sources) if mine else {}
        return [
            record_row(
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
                places.get(source.assignment_id),
                checking,
                source.article_id in answered_in_forms,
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
            if mine.id != body.confirms_decision_id or not await self._second_look_opens(
                "answer", ref, policy, snapshot, reviewer_id
            ):
                return await self._read(ref, reviewer_id, policy)  # sent twice: one row
        else:
            await self._check_reason(ref, body.exclusion_reason, [mine] if mine else [])
        re_deciding = mine is not None
        phase_policy = policy.phase(ref.phase)
        # What people decided from the full text stands on this outcome, their own or the AI's.
        replaces_outcome = phase_policy.required == 1 if re_deciding else snapshot.ai is not None
        if (
            replaces_outcome
            and ref.phase == TITLE_ABSTRACT
            and await self._answered_at_full_text(ref)
        ):
            raise _phase_advanced()
        if re_deciding and not may_redecide(snapshot, phase_policy, reviewer_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_DECISION_FINAL, "You already decided on this article."
            )
        if not re_deciding and not may_join(snapshot, reviewer_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_REVIEWER_CAP, "This article already has all its reviewers."
            )
        first = await self.screening.first_answer(
            assignment_id=assignment_id, reviewer_id=reviewer_id
        )
        await self.screening.add_decision(
            assignment_id,
            reviewer_id,
            body.decision,
            body.exclusion_reason,
            body.rationale,
            sorting_version=(
                await self._sorting_version(ref, reviewer_id, body)
                if first is None
                else first.sorting_version
            ),
        )
        return await self._read(ref, reviewer_id, policy)

    async def _second_look_opens(
        self,
        door: Literal["answer", "ruling"],
        ref: ScreeningAssignmentRef,
        policy: ProjectPolicy,
        snapshot: AssignmentSnapshot,
        person_id: UUID,
    ) -> bool:
        """Whether the person was shown a difference with the AI here that this door settles:
        their same answer again, or a ruling on a record that is not in conflict."""
        if ref.phase != TITLE_ABSTRACT:
            return False
        settle = await shown_difference(
            self.db,
            project_id=ref.project_id,
            policy=policy,
            person_id=person_id,
            snapshot=snapshot,
        )
        return settle is not None and settle.by == door

    async def _sorting_version(
        self, ref: ScreeningAssignmentRef, reviewer_id: UUID, body: ScreeningDecisionCreate
    ) -> int | None:
        """What sorted the list that brought the record to the caller's first answer on it.

        The client says only that a sorted list did; the version is the server's own. A later
        answer repeats the first one's, which alone tells how the record came. During a random
        check the draw brings it, whatever a page opened before says.
        """
        if ref.phase != TITLE_ABSTRACT:
            return None
        if not body.from_sorted_list or await check_open(self.db, ref.project_id):
            return 0
        return await ScreeningOrderService(self.db).stored_version(ref.project_id, reviewer_id)

    async def _check_reason(
        self,
        ref: ScreeningAssignmentRef,
        reason: str | None,
        standing: Sequence[CurrentDecision | CurrentRuling],
    ) -> None:
        """Refuse a reason that is not offered. At full text a reason that ``standing``
        holds stays usable after it left the protocol."""
        if reason is None:
            return
        if ref.phase == FULL_TEXT and any(reason == s.exclusion_reason for s in standing):
            return
        if reason not in await exclusion_reasons_for(self.db, ref.project_id, ref.phase):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_UNKNOWN_EXCLUSION_REASON,
                "The protocol's exclusion reasons changed. Pick again.",
            )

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
                "Only those who screened this article, or a manager or consensus member, "
                "can record what was agreed."
            )
        if ref.phase == TITLE_ABSTRACT and await self._answered_at_full_text(ref):
            raise _phase_advanced()
        ruled_on = await owned_decisions(
            self.db, assignment_id=assignment_id, decision_ids=body.ruled_on_decision_ids
        )
        # A difference with the AI opens it only to who was shown it; to anybody else it is
        # refused in the same words as ever.
        if not may_rule(
            snapshot, ref.phase, seated=seated, is_arbitrator=roles.can_arbitrate
        ) and not await self._second_look_opens("ruling", ref, policy, snapshot, arbitrator_id):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_NOT_IN_CONFLICT, "This article is not in conflict."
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
        if decision == "maybe" and not policy.has_full_text:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_DECISION_NOT_IN_PHASE,
                "Maybe cannot settle an article: there is no full-text step.",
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
                "This article was settled since you opened it. Reload it.",
            )
        if body.decision is not None:  # a selected answer brings its own stored reason
            await self._check_reason(
                ref, reason, [*snapshot.decisions, *([stands] if stands else [])]
            )
        await self.screening.add_arbitration(
            assignment_id,
            decision,
            reason,
            body.selected_decision_id,
            body.rationale,
            decided_by=arbitrator_id,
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
        ref = _ref_of(answer, project_id, body.phase)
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
        ref = _ref_of(answer, project_id, phase)
        snapshot = await self._find(ref, policy)
        if snapshot is None or not await self._can_undo(ref, snapshot):
            return None
        leaves = phase == policy.gives_included and is_include(snapshot.state)
        if leaves:
            after = await self._find(ref, policy, without_answer=answer.decision_id)
            leaves = after is None or not is_include(after.state)
        return ScreeningUndoable(
            decision_id=answer.decision_id, assignment_id=ref.id, leaves_included=leaves
        )

    async def _find(
        self,
        ref: ScreeningAssignmentRef,
        policy: ProjectPolicy,
        without_answer: UUID | None = None,
    ) -> AssignmentSnapshot | None:
        snapshots = await assignment_states(
            self.db,
            project_id=ref.project_id,
            phase=ref.phase,
            policy=policy,
            assignment_ids=[ref.id],
            without_answer=without_answer,
        )
        return snapshots.get(ref.id)

    async def _snapshot(
        self, ref: ScreeningAssignmentRef, policy: ProjectPolicy
    ) -> AssignmentSnapshot:
        snapshot = await self._find(ref, policy)
        if snapshot is None:
            raise AssignmentNotFoundError
        return snapshot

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
        snapshot = await self._find(ref, policy)
        articles = await self.screening.assignments_with_articles(
            project_id=project_id, phase=ref.phase, assignment_ids=[assignment_id]
        )
        if snapshot is None or not articles:
            raise AssignmentNotFoundError
        roles = await screening_roles(self.db, project_id, viewer_id)
        state = snapshot.state
        mine = next((d for d in snapshot.decisions if d.reviewer_id == viewer_id), None)
        seated = mine is not None  # the seat rule: a decision on this record
        outcome = state.outcome
        reveals = reveals_peers(
            state,
            seated=seated,
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        peers = [d for d in snapshot.decisions if d.reviewer_id != viewer_id] if reveals else []
        settled_by = (
            snapshot.ruling.decided_by
            if reveals and snapshot.ruling and outcome and outcome.kind == "arbitrated"
            else None
        )
        people = {d.reviewer_id for d in peers} | ({settled_by} if settled_by else set())
        names = await profile_names(self.db, people) if people else {}
        # Changing an outcome is closed to a viewer, and at title/abstract once full text is
        # answered. A first answer on a record without an outcome replaces none.
        may_write = roles.can_review and not (
            ref.phase == TITLE_ABSTRACT and await self._answered_at_full_text(ref)
        )
        can_change = may_write and may_redecide(snapshot, policy.phase(ref.phase), viewer_id)
        can_join = may_join(snapshot, viewer_id) and (
            may_write if snapshot.ai is not None else roles.can_review
        )
        if can_join and not policy.configured:  # a manager starts screening here
            can_join = not await self.policies.leaving_at_start(project_id=project_id)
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
                    settled_by_name=names.get(settled_by) if settled_by else None,
                )
                if outcome is not None
                else None
            ),
            peer_decisions=[_peer_read(d, names) for d in peers],
            exclusion_reasons=await exclusion_reasons_for(self.db, project_id, ref.phase),
            can_answer=can_join or can_change,
            can_change=can_change,
            can_resolve=can_resolve,
            ruling_id=snapshot.ruling.id if can_resolve and snapshot.ruling else None,
        )
