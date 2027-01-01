"""Run lifecycle service: create + advance stage with precondition checks."""

import json
from collections.abc import Collection
from datetime import UTC, datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy import and_, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.extraction import (
    ExtractionRun,
    ExtractionRunStage,
    ExtractionRunStatus,
    ProjectExtractionTemplate,
    TemplateKind,
)
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.models.extraction_workflow import (
    ExtractionConsensusDecision,
    ExtractionConsensusMode,
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionPublishedState,
    ExtractionReviewerDecision,
    ExtractionReviewerState,
)
from app.services.article_read_service import ArticleNotFoundError, hold_for_extraction
from app.services.extraction_consensus_service import ExtractionConsensusService
from app.services.extraction_review_service import ExtractionReviewService
from app.services.extraction_reviewer_ready_service import ExtractionReviewerReadyService
from app.services.extraction_run_write import (
    RUN_NOT_FOUND_MESSAGE,
    load_run_for_update,
    moved_on_message,
)
from app.services.hitl_config_service import HitlConfigService
from app.services.published_dropped_gate import dropped_published_count
from app.services.qa_divergence_gate import divergence_rationale_failure
from app.services.value_semantics import is_value_filled, resolve_reviewer_value, strip_verification

# Frozen: the export classifies `no_conflict` consensus rows by equality with this
# text; editing it reclassifies past rows.
APPROVE_ALL_RATIONALE: Final[str] = "Approved: reviewers agree (Phase 2 approve-all)."


class InvalidStageTransitionError(AppError):
    """A step of the run refused. A person reads ``message`` on the run screen, and the
    screen acts on ``code`` where a refusal has a way on.
    """

    CODE = "STEP_REFUSED"
    STATUS = 400

    def __init__(self, message: str, *, details: dict[str, Any] | None = None) -> None:
        super().__init__(code=self.CODE, message=message, status_code=self.STATUS, details=details)


class TemplateVersionNotFoundError(Exception):
    """Raised when no active TemplateVersion exists for a template."""


class TemplateNotFoundError(Exception):
    """Raised when no ProjectExtractionTemplate exists for the supplied id."""


class CannotReopenRunError(InvalidStageTransitionError):
    """Raised when a Run cannot be reopened (e.g., not finalized)."""


class CreateRunInputError(Exception):
    """Raised when create_run receives cross-project or otherwise invalid ids."""


class EmptyFinalizeError(InvalidStageTransitionError):
    """Raised when a Run cannot be finalized because it has no consensus
    decisions. A FINALIZED Run is meant to represent "the canonical
    PublishedState is set" — finalizing without any consensus decision
    produces an empty-but-published Run, which is logically incoherent
    and breaks downstream consumers that assume PublishedState rows exist.
    """


class IncompleteFinalizeError(InvalidStageTransitionError):
    """Raised when a Run cannot be finalized because one or more REQUIRED
    fields on an existing instance have no resolved value.

    This is the authoritative server-side mirror of the frontend
    completeness gate (``frontend/lib/extraction/progress.ts``): a run may
    not publish while required data is missing. "Resolved value" means a
    non-empty published value OR a non-empty current reviewer decision
    (``accept_proposal`` resolves through the referenced proposal;
    ``reject`` counts as unfilled). Completeness is measured per EXISTING
    instance (no phantom instances), so an optional many-cardinality entity
    type with zero instances — e.g. CHARMS ``prediction_models`` with no
    models — does not block. See ADR 0009.
    """


class DivergenceRationaleError(InvalidStageTransitionError):
    """A published judgment overrides its derived default with no rationale."""


class AnswersDifferError(InvalidStageTransitionError):
    """Reviewers gave different answers to a question and nobody settled it."""

    CODE = "ANSWERS_DIFFER"


class PublishedValuesDroppedError(InvalidStageTransitionError):
    """The revision would leave published answers out, more than the person agreed to.

    ``details.count`` is how many; saying it back as ``drop_published`` publishes without them.
    """

    CODE = "PUBLISHED_VALUES_DROPPED"
    STATUS = 409

    def __init__(self, count: int) -> None:
        super().__init__(
            f"Published answers that are not in this version: {count}. "
            "Keep them, or confirm that they leave the article.",
            details={"count": count},
        )


class NotAloneError(InvalidStageTransitionError):
    """``finish_and_publish`` on an article somebody else can answer, or did."""

    CODE = "NOT_ALONE"
    STATUS = 409


# Allowed transitions: from -> set of valid target stages
_ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    ExtractionRunStage.PENDING.value: {
        ExtractionRunStage.EXTRACT.value,
        ExtractionRunStage.CANCELLED.value,
    },
    ExtractionRunStage.EXTRACT.value: {
        ExtractionRunStage.CONSENSUS.value,
        ExtractionRunStage.CANCELLED.value,
    },
    ExtractionRunStage.CONSENSUS.value: {
        ExtractionRunStage.FINALIZED.value,
        ExtractionRunStage.CANCELLED.value,
    },
    ExtractionRunStage.FINALIZED.value: set(),  # terminal
    ExtractionRunStage.CANCELLED.value: set(),  # terminal
}


class RunLifecycleService:
    """Owns Run creation and stage transitions."""

    def __init__(self, db: AsyncSession):
        self.db = db
        self._hitl = HitlConfigService(db)

    async def create_run(
        self,
        *,
        project_id: UUID,
        article_id: UUID,
        project_template_id: UUID,
        user_id: UUID,
        parameters: dict[str, Any] | None = None,
    ) -> ExtractionRun:
        # BOLA defense: verify both the article and the template belong to the
        # requested project before materialising any state.
        await self.hold_article(project_id=project_id, article_id=article_id)

        # Resolve template (for kind) — must exist and belong to the same
        # project. FOR SHARE so the active-version resolution below
        # serializes with TemplateVersionService.republish (FOR UPDATE on
        # the same row): without it a run created concurrently with a
        # republish could pin the just-deactivated version and miss the
        # re-pin UPDATE (which only sees committed runs).
        template = (
            await self.db.execute(
                select(ProjectExtractionTemplate)
                .where(ProjectExtractionTemplate.id == project_template_id)
                .with_for_update(read=True)
            )
        ).scalar_one_or_none()
        if template is None or template.project_id != project_id:
            raise TemplateNotFoundError(f"Template {project_template_id} not found")

        version = await self._active_version(project_template_id)

        snapshot = await self._hitl.resolve_snapshot(project_id, project_template_id)

        run = ExtractionRun(
            project_id=project_id,
            article_id=article_id,
            template_id=project_template_id,
            kind=template.kind,
            version_id=version.id,
            hitl_config_snapshot=snapshot,
            stage=ExtractionRunStage.PENDING.value,
            status=ExtractionRunStatus.PENDING.value,
            parameters=parameters or {},
            results={},
            created_by=user_id,
        )
        self.db.add(run)
        await self.db.flush()
        await self.db.refresh(run)
        return run

    async def hold_article(self, *, project_id: UUID, article_id: UUID) -> None:
        """:func:`hold_for_extraction`, answering a missing or foreign article as a run does.

        One message for both, to avoid leaking which UUIDs are valid in other projects.
        """
        try:
            await hold_for_extraction(self.db, project_id=project_id, article_id=article_id)
        except ArticleNotFoundError as exc:
            raise CreateRunInputError(
                f"article {article_id} does not belong to project {project_id}"
            ) from exc

    async def advance_stage(
        self,
        *,
        run_id: UUID,
        target_stage: ExtractionRunStage | str,
        user_id: UUID,  # noqa: ARG002 — captured for audit later
        drop_published: int = 0,
    ) -> ExtractionRun:
        """Move the run one stage on, through the gates of that stage.

        ``drop_published``: how many published answers of the reopened article the person
        knows this version leaves out.
        """
        target = (
            target_stage.value if isinstance(target_stage, ExtractionRunStage) else target_stage
        )
        # Lock the row for the duration of the transaction so two concurrent
        # callers cannot both pass the precondition check and silently
        # overwrite each other's transition.
        run = await load_run_for_update(self.db, run_id)
        if run is None:
            raise ValueError(RUN_NOT_FOUND_MESSAGE)
        allowed = _ALLOWED_TRANSITIONS.get(run.stage, set())
        if target not in allowed:
            raise InvalidStageTransitionError(moved_on_message(run.stage))
        if (
            target == ExtractionRunStage.CONSENSUS.value
            and run.kind == TemplateKind.QUALITY_ASSESSMENT.value
        ):
            # D8-c: QA extract wrote human proposals until this cycle; the
            # compare table, select_existing, and single-user exports read
            # decisions. Materialize each reviewer's newest human proposal as
            # an 'edit' decision before the stage flips (record_decision's
            # stage gate requires 'extract'). Covers runs mid-flight at
            # deploy; post-D8 runs whose reviewers autosaved decisions have
            # nothing left to materialize.
            await ExtractionReviewService(self.db).materialize_qa_decisions(run)
        if target == ExtractionRunStage.FINALIZED.value:
            # Invariant: a FINALIZED run must carry at least one published
            # value, which in turn requires at least one ConsensusDecision
            # (manual_override or select_existing). Without this the UI
            # shows a "Published" badge over a run that has nothing to
            # display, and downstream consumers that join on
            # ExtractionPublishedState return empty sets without warning.
            consensus_count = (
                await self.db.execute(
                    select(func.count())
                    .select_from(ExtractionConsensusDecision)
                    .where(ExtractionConsensusDecision.run_id == run_id)
                )
            ).scalar_one()
            if consensus_count == 0:
                raise EmptyFinalizeError(
                    "Nothing is settled yet, so there is nothing to publish. "
                    "Choose at least one final answer first."
                )
            # Completeness gate (extraction only): every required field of
            # every existing instance must carry a resolved value before
            # publishing. Mirrors the frontend progress metric on the
            # authoritative side. Quality-assessment runs keep the
            # consensus-only rule above — their finalize semantics are out of
            # scope for this decision. See ADR 0009.
            answered = await self._filled_coords(run.id)
            if run.kind == TemplateKind.EXTRACTION.value:
                missing = await self._find_unfilled_required_coords(run, answered)
                if missing:
                    raise IncompleteFinalizeError(
                        "Not published. Required questions without a final answer: "
                        f"{len(missing)}. Choose an answer for each, then publish."
                    )
            # Kind-neutral by construction: a template with no derived spec exits first.
            if blocked := await divergence_rationale_failure(self.db, run):
                raise DivergenceRationaleError(blocked)
            dropped = await dropped_published_count(self.db, run, answered=answered)
            if dropped > drop_published:
                raise PublishedValuesDroppedError(dropped)
        run.stage = target
        if target == ExtractionRunStage.CANCELLED.value:
            run.status = ExtractionRunStatus.FAILED.value
        elif target == ExtractionRunStage.FINALIZED.value:
            run.status = ExtractionRunStatus.COMPLETED.value
        await self.db.flush()
        await self.db.refresh(run)
        return run

    async def finish_and_publish(
        self, *, run_id: UUID, user_id: UUID, drop_published: int = 0
    ) -> tuple[ExtractionRun, int]:
        """Mark ready, consensus and publish in one step, for somebody who works on it alone.

        The same three steps with the same gates: a refusal of any of them leaves the run as
        it was. Refused while somebody else can answer, or did before they left
        (``others_on_runs``): their work is compared first.
        """
        run = await load_run_for_update(self.db, run_id)
        if run is None:
            raise ValueError(RUN_NOT_FOUND_MESSAGE)
        if run.stage != ExtractionRunStage.EXTRACT.value:
            raise InvalidStageTransitionError(moved_on_message(run.stage))
        ready = ExtractionReviewerReadyService(self.db)
        others = await ready.others_on_runs(
            project_id=run.project_id, user_id=user_id, run_ids=[run_id]
        )
        if others[run_id] != "none":
            raise NotAloneError(
                "Not published. Somebody else works on this article too, or did before, "
                "so the answers are compared first."
            )
        async with self.db.begin_nested():
            await ready.mark_ready(run_id=run_id, reviewer_id=user_id, is_ready=True)
            await self.advance_stage(
                run_id=run_id, target_stage=ExtractionRunStage.CONSENSUS, user_id=user_id
            )
            return await self.approve_and_finalize(
                run_id=run_id, user_id=user_id, drop_published=drop_published
            )

    async def approve_and_finalize(
        self, *, run_id: UUID, user_id: UUID, drop_published: int = 0
    ) -> tuple[ExtractionRun, int]:
        """Atomically publish every agreed-but-unpublished coord, then finalize.

        The single-action "Publish" for both run kinds: each
        existing-instance × field coord that has a single unambiguous resolved
        reviewer value and no ``PublishedState`` yet is published via
        ``ExtractionConsensusService.record_consensus`` (a ``manual_override``), then the
        run advances CONSENSUS → FINALIZED. Because the publishes and the finalize gates
        run in the SAME transaction, ``EmptyFinalizeError`` and ``IncompleteFinalizeError``
        become satisfiable naturally (the no-divergence dead-end is gone). Coords whose
        reviewers still diverge unresolved are rejected so the manager resolves them
        first via the per-coord consensus endpoint. QA runs qualify since D8
        materializes reviewer decisions at consensus entry — their staged flow
        (mark ready → start consensus → approve) mirrors extraction; only the
        required-field completeness gate stays extraction-only (ADR-0009).
        """
        run = await load_run_for_update(self.db, run_id)
        if run is None:
            raise ValueError(RUN_NOT_FOUND_MESSAGE)
        if run.stage != ExtractionRunStage.CONSENSUS.value:
            raise InvalidStageTransitionError(moved_on_message(run.stage))
        to_publish, unresolved = await self._agreed_unpublished_values(run)
        if unresolved:
            raise AnswersDifferError(
                "Not published. Questions with different answers still to settle: "
                f"{len(unresolved)}. Settle each one, then publish."
            )
        consensus = ExtractionConsensusService(self.db)
        for (instance_id, field_id), envelope in to_publish.items():
            await consensus.record_consensus(
                run_id=run_id,
                instance_id=instance_id,
                field_id=field_id,
                consensus_user_id=user_id,
                mode=ExtractionConsensusMode.MANUAL_OVERRIDE,
                value=envelope,
                rationale=APPROVE_ALL_RATIONALE,
                # Agreed values may include accepted AI proposals that were never
                # validated; the read-only value-envelope audit covers them.
                enforce_contract=False,
            )
        finalized = await self.advance_stage(
            run_id=run_id,
            target_stage=ExtractionRunStage.FINALIZED,
            user_id=user_id,
            drop_published=drop_published,
        )
        return finalized, len(to_publish)

    async def _agreed_unpublished_values(
        self, run: ExtractionRun
    ) -> tuple[dict[tuple[UUID, UUID], Any], list[tuple[UUID, UUID]]]:
        """Per existing-instance × field coord with NO ``PublishedState`` yet: the single
        agreed value envelope to publish, plus the coords that still diverge unresolved.

        Distinctness is compared on the FULL value envelope (Phase B, decision G):
        ``{"value":"5","unit":"mg"}`` and ``{"value":"5","unit":"g"}`` are a conflict, not
        agreement — keying on the unit-stripped scalar used to publish one unit silently.
        The original envelope is published verbatim into ``PublishedState.value``. Mirrors
        ``_filled_coords`` resolution (``reject`` skipped; ``accept_proposal`` resolves
        through the referenced proposal). One distinct envelope → publishable; ≥2 →
        unresolved divergence; coords already carrying a ``PublishedState``
        (manager-resolved) are skipped.
        """
        published_coords = {
            (instance_id, field_id)
            for instance_id, field_id in (
                await self.db.execute(
                    select(
                        ExtractionPublishedState.instance_id,
                        ExtractionPublishedState.field_id,
                    ).where(ExtractionPublishedState.run_id == run.id)
                )
            ).all()
        }

        # One pass over each reviewer's current value: first distinct value per
        # unpublished coord is the publish candidate; a second DIFFERENT value
        # (compared on the FULL envelope, so a unit/structured difference counts)
        # demotes the coord to unresolved.
        to_publish: dict[tuple[UUID, UUID], Any] = {}
        seen_key: dict[tuple[UUID, UUID], str] = {}
        unresolved: set[tuple[UUID, UUID]] = set()
        for instance_id, field_id, resolved in await self._resolved_reviewer_values(run.id):
            coord = (instance_id, field_id)
            if coord in published_coords or coord in unresolved:
                continue
            key = json.dumps(resolved, sort_keys=True, default=str)
            if coord not in seen_key:
                seen_key[coord] = key
                to_publish[coord] = resolved
            elif seen_key[coord] != key:
                del to_publish[coord]
                unresolved.add(coord)
        return to_publish, list(unresolved)

    async def _find_unfilled_required_coords(
        self, run: ExtractionRun, filled: Collection[tuple[UUID, UUID]]
    ) -> list[tuple[UUID, UUID]]:
        """Return ``(instance_id, field_id)`` for every required field that
        lacks a resolved value on this run.

        Required-field metadata is read from the run's frozen template
        version snapshot (so a mid-run template edit cannot change the gate),
        and measured per EXISTING instance — entity types with no instances
        contribute nothing, which is how an optional many-cardinality entity
        type (e.g. CHARMS ``prediction_models`` with zero models) stays
        finalizable. An empty list means "complete".
        """
        version = await self.db.get(ExtractionTemplateVersion, run.version_id)
        schema = (version.schema_ if version is not None else None) or {}
        required_by_entity: dict[UUID, set[UUID]] = {}
        for et in schema.get("entity_types", []):
            req = {UUID(str(f["id"])) for f in et.get("fields", []) if f.get("is_required")}
            if req:
                required_by_entity[UUID(str(et["id"]))] = req
        if not required_by_entity:
            return []

        instance_rows = (
            await self.db.execute(
                select(
                    ExtractionInstance.id,
                    ExtractionInstance.entity_type_id,
                ).where(
                    ExtractionInstance.article_id == run.article_id,
                    ExtractionInstance.template_id == run.template_id,
                )
            )
        ).all()

        missing: list[tuple[UUID, UUID]] = []
        for instance_id, entity_type_id in instance_rows:
            for field_id in required_by_entity.get(entity_type_id, set()):
                if (instance_id, field_id) not in filled:
                    missing.append((instance_id, field_id))
        return missing

    async def _filled_coords(self, run_id: UUID) -> set[tuple[UUID, UUID]]:
        """The set of ``(instance_id, field_id)`` coords on a run that hold a
        resolved, non-empty value — the union of published (consensus)
        values and each reviewer's current decision.

        ``accept_proposal`` decisions may carry their value on the referenced
        proposal rather than the decision row, so those resolve through a
        proposal-value map. ``reject`` decisions never count as filled.
        """
        filled: set[tuple[UUID, UUID]] = set()

        published_rows = (
            await self.db.execute(
                select(
                    ExtractionPublishedState.instance_id,
                    ExtractionPublishedState.field_id,
                    ExtractionPublishedState.value,
                ).where(ExtractionPublishedState.run_id == run_id)
            )
        ).all()
        for instance_id, field_id, value in published_rows:
            if is_value_filled(value):
                filled.add((instance_id, field_id))

        for instance_id, field_id, _resolved in await self._resolved_reviewer_values(run_id):
            filled.add((instance_id, field_id))

        return filled

    async def _resolved_reviewer_values(self, run_id: UUID) -> list[tuple[UUID, UUID, Any]]:
        """Each reviewer's current non-empty resolved value envelope per coord:
        ``(instance_id, field_id, envelope)``.

        ``reject`` is skipped; an ``accept_proposal`` with no decision-row value
        resolves through the referenced proposal; empty values
        (``is_value_empty``) are dropped; the Verified-mode ``verification`` sibling
        is stripped (annotated accept == clean edit; approve-all publishes
        clean). Shared by ``_filled_coords`` and ``_agreed_unpublished_values``.
        """
        proposal_values: dict[UUID, Any] = dict(
            (
                await self.db.execute(
                    select(
                        ExtractionProposalRecord.id,
                        ExtractionProposalRecord.proposed_value,
                    ).where(ExtractionProposalRecord.run_id == run_id)
                )
            ).all()
        )

        state_rows = (
            await self.db.execute(
                select(
                    ExtractionReviewerState.instance_id,
                    ExtractionReviewerState.field_id,
                    ExtractionReviewerDecision.decision,
                    ExtractionReviewerDecision.value,
                    ExtractionReviewerDecision.proposal_record_id,
                )
                .join(
                    ExtractionReviewerDecision,
                    and_(
                        ExtractionReviewerDecision.run_id == ExtractionReviewerState.run_id,
                        ExtractionReviewerDecision.id
                        == ExtractionReviewerState.current_decision_id,
                    ),
                )
                .where(ExtractionReviewerState.run_id == run_id)
            )
        ).all()

        resolved_values: list[tuple[UUID, UUID, Any]] = []
        for instance_id, field_id, decision, value, proposal_record_id in state_rows:
            proposed = proposal_values.get(proposal_record_id) if proposal_record_id else None
            resolved = resolve_reviewer_value(decision, value, proposed)
            if resolved is not None:
                resolved_values.append((instance_id, field_id, resolved))
        return resolved_values

    async def reopen_to_extract(
        self,
        *,
        run_id: UUID,
        user_id: UUID,  # noqa: ARG002 — parity with sibling transitions; endpoint owns the audit log
    ) -> tuple[ExtractionRun, int, int]:
        """Return a CONSENSUS run to EXTRACT, discarding consensus work.

        The arbitrator-only escape hatch for "opened consensus too early". Hard-deletes
        the run's ``ExtractionConsensusDecision`` + ``ExtractionPublishedState`` rows so
        the slate is clean on BOTH sides: the frontend derives "resolved" from consensus
        decisions, and the backend approve-all / finalize gates key off published states.
        Consensus-attached evidence cascades (FK ``ON DELETE CASCADE``, migration 0044);
        reviewer decisions/states/proposals and ``reviewers_ready`` are preserved. The
        discard is deliberate and confirmed in the UI — see ADR-0017.

        Sets ``stage`` directly (NOT via ``advance_stage``, and ``consensus -> extract``
        is deliberately absent from ``_ALLOWED_TRANSITIONS``) so the forward-only
        transition map and the reviewer-gated ``/advance`` endpoint cannot reach the
        backward move. Kind-neutral: quality-assessment runs park in consensus exactly
        like extraction since ADR-0018, and without this exit a QA run that entered
        consensus with nothing decided could neither finalize nor go back. ``user_id``
        is captured for the endpoint's audit log. Returns
        ``(run, discarded_consensus, discarded_published)``.
        """
        run = await load_run_for_update(self.db, run_id)
        if run is None:
            raise ValueError(RUN_NOT_FOUND_MESSAGE)
        if run.stage != ExtractionRunStage.CONSENSUS.value:
            raise InvalidStageTransitionError(moved_on_message(run.stage))
        # ConsensusDecision first: its evidence cascades (FK ON DELETE CASCADE, 0044).
        # rowcount gives the discarded counts with no extra SELECT; the shared
        # FOR UPDATE lock makes them exact.
        consensus_res = await self.db.execute(
            delete(ExtractionConsensusDecision).where(ExtractionConsensusDecision.run_id == run_id)
        )
        published_res = await self.db.execute(
            delete(ExtractionPublishedState).where(ExtractionPublishedState.run_id == run_id)
        )
        discarded_consensus = consensus_res.rowcount or 0
        discarded_published = published_res.rowcount or 0
        run.stage = ExtractionRunStage.EXTRACT.value  # status untouched (mirrors advance_stage)
        await self.db.flush()
        await self.db.refresh(run)
        return run, discarded_consensus, discarded_published

    async def reopen_run(
        self,
        *,
        run_id: UUID,
        user_id: UUID,
    ) -> tuple[ExtractionRun, bool]:
        """Create a new Run derived from a finalized one, pre-populated with
        the previous published values as ``source='system'`` proposals.

        Returns ``(run, created)``: ``created`` is False when an existing live
        child is resumed idempotently (the endpoint maps that to HTTP 200) and
        True when a fresh revision is forked (HTTP 201).

        Implements the "Option C" reopen UX: each revision is its own
        immutable Run, linked to the parent via
        ``parameters.parent_run_id``. The previous PublishedState rows
        are not mutated; the new Run will publish its own (with version+1
        per coordinate via the normal consensus flow).

        The new Run lands in stage=EXTRACT so the form can immediately
        record decisions.
        """
        # Lock the parent run for the duration of the transaction so two
        # concurrent reopen requests serialise. Inside the locked section
        # we additionally check whether a child run already exists for this
        # parent: if so, the previous caller already executed the reopen
        # and we return its child idempotently instead of forking a second
        # one. Without this guard, the FOR UPDATE only delays the second
        # caller — once it wakes up, ``old_run.stage`` is still FINALIZED
        # (the reopen does not mutate the parent), so it would happily
        # create another child run.
        old_run = await load_run_for_update(self.db, run_id)
        if old_run is None:
            raise ValueError(RUN_NOT_FOUND_MESSAGE)
        if old_run.stage != ExtractionRunStage.FINALIZED.value:
            raise CannotReopenRunError(moved_on_message(old_run.stage))

        # Idempotency: if a live (non-cancelled, non-finalized) child already
        # exists for this parent, return it instead of forking a second
        # revision. Two stages do NOT count as a blocking live child:
        #   - cancelled: the user abandoned that attempt and must be able to
        #     start a fresh revision from the original parent.
        #   - finalized: the previous reopen was completed and re-finalized, so
        #     the caller is asking for a NEW editable revision. Returning the
        #     finalized child here would hand back a read-only run (the reopen
        #     button would appear to do nothing).
        existing_child = (
            await self.db.execute(
                select(ExtractionRun)
                .where(
                    ExtractionRun.template_id == old_run.template_id,
                    ExtractionRun.article_id == old_run.article_id,
                    ExtractionRun.parameters["parent_run_id"].astext == str(old_run.id),
                    ExtractionRun.stage.not_in(
                        [
                            ExtractionRunStage.CANCELLED.value,
                            ExtractionRunStage.FINALIZED.value,
                        ]
                    ),
                )
                .order_by(ExtractionRun.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if existing_child is not None:
            return existing_child, False

        # 1. FOR SHARE on the template row first, so the active-version
        #    resolution serializes with TemplateVersionService.republish
        #    — same rationale as create_run.
        await self.db.execute(
            select(ProjectExtractionTemplate.id)
            .where(ProjectExtractionTemplate.id == old_run.template_id)
            .with_for_update(read=True)
        )
        version = await self._active_version(old_run.template_id)

        snapshot = await self._hitl.resolve_snapshot(old_run.project_id, old_run.template_id)

        # 2. Create the new Run carrying the parent reference + a copy of
        #    the original `parameters` so the lineage stays intact.
        carry_over_params = dict(old_run.parameters or {})
        carry_over_params["parent_run_id"] = str(old_run.id)
        carry_over_params["reopened_at"] = datetime.now(UTC).isoformat()
        carry_over_params["reopened_by"] = str(user_id)

        new_run = ExtractionRun(
            project_id=old_run.project_id,
            article_id=old_run.article_id,
            template_id=old_run.template_id,
            kind=old_run.kind,
            version_id=version.id,
            hitl_config_snapshot=snapshot,
            stage=ExtractionRunStage.PENDING.value,
            status=ExtractionRunStatus.PENDING.value,
            parameters=carry_over_params,
            results={},
            created_by=user_id,
        )
        self.db.add(new_run)
        await self.db.flush()
        await self.db.refresh(new_run)

        # 3. Seed: each PublishedState in the old run becomes a system
        #    ProposalRecord in the new run: nobody's answer yet. The form
        #    shows it as "Published before" and a reviewer keeps it as their
        #    own decision (``ExtractionReviewService.keep_published``).
        old_published = (
            (
                await self.db.execute(
                    select(ExtractionPublishedState).where(
                        ExtractionPublishedState.run_id == old_run.id
                    )
                )
            )
            .scalars()
            .all()
        )
        for pub in old_published:
            self.db.add(
                ExtractionProposalRecord(
                    run_id=new_run.id,
                    instance_id=pub.instance_id,
                    field_id=pub.field_id,
                    source=ExtractionProposalSource.SYSTEM.value,
                    # Stale-data heal: a verdict never outlives its run.
                    proposed_value=strip_verification(pub.value),
                    rationale=(f"Carried over from previous published version (run {old_run.id})."),
                )
            )
        await self.db.flush()

        # 4. Land the child run in EXTRACT so the form can immediately record decisions.
        new_run.stage = ExtractionRunStage.EXTRACT.value
        await self.db.flush()
        await self.db.refresh(new_run)
        return new_run, True

    async def _active_version(self, project_template_id: UUID) -> ExtractionTemplateVersion:
        """The template's active version. Guaranteed to exist, hence ``scalar_one``.

        Migration 0004 heals stranded templates and THEN installs a
        DEFERRED constraint trigger on both tables, so "no active version"
        is unrepresentable in committed data. This used to lazily publish
        a v=1 snapshot instead — which built that snapshot from LIVE rows
        and so published a pending config draft under the run creator's
        identity, on a path any reviewer reaches by opening a run. Nothing
        reachable was lost by deleting it: the caller holds the template
        row FOR SHARE, so a concurrent republish cannot swap the row out
        between this read and the run INSERT that pins it.
        """
        return (
            await self.db.execute(
                select(ExtractionTemplateVersion).where(
                    ExtractionTemplateVersion.project_template_id == project_template_id,
                    ExtractionTemplateVersion.is_active.is_(True),
                )
            )
        ).scalar_one()
