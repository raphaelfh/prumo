"""Read-side service for ExtractionRun + its workflow rows.

Owns the queries the API layer was doing inline (3 repository
instantiations in `get_run`, 4 raw `select(Model).where(...)` in
`list_run_reviewers`, the `db.get(ExtractionRun, run_id)` in
`load_run_for_member`, now in `api/deps/scope.py`). The endpoint module now imports from
this service only — never directly from models or repositories.

Errors are domain exceptions; HTTP translation happens in the router.
"""

from __future__ import annotations

import copy
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models.extraction import (
    ExtractionRun,
    ExtractionRunStage,
)
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_versioning import TemplateKind
from app.models.extraction_workflow import (
    ExtractionConsensusDecision,
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionPublishedState,
    ExtractionReviewerDecision,
)
from app.models.project import ProjectMemberRole
from app.models.user import Profile
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.extraction_consensus_decision_repository import (
    ExtractionConsensusDecisionRepository,
)
from app.repositories.extraction_proposal_repository import (
    ExtractionProposalRepository,
)
from app.repositories.extraction_reviewer_decision_repository import (
    ExtractionReviewerDecisionRepository,
)
from app.repositories.extraction_reviewer_state_repository import (
    ExtractionReviewerStateRepository,
)
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.schemas.extraction_run import (
    ConsensusDecisionResponse,
    ProposalRecordResponse,
    PublishedStateResponse,
    ReviewerDecisionResponse,
    RunDetailResponse,
    RunReadyStateResponse,
    RunReviewerProfile,
    RunSummaryResponse,
    RunViewCurrentValue,
    RunViewDerivedJudgment,
    RunViewEntityType,
    RunViewInstance,
    RunViewRemovedDuplicate,
    RunViewResponse,
)
from app.services.derived_judgment_payload import (
    build_derived_judgments_payload,
    values_for_derivation,
)
from app.services.extraction_reviewer_ready_service import ExtractionReviewerReadyService
from app.services.extraction_run_write import RUN_NOT_FOUND_MESSAGE
from app.services.extraction_snapshot import (
    entity_types_for_version,
    general_instructions_for_version,
    pinned_template_rules,
)
from app.services.proposal_generation_read import (
    proposal_reveal_context,
    serialize_proposal_generation,
)
from app.services.run_prompt_context import (
    current_protocol_revision,
    read_pinned_review_question,
    review_question_drift,
)

logger = get_logger(__name__)


class RunNotFoundError(Exception):
    """Raised when a Run lookup returns no row. HTTP translation in router."""


def run_reveals_peers(stage: str, *, can_see_peers: bool, is_arbitrator: bool) -> bool:
    """The run-scoped peer-reveal rule — the ONE truth table shared by the
    ``/view`` unblind, the run's list of participants and the suggestion reads' ran-by scrub (lockstep; do
    not fork a clause-by-clause copy): finalized unblinds everyone,
    consensus unblinds arbitrators, otherwise only callers who may see
    peers (consensus role / unblinded managers via ``caller_can_see_peers``).
    """
    return (
        can_see_peers
        or stage == ExtractionRunStage.FINALIZED.value
        or (stage == ExtractionRunStage.CONSENSUS.value and is_arbitrator)
    )


def _provenance_identity_leaves(prov: dict[str, Any]) -> list[dict[str, Any]]:
    """The snapshot dicts under a provenance payload that can carry ran-by
    identity: the flat snapshot plus every per-section snapshot."""
    leaves = [prov]
    sections = prov.get("sections")
    if isinstance(sections, dict):
        leaves.extend(sec for sec in sections.values() if isinstance(sec, dict))
    return leaves


def scrub_results_ranby(results: dict[str, Any]) -> dict[str, Any]:
    """Strip ran-by identity from ``results['provenance']`` (flat snapshot +
    per-section leaves) — the D8-d rule applied to the run payload itself:
    ``RunSummaryResponse.results`` serializes verbatim on /runs/{id} and
    /view, so a caller the run does not reveal peers to must not receive
    ``ran_by_user_id``/``ran_by_name`` there either (the suggestion reads
    scrub the same identity at their own source). Copy-on-scrub: ``results``
    aliases the ORM row's JSONB payload."""
    prov = results.get("provenance")
    if not isinstance(prov, dict):
        return results
    if not any(
        "ran_by_user_id" in leaf or "ran_by_name" in leaf
        for leaf in _provenance_identity_leaves(prov)
    ):
        return results
    scrubbed = copy.deepcopy(results)
    for leaf in _provenance_identity_leaves(scrubbed["provenance"]):
        leaf.pop("ran_by_user_id", None)
        leaf.pop("ran_by_name", None)
    return scrubbed


async def get_run_or_raise(db: AsyncSession, run_id: UUID) -> RunSummaryResponse:
    """Load a Run by id and return it as a RunSummaryResponse schema.

    Raises RunNotFoundError when no row matches. The schema (not the ORM)
    is returned so the endpoint module never touches `app.models.*`.
    """
    run = await db.get(ExtractionRun, run_id)
    if run is None:
        raise RunNotFoundError(RUN_NOT_FOUND_MESSAGE)
    return RunSummaryResponse.model_validate(run)


async def get_run_with_workflow_history(
    db: AsyncSession,
    run_id: UUID,
    *,
    caller_id: UUID,
    can_see_peers: bool,
    caller_is_arbitrator: bool = False,
) -> RunDetailResponse:
    """Aggregate the full read-side view of a Run: header + every workflow
    row (proposals, reviewer decisions, consensus decisions, published
    states). Returns the response schema directly so the endpoint just wraps
    it in ApiResponse.success.

    Blind-review enforcement (API path): the backend reaches these tables as
    ``service_role`` (RLS bypassed), so this filter — not RLS — guards the
    server read. Unless the caller can see peers (consensus member, or a
    manager with the live per-kind setting on), the run is ``finalized``, or the
    caller is an arbitrator and the run has reached ``consensus`` (auto-reveal),
    a reviewer sees only their OWN human proposals and reviewer decisions;
    AI/system proposals, consensus rulings and published states stay visible
    (shared, post-divergence artifacts). ``peers_revealed`` echoes the effective
    unblind so the client need not re-derive it.

    NOTE on the deliberate API-stricter-than-RLS split for managers: the
    reviewer↔reviewer boundary is enforced identically here AND in RLS
    migration ``0025_reviewer_scoped_select_rls`` AND in
    ``resolve_caller_current_values`` (lockstep copies). The MANAGER case is
    intentionally handled ONLY at the API/app layer via the live per-kind
    ``managers_see_reviewers`` project setting — RLS 0025 still allows
    managers through (it only restricts the ``reviewer`` role), so the
    stricter gate lives here via ``can_see_peers``. Do NOT move the manager
    check into RLS or ``resolve_caller_current_values``.
    """
    run = await db.get(ExtractionRun, run_id)
    if run is None:
        raise RunNotFoundError(RUN_NOT_FOUND_MESSAGE)

    proposals = await ExtractionProposalRepository(db).list_by_run(run_id)
    decisions = await ExtractionReviewerDecisionRepository(db).list_by_run(run_id)
    consensus = await ExtractionConsensusDecisionRepository(db).list_by_run(run_id)
    published_rows = (
        (
            await db.execute(
                select(ExtractionPublishedState).where(ExtractionPublishedState.run_id == run_id)
            )
        )
        .scalars()
        .all()
    )

    # Auto-reveal on consensus entry (run-scoped, arbitrators only): a blind
    # manager must see peers to adjudicate, so an arbitrator is unblinded once
    # the run reaches CONSENSUS — mirroring the FINALIZED auto-unblind below.
    # Plain reviewers stay blind to peers even in consensus. This relaxes only
    # the manager API path (RLS 0025 already lets arbitrators read peer rows),
    # so the reviewer↔reviewer lockstep boundary is unchanged.
    unblinded = run_reveals_peers(
        run.stage, can_see_peers=can_see_peers, is_arbitrator=caller_is_arbitrator
    )
    if unblinded:
        visible_proposals = proposals
        visible_decisions = decisions
    else:
        visible_proposals = [
            p
            for p in proposals
            if p.source != ExtractionProposalSource.HUMAN.value or p.source_user_id == caller_id
        ]
        visible_decisions = [d for d in decisions if d.reviewer_id == caller_id]

    run_summary = RunSummaryResponse.model_validate(run)
    if not unblinded:
        run_summary = run_summary.model_copy(
            update={"results": scrub_results_ranby(run_summary.results)}
        )
    context = await proposal_reveal_context(
        db, visible_proposals, revealed_run_ids={run_id} if unblinded else set()
    )
    return RunDetailResponse(
        run=run_summary,
        proposals=[
            ProposalRecordResponse.model_validate(
                {
                    **{name: getattr(p, name) for name in ProposalRecordResponse.model_fields},
                    **serialize_proposal_generation(p, context),
                }
            )
            for p in visible_proposals
        ],
        decisions=[ReviewerDecisionResponse.model_validate(d) for d in visible_decisions],
        consensus_decisions=[ConsensusDecisionResponse.model_validate(c) for c in consensus],
        published_states=[PublishedStateResponse.model_validate(ps) for ps in published_rows],
        peers_revealed=unblinded,
    )


async def _entity_types_for_run(
    db: AsyncSession, run: RunSummaryResponse
) -> list[RunViewEntityType]:
    """Frozen entity_types tree from the run's version snapshot.

    Thin wrapper over the shared provider in ``extraction_snapshot`` (B-2):
    the run view and both AI prompt services read the SAME pinned tree with
    the same narrow/empty/heterogeneous -> live fallback chain.
    """
    return await entity_types_for_version(
        db, version_id=run.version_id, template_id=run.template_id
    )


async def _instances_for_run(db: AsyncSession, run: RunSummaryResponse) -> list[RunViewInstance]:
    """Instances scoped to the run's (article_id, template_id) pair.

    Instances are NOT run-scoped (no run_id column on extraction_instances).
    The canonical scope is (article_id, template_id) — identical to the
    predicate used in ExtractionExportService._load_instances_for_runs.
    Ordered by (entity_type_id, sort_order) for stable, grouped rendering.
    """
    rows = (
        (
            await db.execute(
                select(ExtractionInstance)
                .where(
                    ExtractionInstance.article_id == run.article_id,
                    ExtractionInstance.template_id == run.template_id,
                )
                .order_by(ExtractionInstance.entity_type_id, ExtractionInstance.sort_order)
            )
        )
        .scalars()
        .all()
    )
    return [RunViewInstance.model_validate(i) for i in rows]


async def resolve_caller_current_values(
    db: AsyncSession,
    run_id: UUID,
    *,
    caller_id: UUID,
) -> list[RunViewCurrentValue]:
    """The caller's current value per (instance, field) coordinate.

    Mirrors the frontend ``loadValuesForUser`` it replaces, value-for-value:
      Layer 1 (base): the caller's own human proposals. The ``system`` rows of
        a reopened run (what was published before) are nobody's answer: the
        later stages read decisions only, so the form offers them next to the
        question and ``ExtractionReviewService.keep_published`` records the
        caller's decision;
      Layer 2 (override): the caller's current reviewer decision per coord,
        resolved through the materialized ``extraction_reviewer_states`` pointer
        (``current_decision_id`` -> the live ``extraction_reviewer_decisions`` row).
    ``reject`` decisions are kept (the client clears the coord but the audit row
    stays). Caller-scoped: only ``reviewer_id == caller_id`` /
    ``source_user_id == caller_id`` rows — this is the 4th lockstep copy of the
    blind predicate and MUST stay identical to migration 0025 + the service
    filter in get_run_with_workflow_history.

    NOTE: ``ExtractionExportService._load_reviewer_cells`` looks similar but
    encodes a DIFFERENT contract (it sources ``accept_proposal`` from the
    accepted proposal and keeps ``reject`` as a rejected cell, with no
    human-proposal base layer).
    This resolver mirrors the FRONTEND ``loadValuesForUser`` it replaces, not the
    export contract — do NOT DRY them together, or run-open values diverge from
    the form's current behavior (Invariant 6). The two reads below are
    independent but run sequentially on the shared AsyncSession (a single
    asyncpg connection cannot multiplex, so ``asyncio.gather`` here is unsafe);
    this matches the sequential read pattern of the composed
    get_run_with_workflow_history. Merging them into one CTE is a possible future
    optimization, deliberately not taken here to keep this security-sensitive
    resolver simple.
    """
    merged: dict[tuple[UUID, UUID], RunViewCurrentValue] = {}

    # Layer 1 — the caller's own human proposals, newest-first; first-per-coord
    # wins (ties on created_at are skipped by the `key in merged` guard below).
    proposal_rows = (
        (
            await db.execute(
                select(ExtractionProposalRecord)
                .where(
                    ExtractionProposalRecord.run_id == run_id,
                    ExtractionProposalRecord.source == ExtractionProposalSource.HUMAN.value,
                    ExtractionProposalRecord.source_user_id == caller_id,
                )
                .order_by(ExtractionProposalRecord.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    for p in proposal_rows:
        key = (p.instance_id, p.field_id)
        if key in merged:
            continue
        merged[key] = RunViewCurrentValue(
            instance_id=p.instance_id,
            field_id=p.field_id,
            value=p.proposed_value,
            decision="human_proposal",
        )

    # Layer 2 — caller's current reviewer decision per coord (overrides Layer 1).
    for decision in await ExtractionReviewerStateRepository(db).current_decisions(
        run_id, caller_id
    ):
        merged[(decision.instance_id, decision.field_id)] = RunViewCurrentValue(
            instance_id=decision.instance_id,
            field_id=decision.field_id,
            value=decision.value,
            decision=decision.decision,
        )

    return list(merged.values())


async def build_run_view(
    db: AsyncSession,
    run_id: UUID,
    *,
    caller_id: UUID,
    can_see_peers: bool,
    caller_is_arbitrator: bool = False,
) -> RunViewResponse:
    """The one-round-trip run-open view: the blind-filtered run detail plus the
    frozen entity_types tree, the caller's current_values, and the instances
    scoped to the run's (article_id, template_id). COMPOSES
    get_run_with_workflow_history (the single blind filter) — it never re-queries
    the workflow tables, so the blind boundary cannot drift. The composed
    ``detail.run`` (a RunSummaryResponse) already carries ``version_id`` /
    ``template_id`` / ``stage`` / ``article_id``, so there is no second ORM
    fetch of the run here."""
    detail = await get_run_with_workflow_history(
        db,
        run_id,
        caller_id=caller_id,
        can_see_peers=can_see_peers,
        caller_is_arbitrator=caller_is_arbitrator,
    )

    entity_types = await _entity_types_for_run(db, detail.run)
    current_values = (
        await resolve_caller_current_values(
            db,
            run_id,
            caller_id=caller_id,
        )
        if detail.run.stage in ExtractionRunStage.with_current_values()
        else []
    )
    instances = await _instances_for_run(db, detail.run)

    derived_judgments: list[RunViewDerivedJudgment] = []
    scope_rules: dict[str, Any] | None = None
    if detail.run.kind == TemplateKind.QUALITY_ASSESSMENT.value:
        # The rules frozen in the run's pinned version, never the live schema.
        rules = (await pinned_template_rules(db, [detail.run.version_id])).get(
            detail.run.version_id, {}
        )
        scope_rules = rules.get("scope_rules")
        # Both value sets are already loaded on `detail` and already returned to
        # every caller, so the choice adds no query and no new blind surface.
        derived_judgments = build_derived_judgments_payload(
            template_schema=rules,
            entity_types=entity_types,
            instances=instances,
            values=values_for_derivation(
                peers_revealed=detail.peers_revealed,
                published_states=detail.published_states,
                current_values=current_values,
            ),
        )

    # Kind-neutral on purpose: nesting this in the quality-assessment branch
    # above would silently null the pin for extraction runs, which carry it too.
    general_instructions = await general_instructions_for_version(db, detail.run.version_id)
    # A pure READ of the run's pin — never ``resolve_run_prompt_context``, which
    # installs one. A read path must not take the row lock or write provenance.
    review_pin = read_pinned_review_question(detail.run.results)
    protocol_revision = await current_protocol_revision(db, detail.run.project_id)

    # include_peers reuses detail.peers_revealed (the single blind source), so
    # what is told about the others cannot drift from the row filter.
    ready = (
        await ExtractionReviewerReadyService(db).ready_summary(
            run_id=run_id, caller_id=caller_id, include_peers=detail.peers_revealed
        )
        if detail.run.stage in ExtractionRunStage.with_current_values()
        else RunReadyStateResponse(
            ready_count=0, answered_count=None, reviewer_count=0, reviewers_ready=[]
        )
    )
    others = (
        await ExtractionReviewerReadyService(db).others_on_runs(
            project_id=detail.run.project_id, user_id=caller_id, run_ids=[run_id]
        )
        if caller_is_arbitrator
        else {}
    )

    removal = await DuplicateRepository(db).removal_of(
        project_id=detail.run.project_id, article_id=detail.run.article_id
    )
    removed_duplicate = (
        RunViewRemovedDuplicate(
            title=removal.title,
            kept_article_id=removal.kept_article_id,
            kept_title=removal.kept_title,
            takes_answers=removal.worked,
        )
        if removal is not None
        else None
    )

    return RunViewResponse(
        run=detail.run,
        proposals=detail.proposals,
        decisions=detail.decisions,
        consensus_decisions=detail.consensus_decisions,
        published_states=detail.published_states,
        entity_types=entity_types,
        current_values=current_values,
        instances=instances,
        ready_count=ready.ready_count,
        answered_count=ready.answered_count,
        reviewer_count=ready.reviewer_count,
        reviewers_ready=ready.reviewers_ready,
        others=others.get(run_id),
        removed_duplicate=removed_duplicate,
        derived_judgments=derived_judgments,
        scope_rules=scope_rules,
        general_instructions=general_instructions,
        review_question=review_pin.text if review_pin else None,
        review_question_revision=review_pin.revision if review_pin else None,
        project_protocol_revision=protocol_revision,
        review_question_drift=bool(review_question_drift(review_pin, protocol_revision)),
        peers_revealed=detail.peers_revealed,
    )


async def is_run_arbitrator(db: AsyncSession, project_id: UUID, user_id: UUID) -> bool:
    """True when the user is a project ``manager`` or ``consensus`` member —
    the roles allowed to see cross-reviewer divergence before a run is
    finalized. The run-read endpoint uses this to decide whether to blind the
    workflow history. Kept in the service layer so the endpoint imports only
    from ``app.services`` (layered-architecture rule).
    """
    member = await ProjectMemberRepository(db).get_member(project_id, user_id)
    return member is not None and member.role in (
        ProjectMemberRole.MANAGER,
        ProjectMemberRole.CONSENSUS,
    )


async def caller_can_see_peers(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, kind: str
) -> bool:
    """Read-blinding decision (distinct from is_run_arbitrator's resolution role).

    consensus members always see peers; reviewers/viewers never; managers see
    peers only when the project's live, per-kind setting
    ``settings.managers_see_reviewers[kind]`` is true. Finalized-stage opening is
    handled by the run-stage branch in get_run_with_workflow_history, not here.

    Deliberately SEPARATE from is_run_arbitrator: that predicate gates
    consensus-resolution permission (manager+consensus → True). This one gates
    read visibility and has different semantics for managers.
    """
    member = await ProjectMemberRepository(db).get_member(project_id, user_id)
    if member is None:
        return False
    if member.role == ProjectMemberRole.CONSENSUS:
        return True
    if member.role == ProjectMemberRole.MANAGER:
        project = await ProjectRepository(db).get_by_id(project_id)
        settings = (project.settings if project else None) or {}
        per_kind = settings.get("managers_see_reviewers") or {}
        return bool(per_kind.get(kind, False))
    return False


async def list_run_participants(
    db: AsyncSession, run: RunSummaryResponse, *, caller_id: UUID
) -> list[RunReviewerProfile]:
    """Everybody who took part in the run (as human proposer, reviewer, or
    arbitrator), with their names; only the caller unless the run reveals
    peers to them.
    """
    revealed = run_reveals_peers(
        run.stage,
        can_see_peers=await caller_can_see_peers(
            db, project_id=run.project_id, user_id=caller_id, kind=run.kind
        ),
        is_arbitrator=await is_run_arbitrator(db, run.project_id, caller_id),
    )
    run_id = run.id
    user_ids: set[UUID] = set()

    proposal_users = (
        (
            await db.execute(
                select(ExtractionProposalRecord.source_user_id).where(
                    ExtractionProposalRecord.run_id == run_id,
                    ExtractionProposalRecord.source_user_id.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    user_ids.update(uid for uid in proposal_users if uid is not None)

    decision_users = (
        (
            await db.execute(
                select(ExtractionReviewerDecision.reviewer_id).where(
                    ExtractionReviewerDecision.run_id == run_id,
                )
            )
        )
        .scalars()
        .all()
    )
    user_ids.update(decision_users)

    consensus_users = (
        (
            await db.execute(
                select(ExtractionConsensusDecision.consensus_user_id).where(
                    ExtractionConsensusDecision.run_id == run_id,
                )
            )
        )
        .scalars()
        .all()
    )
    user_ids.update(consensus_users)
    if not revealed:
        user_ids &= {caller_id}

    if not user_ids:
        return []

    profiles = (
        (await db.execute(select(Profile).where(Profile.id.in_(list(user_ids))))).scalars().all()
    )

    return [
        RunReviewerProfile(
            id=p.id,
            full_name=p.full_name,
            avatar_url=p.avatar_url,
        )
        for p in profiles
    ]


# ---------------------------------------------------------------------------
# Article-scoped run-resolution queries
# ---------------------------------------------------------------------------


async def find_finalized_run(
    db: AsyncSession,
    article_id: UUID,
    *,
    template_id: UUID | None = None,
) -> RunSummaryResponse | None:
    """Return the latest finalized extraction run for the article, or None.

    Parity with frontend ``findLatestFinalizedRun``:
    - kind = 'extraction'
    - stage = 'finalized'
    - optional template_id filter
    - ordered by created_at DESC, newest wins
    """
    stmt = (
        select(ExtractionRun)
        .where(
            ExtractionRun.article_id == article_id,
            ExtractionRun.kind == "extraction",
            ExtractionRun.stage == ExtractionRunStage.FINALIZED.value,
        )
        .order_by(ExtractionRun.created_at.desc())
        .limit(1)
    )
    if template_id is not None:
        stmt = stmt.where(ExtractionRun.template_id == template_id)

    run = (await db.execute(stmt)).scalars().first()
    return RunSummaryResponse.model_validate(run) if run is not None else None
