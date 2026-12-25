"""Blind title/abstract review: the records, one record, decisions and rulings.

``load_assignments`` and ``LoadedAssignments.states`` are THE one place that loads and
derives assignment state (``assignment_states`` does both); the review, arbitration,
preview and PRISMA reads all go through them. Another reviewer's
decision leaves this module only when ``reveals_peers`` allows it.

Answers are append-only: ``undo`` adds a withdrawal. A pair's answers are held for
``screening_outcome.HOLD``.

Lock order is always project row (``FOR SHARE``), then the article's title/abstract
assignment, then its full-text assignment (``FOR NO KEY UPDATE``): the share lock
makes a change of who decides wait for an in-flight answer, and the assignment locks
serialize answers on one record, so ``may_join`` holds, a ruling sees the answers it
rules on, and a title/abstract change sees a full-text answer.

``owned_decisions`` is THE decision-in-assignment guard: a ruling's decision
ids reach the database only through it. ``included_article_ids`` is THE
included-set rule; no consumer re-derives it.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningDecision,
)
from app.repositories.project_repository import ProjectRepository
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
    ScreeningUndo,
    ScreeningUndoable,
    ScreeningUndoResult,
)
from app.services.profile_names import profile_names
from app.services.project_ai_context import load_exclusion_reasons, load_inclusion_criteria
from app.services.screening_ai_service import Caller, suggestion_to_record, visible_suggestion
from app.services.screening_errors import ScreeningStateError
from app.services.screening_outcome import (
    HOLD,
    AssignmentState,
    CurrentDecision,
    CurrentRuling,
    Outcome,
    caller_status,
    derive_state,
    is_exclude,
    is_include,
    is_kept,
    record_status,
    reveals_peers,
)
from app.services.screening_policy import PhasePolicy, ProjectPolicy, load_policy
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
class AssignmentSnapshot:
    assignment_id: UUID
    article_id: UUID
    decisions: tuple[CurrentDecision, ...]
    ruling: CurrentRuling | None
    state: AssignmentState

    def seats(self, reviewer_id: UUID) -> bool:
        """THE seat rule: ``reviewer_id`` has a decision on this record."""
        return any(d.reviewer_id == reviewer_id for d in self.decisions)


def may_join(snapshot: AssignmentSnapshot, reviewer_id: UUID) -> bool:
    """Someone without a counted answer may add one only while the record is pending."""
    return not snapshot.seats(reviewer_id) and snapshot.state.phase == "pending"


def may_redecide(snapshot: AssignmentSnapshot, policy: PhasePolicy, reviewer_id: UUID) -> bool:
    """A reviewer may replace their answer: one person decides now, it is the record's only
    answer, and there is no ruling."""
    return (
        policy.current == "one_person"
        and snapshot.ruling is None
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


def outcome_is_final(snapshot: AssignmentSnapshot, phase: ScreeningPhase) -> bool:
    """THE "nobody can still change this outcome" predicate.

    Decided, ``arbitrate`` closed (``may_rule``), and more than one answer: a single answer
    without a ruling may be redecided (``may_redecide``) whenever one person decides, so it
    counts as open whatever the current choice.
    """
    return (
        snapshot.state.phase == "decided"
        and not may_rule(snapshot, phase, seated=False, is_arbitrator=True)
        and len(snapshot.decisions) > 1
    )


def _current_decision(row: ScreeningDecision, settled: bool) -> CurrentDecision:
    return CurrentDecision(
        id=row.id,
        reviewer_id=row.reviewer_id,
        decision=row.decision,  # type: ignore[arg-type]  # CHECK-constrained text
        exclusion_reason=row.exclusion_reason,
        created_at=row.created_at,
        rationale=row.rationale,
        ai_visible_at_decision=row.ai_visible_at_decision,
        settled=settled,
    )


def _current_ruling(row: ScreeningArbitration) -> CurrentRuling:
    return CurrentRuling(
        id=row.id,
        decision=row.decision,  # type: ignore[arg-type]  # CHECK-constrained text
        exclusion_reason=row.exclusion_reason,
        created_at=row.created_at,
        decided_by=row.decided_by,
        ai_visible_at_decision=row.ai_visible_at_decision,
    )


@dataclass(frozen=True, slots=True)
class LoadedAssignments:
    """Live assignments with their answers and rulings, read once and derived under any
    history of who decides."""

    title_abstract: dict[UUID, UUID]  # article id -> assignment id
    full_text: dict[UUID, UUID]
    decisions: dict[UUID, tuple[CurrentDecision, ...]]  # by assignment id, oldest first
    rulings: dict[UUID, CurrentRuling]

    def states(
        self, phase: ScreeningPhase, policy: ProjectPolicy
    ) -> dict[UUID, AssignmentSnapshot]:
        """The loaded ``phase`` assignments, derived; at full text only the articles kept
        at title/abstract. A phase nobody chose reads as pending everywhere."""

        def snapshot(
            article_id: UUID, assignment_id: UUID, of: ScreeningPhase
        ) -> AssignmentSnapshot:
            current = self.decisions.get(assignment_id, ())
            ruling = self.rulings.get(assignment_id)
            state = derive_state(
                policy.phase(of),
                current,
                ruling,
                is_full_text=of == FULL_TEXT,
                has_full_text=policy.has_full_text,
            )
            return AssignmentSnapshot(assignment_id, article_id, current, ruling, state)

        if phase == TITLE_ABSTRACT:
            return {
                assignment_id: snapshot(article_id, assignment_id, phase)
                for article_id, assignment_id in self.title_abstract.items()
            }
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
) -> LoadedAssignments:
    """What deriving the project's live ``phase`` assignments (or the given subset) needs:
    for full text, the same articles' title/abstract assignments too. A moved or deleted
    article's assignment is absent. ``every_phase`` (with ``full_text``) reads title/abstract
    even when nothing was sent to full text.
    """
    repo = ScreeningRepository(db)
    full_text: dict[UUID, UUID] = {}
    article_ids: list[UUID] | None = None
    ta_ids = assignment_ids
    if phase == FULL_TEXT:
        full_text = await repo.live_assignment_ids_by_article(
            project_id=project_id, phase=FULL_TEXT, assignment_ids=assignment_ids
        )
        if not full_text and not every_phase:
            return LoadedAssignments({}, {}, {}, {})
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
        project_id=project_id, assignment_ids=read_ids, hold=HOLD
    )
    rulings = await repo.latest_rulings(project_id=project_id, assignment_ids=read_ids)
    grouped: dict[UUID, list[CurrentDecision]] = defaultdict(list)
    for row, settled in decisions:
        grouped[row.assignment_id].append(_current_decision(row, settled))
    return LoadedAssignments(
        title_abstract,
        full_text,
        {a: tuple(sorted(d, key=lambda d: (d.created_at, d.id))) for a, d in grouped.items()},
        {a: _current_ruling(row) for a, row in rulings.items()},
    )


async def assignment_states(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    assignment_ids: Sequence[UUID] | None = None,
) -> dict[UUID, AssignmentSnapshot]:
    """The derived state of the project's live ``phase`` assignments (or the given subset);
    see ``LoadedAssignments.states``."""
    loaded = await load_assignments(
        db, project_id=project_id, phase=phase, assignment_ids=assignment_ids
    )
    return loaded.states(phase, policy)


async def full_text_candidates(
    db: AsyncSession, *, project_id: UUID, policy: ProjectPolicy
) -> list[UUID]:
    """Article ids kept at title/abstract that have no full-text assignment, in queue order."""
    if not policy.configured:
        return []
    repo = ScreeningRepository(db)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
    )
    sendable = [
        assignment_id for assignment_id, snapshot in snapshots.items() if is_kept(snapshot.state)
    ]
    if not sendable:
        return []
    sent = await repo.assigned_article_ids(project_id=project_id, phase=FULL_TEXT)
    queue = await repo.assignments_with_articles(
        project_id=project_id, phase=TITLE_ABSTRACT, assignment_ids=sendable
    )
    return [article.id for _, article in queue if article.id not in sent]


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
    a never-enrolled article, and a title/abstract include still awaiting full text.
    A project with no choice resolves to no ids. Ids are sorted; no decision, reviewer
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
        len(await full_text_candidates(db, project_id=project_id, policy=policy))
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


def _not_configured() -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.SCREENING_NOT_CONFIGURED, "Screening is not set up for this project."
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


def _record_row(
    rank: int,
    phase: ScreeningPhase,
    source: RecordSource,
    snapshot: AssignmentSnapshot | None,
    viewer_id: UUID,
    roles: ScreeningRoles,
    ta: tuple[Outcome, int] | None = None,
) -> ScreeningRecordRow:
    """One records-list row; nothing of another reviewer leaves here but the outcome.

    ``ta`` is a full-text row's title/abstract outcome and the number of answers that
    decided it, else ``None``.
    """
    mine = (
        next((d for d in snapshot.decisions if d.reviewer_id == viewer_id), None)
        if snapshot is not None
        else None
    )
    outcome = snapshot.state.outcome if snapshot is not None else None
    ta_outcome, ta_reviewer_count = ta if ta is not None else (None, None)
    return ScreeningRecordRow(
        article_id=source.article_id,
        assignment_id=source.assignment_id if snapshot is not None else None,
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
        status=(
            "not_enrolled"
            if snapshot is None
            else record_status(
                snapshot.state,
                seated=snapshot.seats(viewer_id),
                is_arbitrator=roles.can_arbitrate,
                can_review=roles.can_review,
            )
        ),
        my_decision=mine.decision if mine is not None else None,
        my_exclusion_reason=mine.exclusion_reason if mine is not None else None,
        outcome=outcome.decision if outcome is not None else None,
        outcome_exclusion_reason=outcome.exclusion_reason if outcome is not None else None,
        outcome_kind=outcome.kind if outcome is not None else None,
        ta_outcome=ta_outcome.decision if ta_outcome is not None else None,
        ta_outcome_kind=ta_outcome.kind if ta_outcome is not None else None,
        ta_reviewer_count=ta_reviewer_count,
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
        self.screening = ScreeningRepository(db)

    async def records(
        self, project_id: UUID, viewer_id: UUID, phase: ScreeningPhase | None
    ) -> ScreeningRecordsRead:
        """Every article of the project in ``phase``, in queue order, as ``viewer_id`` may see it.

        Without ``phase``: the title/abstract rows, each replaced by the article's
        full-text row once full text is on and the article is enrolled there,
        re-ranked, plus the removed duplicates' ids. Each row keeps its own
        phase's snapshot. The phase reads share no snapshot: a
        transition committed between them can show an overlap for one fetch;
        read-only, it self-heals on the next fetch.
        """
        policy = await load_policy(self.db, project_id)
        reviewer_count = policy.phase(phase or TITLE_ABSTRACT).required
        if reviewer_count is None:
            raise _not_configured()
        roles = await screening_roles(self.db, project_id, viewer_id)
        rows = await self._phase_rows(project_id, viewer_id, phase or TITLE_ABSTRACT, policy, roles)
        removed: list[UUID] = []
        if phase is None:
            if policy.has_full_text:
                full_text_rows = await self._phase_rows(
                    project_id, viewer_id, FULL_TEXT, policy, roles
                )
                rows = _merge_phases(rows, full_text_rows)
            removed = await self.screening.removed_duplicate_ids(project_id=project_id)
        return ScreeningRecordsRead(
            undoable=await self._undoable(project_id, viewer_id, phase, policy) if phase else None,
            phase=phase,
            reviewer_count=reviewer_count,
            inclusion_criteria=await load_inclusion_criteria(self.db, project_id),
            exclusion_reasons=await load_exclusion_reasons(self.db, project_id),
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
    ) -> list[ScreeningRecordRow]:
        """The ``phase`` rows in queue order, from that phase's own snapshots."""
        snapshots = await assignment_states(
            self.db, project_id=project_id, phase=phase, policy=policy
        )
        sources = await self.screening.record_rows(project_id=project_id, phase=phase)
        ta_outcomes: dict[UUID, tuple[Outcome, int]] = {}
        if phase == FULL_TEXT:
            sources = [source for source in sources if source.assignment_id in snapshots]
            ta_outcomes = await self._title_abstract_outcomes(project_id, policy)
        return [
            _record_row(
                rank,
                phase,
                source,
                snapshots.get(source.assignment_id) if source.assignment_id else None,
                viewer_id,
                roles,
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
        policy = await self._policy_for_write(ref.project_id, ref.phase)
        _check_decision_for_phase(ref.phase, body.decision, body.exclusion_reason)
        await self._lock(ref)
        snapshot = await self._snapshot(ref, policy)
        if body.exclusion_reason is not None and body.exclusion_reason not in (
            await load_exclusion_reasons(self.db, ref.project_id)
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_UNKNOWN_EXCLUSION_REASON,
                "The protocol's exclusion reasons changed. Reload and pick again.",
            )
        re_deciding = snapshot.seats(reviewer_id)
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

        By one of those who answered the record, or an arbitrator.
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
                await load_exclusion_reasons(self.db, ref.project_id)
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

    async def _policy_for_write(self, project_id: UUID, phase: ScreeningPhase) -> ProjectPolicy:
        """Lock the project row ``FOR SHARE``, then read who decides: read earlier, it could
        be a choice that a waiting change has just replaced."""
        await self.projects.settings_for_share(project_id)
        policy = await load_policy(self.db, project_id)
        if policy.phase(phase).required is None:
            raise _not_configured()
        return policy

    async def _lock(self, ref: ScreeningAssignmentRef) -> None:
        """The article's title/abstract assignment, then the written one (the lock order)."""
        if ref.phase == FULL_TEXT:
            title_abstract = await self.screening.assignment_id_of(
                project_id=ref.project_id, phase=TITLE_ABSTRACT, article_id=ref.article_id
            )
            if title_abstract is not None:
                await self.screening.lock_assignment(title_abstract)
        await self.screening.lock_assignment(ref.id)

    async def _answered_at_full_text(self, ref: ScreeningAssignmentRef) -> bool:
        return await self.screening.answered_at_full_text(
            project_id=ref.project_id, article_id=ref.article_id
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
        return ScreeningAssignmentRead(
            id=assignment_id,
            project_id=project_id,
            article=ScreeningArticle.model_validate(articles[0][1], from_attributes=True),
            status=caller_status(
                state,
                seated=seated,
                is_arbitrator=roles.can_arbitrate,
                can_review=roles.can_review,
            ),
            my_decision=_decision_read(mine) if mine is not None else None,
            outcome=(
                ScreeningOutcomeRead(
                    kind=outcome.kind,
                    decision=outcome.decision,
                    exclusion_reason=outcome.exclusion_reason,
                    reasons_differ=outcome.reasons_differ,
                )
                if outcome is not None
                else None
            ),
            peer_decisions=[_peer_read(d, names) for d in peers],
            exclusion_reasons=await load_exclusion_reasons(self.db, project_id),
            ai_suggestion=ai_suggestion,
            can_change=may_write and may_redecide(snapshot, policy.phase(ref.phase), viewer_id),
            can_resolve=may_write
            and may_rule(snapshot, ref.phase, seated=seated, is_arbitrator=roles.can_arbitrate),
        )
