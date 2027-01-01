"""Service: validate reviewer decisions, write append-only, upsert ReviewerState."""

from collections.abc import Collection
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionReviewerDecision,
    ExtractionReviewerDecisionType,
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
from app.schemas.extraction_run import RunViewField
from app.services.article_read_service import hold_run_for_work
from app.services.extraction_run_write import assert_on_coordinates, open_run_for_write
from app.services.extraction_snapshot import entity_types_for_version, pinned_field
from app.services.value_contract import canonicalize_value
from app.services.value_semantics import disposition_to_marker, resolve_reviewer_value

# The start of a stored rationale, followed by the proposal's id: the value a person
# saved and never decided on, carried over when the comparison starts.
CARRIED_OVER_RATIONALE: Final[str] = "Materialized from human proposal"


class InvalidDecisionError(Exception):
    """Raised when a reviewer decision violates business rules."""


class DecisionConflictError(AppError):
    """The reviewer coordinate changed since the conditional write was prepared."""

    def __init__(self) -> None:
        super().__init__(
            code="DECISION_CONFLICT",
            message="The current reviewer decision changed. Refresh before trying again.",
            status_code=409,
        )


def _is_answer(head: ExtractionReviewerDecision | None) -> bool:
    """An accepted proposal stores no value of its own; it is an answer."""
    return head is not None and (
        head.decision == ExtractionReviewerDecisionType.ACCEPT_PROPOSAL.value
        or resolve_reviewer_value(head.decision, head.value, None) is not None
    )


def _carried_over(value: Any, field: RunViewField | None) -> Any:
    """A system carry-over keeps the stored value (even for a field the pinned
    tree lacks); only the retired in-band disposition string is translated (ADR-0016)."""
    if field is None:
        return value
    return disposition_to_marker(
        value,
        field.allowed_values,
        allows_no_information=field.allows_no_information,
        allows_not_applicable=field.allows_not_applicable,
        allows_not_evaluated=field.allows_not_evaluated,
    )


class ExtractionReviewService:
    """Append-only reviewer decisions + materialized ReviewerState upsert."""

    def __init__(self, db: AsyncSession):
        self.db = db
        self._decisions = ExtractionReviewerDecisionRepository(db)
        self._states = ExtractionReviewerStateRepository(db)

    async def record_decision(
        self,
        *,
        run_id: UUID,
        instance_id: UUID,
        field_id: UUID,
        reviewer_id: UUID,
        decision: ExtractionReviewerDecisionType | str,
        proposal_record_id: UUID | None = None,
        value: dict[str, Any] | None = None,
        rationale: str | None = None,
        enforce_contract: bool = True,
        guarded: bool = False,
        expected_current_decision_id: UUID | None = None,
    ) -> ExtractionReviewerDecision:
        """Append one reviewer decision (and re-point the ReviewerState).

        ``enforce_contract`` canonicalizes *value* against the field as the
        run's template version pins it and refuses an off-contract one
        (``ValueContractError``, 422). Only a system carry-over of an
        ALREADY-STORED value turns it off, so a template that changed after
        the fact cannot strand its own history.

        ``guarded`` refuses to replace an answer its writer has not seen: the
        reviewer's latest decision must be ``expected_current_decision_id``, and
        None says that there is none yet. An answer that is stored already is
        returned whatever was expected, so a retry whose reply got lost is none
        the wiser.
        """
        if enforce_contract:
            # A carry-over copies a stored value, so the article has work already.
            await hold_run_for_work(self.db, run_id)
        run = await open_run_for_write(
            self.db,
            run_id,
            expect=ExtractionRunStage.EXTRACT.only(),
            instance_id=instance_id,
            field_id=field_id,
        )

        decision_value = (
            decision.value if isinstance(decision, ExtractionReviewerDecisionType) else decision
        )
        if decision_value == "accept_proposal":
            if proposal_record_id is None:
                raise InvalidDecisionError("decision='accept_proposal' requires proposal_record_id")
            # The referenced proposal must target the same (run, instance, field)
            # coordinate; otherwise consensus would publish a foreign field's value.
            proposal = await ExtractionProposalRepository(self.db).get(proposal_record_id)
            if (
                proposal is None
                or proposal.run_id != run_id
                or proposal.instance_id != instance_id
                or proposal.field_id != field_id
            ):
                raise InvalidDecisionError(
                    "This suggestion does not belong to this question. Reload the page."
                )
        elif proposal_record_id is not None:
            # D0 (consensus AI trace): any other decision kind may carry the AI
            # proposal its value originated from. The link lands in the
            # append-only audit trail the consensus trace renders, so it must
            # reference an AI proposal on the same (instance, field). Run
            # equality is intentionally NOT required — select-version pins
            # proposals from older runs of the same article, and instance/field
            # equality transitively pins the article.
            proposal = await ExtractionProposalRepository(self.db).get(proposal_record_id)
            if (
                proposal is None
                or proposal.instance_id != instance_id
                or proposal.field_id != field_id
                or proposal.source == "human"
            ):
                raise InvalidDecisionError(
                    "This AI suggestion does not belong to this question. Reload the page."
                )
        if decision_value == "edit" and value is None:
            raise InvalidDecisionError("decision='edit' requires value")

        if value is not None:
            # The field as the run's template version pins it: a value is held
            # to the contract the reviewer's form was rendered from, never to a
            # live draft.
            field = await pinned_field(
                self.db, version_id=run.version_id, template_id=run.template_id, field_id=field_id
            )
            if enforce_contract:
                if field is None:
                    raise InvalidDecisionError("field is not part of this run's template version")
                value = canonicalize_value(value, field)
            else:
                value = _carried_over(value, field)

        # Idempotent re-record: an unchanged decision replay (form remount,
        # retry) must not append a duplicate row. Compare the decision kind,
        # its value, and the referenced proposal (which carries the meaning
        # for ``accept_proposal``, whose ``value`` is null). A changed
        # decision still appends and re-points the ReviewerState.
        latest = await self._decisions.get_latest_for_coord(
            run_id, reviewer_id, instance_id, field_id
        )
        same_answer = (
            latest is not None and latest.decision == decision_value and latest.value == value
        )
        if latest is not None and same_answer and latest.proposal_record_id == proposal_record_id:
            return latest
        # The run lock keeps this check and the append in one atomic transaction.
        if guarded and (latest.id if latest else None) != expected_current_decision_id:
            if latest is not None and same_answer and value is not None:
                return latest
            raise DecisionConflictError()

        record = ExtractionReviewerDecision(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            reviewer_id=reviewer_id,
            decision=decision_value,
            proposal_record_id=proposal_record_id,
            value=value,
            rationale=rationale,
        )
        await self._decisions.add(record)
        await self._states.point_at([record])
        return record

    async def keep_published(
        self, *, run_id: UUID, reviewer_id: UUID, coordinates: Collection[tuple[UUID, UUID]]
    ) -> list[ExtractionReviewerDecision]:
        """Record, as the caller's own ``edit`` decisions, what a reopened run
        published before at ``coordinates``.

        ``RunLifecycleService.reopen_run`` carries the published values over as
        ``source='system'`` proposals, which are nobody's answer: consensus and
        publishing read decisions only. Keeping one COPIES its value, as
        ``materialize_qa_decisions`` does and for the same reasons, and the
        rationale names the version it came from. A coordinate the caller has
        answered in the meantime is left as it is and not returned; one that was
        not published refuses the whole request.

        One read or write per step however many questions: the run stays locked
        for the whole request, and a form holds hundreds.
        """
        run = await open_run_for_write(self.db, run_id, expect=ExtractionRunStage.EXTRACT.only())
        seeds = {
            (seed.instance_id, seed.field_id): seed
            for seed in await self.db.scalars(
                select(ExtractionProposalRecord).where(
                    ExtractionProposalRecord.run_id == run_id,
                    ExtractionProposalRecord.source == ExtractionProposalSource.SYSTEM.value,
                )
            )
        }
        wanted = list(dict.fromkeys(coordinates))
        if unpublished := [coord for coord in wanted if coord not in seeds]:
            raise InvalidDecisionError(
                f"{len(unpublished)} of the questions had no published value in this revision"
            )
        heads = {
            (decision.instance_id, decision.field_id): decision
            for decision in await self._states.current_decisions(run_id, reviewer_id)
        }
        open_coords = [coord for coord in wanted if not _is_answer(heads.get(coord))]
        await assert_on_coordinates(self.db, run_id=run_id, coordinates=open_coords)
        pinned = {
            field.id: field
            for section in await entity_types_for_version(
                self.db, version_id=run.version_id, template_id=run.template_id
            )
            for field in section.fields
        }
        edit = ExtractionReviewerDecisionType.EDIT.value
        rationale = (
            f"Kept from the previous published version (run {run.parameters.get('parent_run_id')})."
        )
        kept: list[ExtractionReviewerDecision] = []
        new: list[ExtractionReviewerDecision] = []
        for coord in open_coords:
            value = _carried_over(seeds[coord].proposed_value, pinned.get(coord[1]))
            head = heads.get(coord)
            # A replay records nothing twice: see ``record_decision``.
            if head and (head.decision, head.value, head.proposal_record_id) == (edit, value, None):
                kept.append(head)
                continue
            new.append(
                ExtractionReviewerDecision(
                    run_id=run_id,
                    instance_id=coord[0],
                    field_id=coord[1],
                    reviewer_id=reviewer_id,
                    decision=edit,
                    value=value,
                    rationale=rationale,
                )
            )
            kept.append(new[-1])
        await self._decisions.add_many(new)
        await self._states.point_at(new)
        return kept

    async def materialize_qa_decisions(self, run: ExtractionRun) -> int:
        """One-shot QA parity (D8-c), called by ``advance_stage`` inside the
        run's FOR UPDATE transaction before the extract->consensus flip: each
        (reviewer, coord) whose newest human proposal has no decision gets an
        ``edit`` decision with the proposal's value COPIED — not
        ``accept_proposal``, whose value=None contract would collapse two
        different adoptions into "agreed" in the compare table's agreement
        math. ``proposal_record_id`` stays None (a human proposal is not an
        AI basis; pinning it into the AI-history popover would mis-trace);
        the provenance lives in the rationale.

        Idempotent twice over: coords with ANY existing decision are skipped
        (a real decision — even a differing one — is never overwritten), and
        ``record_decision``'s replay dedup absorbs identical re-runs.
        """
        # Newest human proposal per (reviewer, coord) via DISTINCT ON — a
        # long-lived pre-D8 run carries one proposal version per autosave
        # tick, so fetching only the winners matters here. Human proposals
        # carry a non-null source_user_id via the human_has_user CHECK.
        winners = (
            (
                await self.db.execute(
                    select(ExtractionProposalRecord)
                    .where(
                        ExtractionProposalRecord.run_id == run.id,
                        ExtractionProposalRecord.source == ExtractionProposalSource.HUMAN.value,
                    )
                    .distinct(
                        ExtractionProposalRecord.source_user_id,
                        ExtractionProposalRecord.instance_id,
                        ExtractionProposalRecord.field_id,
                    )
                    .order_by(
                        ExtractionProposalRecord.source_user_id,
                        ExtractionProposalRecord.instance_id,
                        ExtractionProposalRecord.field_id,
                        ExtractionProposalRecord.created_at.desc(),
                    )
                )
            )
            .scalars()
            .all()
        )
        if not winners:
            return 0
        decided = {
            (reviewer_id, instance_id, field_id)
            for reviewer_id, instance_id, field_id in (
                await self.db.execute(
                    select(
                        ExtractionReviewerDecision.reviewer_id,
                        ExtractionReviewerDecision.instance_id,
                        ExtractionReviewerDecision.field_id,
                    ).where(ExtractionReviewerDecision.run_id == run.id)
                )
            ).all()
        }
        inserted = 0
        for proposal in winners:
            if proposal.source_user_id is None:
                # Unreachable for source='human' (human_has_user CHECK); the
                # narrow keeps the reviewer attribution honest if it ever is.
                continue
            key = (proposal.source_user_id, proposal.instance_id, proposal.field_id)
            if key in decided:
                continue
            await self.record_decision(
                run_id=run.id,
                instance_id=proposal.instance_id,
                field_id=proposal.field_id,
                reviewer_id=proposal.source_user_id,
                decision=ExtractionReviewerDecisionType.EDIT,
                value=proposal.proposed_value,
                proposal_record_id=None,
                rationale=f"{CARRIED_OVER_RATIONALE} {proposal.id} at consensus entry",
                # A system carry-over of human proposals, not a client write:
                # the value was stored under the template as it stood then.
                # The read-only value-envelope audit covers it; a refusal here
                # would block ``advance_stage``'s whole FOR UPDATE flip.
                enforce_contract=False,
            )
            inserted += 1
        return inserted
