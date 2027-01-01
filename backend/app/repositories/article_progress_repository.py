"""Set-based reads behind the article progress read (spec R8-R12); no statement binds a Python id list. list_run_states
reads the resolved run's stage and the CALLER's own ready mark; a colleague's mark is never selected. list_caller_values
is ONE statement: current-decision states (LEFT JOIN accepted proposal) UNION ALL human proposals; instances filter project+template.
For kind="extraction" both branches join one resolved_runs CTE (R10), so the run choice is made once per request."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import String, and_, cast, func, literal_column, null, select, union_all
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.extraction import ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionReviewerDecision,
    ExtractionReviewerReady,
    ExtractionReviewerState,
)
from app.repositories.current_run_repository import resolved_run_ids
from app.schemas.article_progress import ArticleProgressKind


@dataclass(frozen=True)
class ProgressInstanceRow:
    id: UUID
    article_id: UUID
    entity_type_id: UUID


@dataclass(frozen=True)
class RunStateRow:
    run_id: UUID
    article_id: UUID
    stage: str
    finished_by_caller: bool


@dataclass(frozen=True)
class CallerValueRow:
    source: Literal["state", "proposal"]
    instance_id: UUID
    field_id: UUID
    decision: str | None
    value: Any
    proposed_value: Any
    created_at: datetime
    id: UUID


class ArticleProgressRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def list_instances(
        self, *, project_id: UUID, template_id: UUID
    ) -> list[ProgressInstanceRow]:
        inst = ExtractionInstance
        stmt = (
            select(inst.id, inst.article_id, inst.entity_type_id)
            .where(inst.project_id == project_id, inst.template_id == template_id)
            .where(inst.article_id.is_not(None))
            .order_by(inst.article_id, inst.id)
        )
        return [ProgressInstanceRow(*row) for row in (await self.db.execute(stmt)).all()]

    async def list_run_states(
        self, *, project_id: UUID, template_id: UUID, user_id: UUID
    ) -> list[RunStateRow]:
        """The stage of each article's resolved run, and whether the caller marked it ready."""
        run, ready = ExtractionRun, ExtractionReviewerReady
        resolved = resolved_run_ids(project_id=project_id, template_id=template_id)
        stmt = (
            select(run.id, run.article_id, run.stage, func.coalesce(ready.is_ready, False))
            .join(resolved, resolved.c.run_id == run.id)
            .outerjoin(ready, and_(ready.run_id == run.id, ready.reviewer_id == user_id))
            .order_by(run.article_id)
        )
        return [RunStateRow(*row) for row in (await self.db.execute(stmt)).all()]

    async def list_caller_values(
        self, *, project_id: UUID, template_id: UUID, user_id: UUID, kind: ArticleProgressKind
    ) -> list[CallerValueRow]:
        inst, state, dec, prop = (
            ExtractionInstance,
            ExtractionReviewerState,
            ExtractionReviewerDecision,
            ExtractionProposalRecord,
        )
        accepted = aliased(ExtractionProposalRecord)
        states = (
            select(
                literal_column("'state'", String).label("source"),
                state.instance_id,
                state.field_id,
                cast(dec.decision, String).label("decision"),
                dec.value.label("value"),
                accepted.proposed_value.label("proposed_value"),
                dec.created_at,
                dec.id,
            )
            .select_from(state)
            .join(dec, and_(dec.id == state.current_decision_id, dec.run_id == state.run_id))
            .outerjoin(accepted, accepted.id == dec.proposal_record_id)
            .join(inst, inst.id == state.instance_id)
            .where(inst.project_id == project_id, inst.template_id == template_id)
            .where(state.reviewer_id == user_id)
        )
        proposals = (
            select(
                literal_column("'proposal'", String).label("source"),
                prop.instance_id,
                prop.field_id,
                cast(null(), String).label("decision"),
                prop.proposed_value.label("value"),
                cast(null(), JSONB).label("proposed_value"),
                prop.created_at,
                prop.id,
            )
            .select_from(prop)
            .join(inst, inst.id == prop.instance_id)
            .where(inst.project_id == project_id, inst.template_id == template_id)
            .where(prop.source == "human", prop.source_user_id == user_id)
        )
        if (
            kind == "extraction"
        ):  # R10: ONE resolved-run choice both branches share, so one snapshot; QA is not run-scoped (R11)
            runs = resolved_run_ids(project_id=project_id, template_id=template_id)
            states = states.join(runs, runs.c.run_id == state.run_id)
            proposals = proposals.join(runs, runs.c.run_id == prop.run_id)
        values = union_all(states, proposals).subquery("caller_values")
        stmt = select(values).order_by(
            values.c.created_at.desc(), values.c.id.desc()
        )  # proposals newest first
        return [CallerValueRow(*row) for row in (await self.db.execute(stmt)).all()]
