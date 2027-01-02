"""Service: consensus decisions + publish with optimistic concurrency."""

from typing import Any, Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.extraction import ExtractionRunStage
from app.models.extraction_workflow import (
    ExtractionConsensusDecision,
    ExtractionConsensusMode,
    ExtractionPublishedState,
    ExtractionReviewerDecisionType,
)
from app.repositories.extraction_consensus_decision_repository import (
    ExtractionConsensusDecisionRepository,
)
from app.repositories.extraction_proposal_repository import (
    ExtractionProposalRepository,
)
from app.repositories.extraction_published_state_repository import (
    ExtractionPublishedStateRepository,
)
from app.repositories.extraction_reviewer_decision_repository import (
    ExtractionReviewerDecisionRepository,
)
from app.schemas.common import ApiErrorCode
from app.services.article_read_service import hold_run_for_work
from app.services.extraction_run_write import open_run_for_write
from app.services.extraction_snapshot import pinned_field
from app.services.value_contract import canonicalize_value
from app.services.value_semantics import strip_verification


class InvalidConsensusError(Exception):
    """Raised when a consensus decision violates business rules."""


class SettledMeanwhileError(AppError):
    """The question stands otherwise than this person read it: their choice replaces nothing unseen."""

    def __init__(self, what: str = "Somebody settled this question meanwhile.") -> None:
        super().__init__(
            code=ApiErrorCode.CONSENSUS_SETTLED_MEANWHILE.value,
            message=f"{what} Your answer was not saved.",
            status_code=409,
        )


class ExtractionConsensusService:
    """Append-only consensus + canonical PublishedState writes."""

    def __init__(self, db: AsyncSession):
        self.db = db
        self._consensus = ExtractionConsensusDecisionRepository(db)
        self._published = ExtractionPublishedStateRepository(db)
        self._decisions = ExtractionReviewerDecisionRepository(db)

    async def record_consensus(
        self,
        *,
        run_id: UUID,
        instance_id: UUID,
        field_id: UUID,
        consensus_user_id: UUID,
        mode: ExtractionConsensusMode | str,
        selected_decision_id: UUID | None = None,
        value: dict[str, Any] | None = None,
        rationale: str | None = None,
        seen_consensus_id: UUID | Literal["unchecked"] | None = "unchecked",
        enforce_contract: bool = True,
    ) -> tuple[ExtractionConsensusDecision, ExtractionPublishedState]:
        """Append one consensus decision and publish its value.

        ``seen_consensus_id`` is the decision its author saw on the question (None: it was
        open). When another one stands the choice is refused (``SettledMeanwhileError``),
        unless it is this very choice sent twice, which stores nothing and is answered again.

        ``enforce_contract`` canonicalizes a ``manual_override`` value against
        the field as the run's template version pins it and refuses an
        off-contract one (``ValueContractError``, 422). Only a system publish
        of values already agreed turns it off.
        """
        if enforce_contract:
            # A carry-over copies a stored value, so the article has work already.
            await hold_run_for_work(self.db, run_id)
        run = await open_run_for_write(
            self.db,
            run_id,
            expect=ExtractionRunStage.CONSENSUS.only(),
            instance_id=instance_id,
            field_id=field_id,
        )

        mode_value = mode.value if isinstance(mode, ExtractionConsensusMode) else mode

        if mode_value == "select_existing" and selected_decision_id is None:
            raise InvalidConsensusError("mode='select_existing' requires selected_decision_id")
        # Rationale is optional (Phase B, decision F): only the value is required.
        # The DB CHECK ``manual_override_complete`` is relaxed in lockstep
        # (alembic 0032) so the two guards stay identical.
        if mode_value == "manual_override" and value is None:
            raise InvalidConsensusError("mode='manual_override' requires a value")

        # Resolve value to publish: from selected reviewer decision or from manual override
        if mode_value == "select_existing":
            decisions = await self._decisions.list_by_run(run_id)
            selected = next((d for d in decisions if d.id == selected_decision_id), None)
            if selected is None:
                raise InvalidConsensusError("The chosen answer is not in this article any more.")
            # Coordinate guard: selected decision must target the same (instance, field).
            if selected.instance_id != instance_id or selected.field_id != field_id:
                raise InvalidConsensusError("The chosen answer belongs to another question.")
            # Reject decisions carry no publishable value; require manual_override instead.
            if selected.decision == ExtractionReviewerDecisionType.REJECT.value:
                raise InvalidConsensusError(
                    "The chosen answer is a rejection and has no value to publish. "
                    "Write the final answer instead."
                )
            published_value = selected.value or {}
            # accept_proposal decisions don't carry a value column directly; in that
            # case we fall back to the proposal's value via the proposal_record_id.
            if not published_value and selected.proposal_record_id:
                proposal = await ExtractionProposalRepository(self.db).get(
                    selected.proposal_record_id
                )
                if proposal is None or proposal.run_id != run_id:
                    raise InvalidConsensusError(
                        "The value behind the chosen answer is not in this article. "
                        "Write the final answer instead."
                    )
                published_value = proposal.proposed_value
            # The Verified-mode ``verification`` ANNOTATION belongs to the
            # proposal row only — a PublishedState is always clean (§5), so a
            # verdict can never masquerade as part of the canonical value.
            published_value = strip_verification(published_value)
            # Final guard: never publish an empty value silently.
            if not published_value:
                raise InvalidConsensusError(
                    f"selected_decision_id {selected_decision_id} resolved to an empty "
                    "value; use mode='manual_override' to publish an explicit value."
                )
        else:  # manual_override
            if enforce_contract:
                field = await pinned_field(
                    self.db,
                    version_id=run.version_id,
                    template_id=run.template_id,
                    field_id=field_id,
                )
                if field is None:
                    raise InvalidConsensusError("field is not part of this run's template version")
                value = canonicalize_value(value, field)
            published_value = value or {}

        if seen_consensus_id != "unchecked":
            stands = await self._consensus.standing(
                run_id=run_id, instance_id=instance_id, field_id=field_id
            )
            if (stands and stands.id) != seen_consensus_id:
                if stands is None:
                    raise SettledMeanwhileError("This question was opened again meanwhile.")
                published = await self._published.get(
                    run_id=run_id, instance_id=instance_id, field_id=field_id
                )
                if published is None or (
                    stands.consensus_user_id,
                    stands.mode,
                    stands.selected_decision_id,
                    stands.value,
                    stands.rationale,
                ) != (consensus_user_id, mode_value, selected_decision_id, value, rationale):
                    raise SettledMeanwhileError
                return stands, published

        consensus_record = ExtractionConsensusDecision(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            consensus_user_id=consensus_user_id,
            mode=mode_value,
            selected_decision_id=selected_decision_id,
            value=value,
            rationale=rationale,
        )
        await self._consensus.add(consensus_record)

        published = await self._publish_internal(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            value=published_value,
            published_by=consensus_user_id,
        )
        return consensus_record, published

    async def _publish_internal(
        self,
        *,
        run_id: UUID,
        instance_id: UUID,
        field_id: UUID,
        value: dict[str, Any],
        published_by: UUID,
    ) -> ExtractionPublishedState:
        # Race-free first publish: INSERT ... ON CONFLICT DO NOTHING. If a row
        # was inserted, we're done. If a concurrent caller already inserted,
        # this returns None and we fall through to the optimistic-lock UPDATE.
        inserted = await self._published.insert_first_if_absent(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            value=value,
            published_by=published_by,
        )
        if inserted is not None:
            return inserted
        existing = await self._published.get(
            run_id=run_id, instance_id=instance_id, field_id=field_id
        )
        if existing is None:
            # Should be impossible: ON CONFLICT means a row exists.
            raise SettledMeanwhileError
        rowcount = await self._published.update_with_optimistic_lock(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            value=value,
            published_by=published_by,
            expected_version=existing.version,
        )
        if rowcount == 0:
            raise SettledMeanwhileError
        latest = await self._published.get(
            run_id=run_id, instance_id=instance_id, field_id=field_id
        )
        if latest is None:
            raise RuntimeError(
                f"PublishedState vanished after update for {run_id}/{instance_id}/{field_id}"
            )
        return latest
