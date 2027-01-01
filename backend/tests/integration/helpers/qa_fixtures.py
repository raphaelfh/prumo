"""Shared QA fixture: a two-domain quality-assessment template driven to FINALIZED."""

from __future__ import annotations

import json
from dataclasses import dataclass
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import (
    ExtractionCardinality,
    ExtractionEntityType,
    ExtractionField,
    ExtractionFieldType,
    ExtractionRun,
    ExtractionRunStage,
    TemplateKind,
)
from app.models.extraction_workflow import (
    ExtractionConsensusMode,
    ExtractionReviewerDecisionType,
)
from app.services.extraction_consensus_service import ExtractionConsensusService
from app.services.extraction_review_service import ExtractionReviewService
from app.services.hitl_session_service import HITLSessionService
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.template_versioning import (
    TemplateVersionService,
)
from tests.integration.conftest import SEED
from tests.integration.test_run_lifecycle_service import _insert_legacy_human_proposal

# Seeded global PROBAST quality-assessment template — the project QA
# template points at it via ``global_template_id`` so the fixture mirrors
# a real installed checklist rather than a dangling QA template.
GLOBAL_PROBAST_ID = UUID("00b00000-0000-0000-0000-000000000001")

# Two appraisal domains, each with one risk-label SELECT verdict field.
RISK_LABELS = [
    {"value": "Low", "label": "Low"},
    {"value": "Unclear", "label": "Unclear"},
    {"value": "High", "label": "High"},
]


@dataclass(frozen=True)
class QAFixture:
    """Resolved handles for the appraisal export integration fixture."""

    project_id: UUID
    qa_template_id: UUID
    extraction_template_id: UUID
    article_ids: tuple[UUID, ...]
    user_id: UUID
    reviewer_id: UUID
    domain1_label: str
    domain2_label: str


async def seed_finalized_qa_run(
    db: AsyncSession,
    *,
    with_second_reviewer: bool = False,
    domain1_consensus: dict | None = None,
    domain2_consensus: dict | None = None,
    template_schema: dict | None = None,
    domain1_signalling: dict | None = None,
    domain2_is_overall: bool = False,
) -> QAFixture | None:
    """Build a 2-domain QA template + drive a run to FINALIZED.

    Returns ``None`` when the dev DB is not seeded so the test can skip.

    Steps (all scoped by ``project_id``):
      1. Insert a ``quality_assessment`` project template with two
         ``study_section`` domains (``cardinality='one'``), each holding
         a single risk-label SELECT verdict field.
      2. ``open_or_resume`` the QA session (materialises one instance per
         domain + a run; the lifecycle snapshots the active version).
      3. Park a human verdict proposal per domain, advance
         PROPOSAL → REVIEW → CONSENSUS, publish ``Low`` / ``High`` via
         ``manual_override``, then FINALIZED.
      4. (all-users / single-user) add a second reviewer so the
         per-reviewer Overall *rollups* diverge: r1 (primary) edits Low on
         BOTH domains -> r1 Overall Low; r2 (reviewer) edits High on both
         -> r2 Overall High. This makes the per-reviewer fan-out
         discriminating (the rollups carry different labels, not just the
         domain-1 inputs).
    """
    if (
        await db.execute(
            text("SELECT 1 FROM public.profiles WHERE id = :id"),
            {"id": str(SEED.primary_profile)},
        )
    ).scalar() is None:
        return None

    project_id = SEED.primary_project
    article_id = SEED.primary_article
    profile_id = SEED.primary_profile
    reviewer_id = SEED.reviewer_profile
    extraction_template_id = SEED.primary_template

    # --- 1. QA project template: two domains, one verdict field each. ---
    qa_template_id = uuid4()
    domain1_et = uuid4()
    domain2_et = uuid4()
    domain1_verdict = uuid4()
    domain2_verdict = uuid4()
    domain1_label = "Participants"
    domain2_label = "Analysis"

    await db.execute(
        text(
            """
            INSERT INTO public.project_extraction_templates
                (id, project_id, global_template_id, name, description,
                 framework, version, kind, schema, is_active, created_by)
            VALUES
                (:id, :pid, :gid, :name, :desc, 'CUSTOM', '1.0.0',
                 :kind, CAST(:schema AS jsonb), false, :uid)
            """
        ),
        {
            "id": str(qa_template_id),
            "pid": str(project_id),
            "gid": str(GLOBAL_PROBAST_ID),
            "name": "Appraisal export QA fixture",
            "desc": "Two-domain risk-of-bias template for the §7 export test.",
            "kind": TemplateKind.QUALITY_ASSESSMENT.value,
            "uid": str(profile_id),
            "schema": json.dumps(template_schema or {}),
        },
    )

    for et_id, label, sort in (
        (domain1_et, domain1_label, 0),
        (domain2_et, domain2_label, 1),
    ):
        db.add(
            entity_type(
                et_id=et_id,
                template_id=qa_template_id,
                label=label,
                sort_order=sort,
            )
        )
    await db.flush()

    signalling_by_domain: dict[UUID, UUID] = {}
    for verdict_id, et_id in (
        (domain1_verdict, domain1_et),
        (domain2_verdict, domain2_et),
    ):
        # Field 0: a SELECT-typed signalling question (NON risk-label set)
        # that precedes the judgment in sort_order — proves verdict
        # selection keys on the risk-label allowed_values, not position.
        signalling_by_domain[et_id] = uuid4()
        db.add(
            ExtractionField(
                id=signalling_by_domain[et_id],
                entity_type_id=et_id,
                name="signalling",
                label="Signalling question",
                field_type=ExtractionFieldType.SELECT.value,
                allowed_values=[
                    {"value": "Y", "label": "Y"},
                    {"value": "PY", "label": "PY"},
                    {"value": "N", "label": "N"},
                ],
                sort_order=0,
            )
        )
        # Field 1: the risk-label SELECT verdict — the appraisal field.
        is_overall = domain2_is_overall and et_id == domain2_et
        db.add(
            ExtractionField(
                id=verdict_id,
                entity_type_id=et_id,
                name="overall_risk_of_bias" if is_overall else "risk_of_bias",
                label="Overall risk of bias" if is_overall else "Risk of bias",
                field_type=ExtractionFieldType.SELECT.value,
                allowed_values=RISK_LABELS,
                sort_order=1,
            )
        )
    await db.flush()

    # Publish v1 the way production does. This fixture used to skip it and
    # lean on run creation to mint a version lazily; that publisher was
    # unreachable in committed data (migration 0004's DEFERRED trigger makes
    # a template with no active version uncommittable) and has been deleted,
    # so the fixture now builds a state that could actually exist.
    await TemplateVersionService(db).republish(
        project_id=project_id,
        project_template_id=qa_template_id,
        user_id=profile_id,
    )

    # Fresh run owns the FINALIZED state for the QA template (scoped by the
    # QA template id; the surrounding suite never touches it). The closing
    # rollback undoes everything.
    await db.execute(
        text(
            "DELETE FROM public.extraction_runs WHERE project_id = :pid "
            "AND article_id = :aid AND template_id = :tid"
        ),
        {"pid": str(project_id), "aid": str(article_id), "tid": str(qa_template_id)},
    )

    # --- 2. Open the QA session: instances + run, pinned to v1 above. ---
    session = await HITLSessionService(db).open_or_resume(
        kind=TemplateKind.QUALITY_ASSESSMENT,
        project_id=project_id,
        article_id=article_id,
        user_id=profile_id,
        project_template_id=qa_template_id,
    )
    run_id = session.run_id

    instance_by_et = await instances_by_entity_type(db, qa_template_id, article_id)
    domain1_instance = instance_by_et[domain1_et]
    domain2_instance = instance_by_et[domain2_et]

    # --- 3. Park human verdict proposals, advance, publish, finalize. ---
    # Pre-D8 QA shape: parked human proposals that accept_proposal decisions
    # link to. The write path rejects human proposals now, so seed them the
    # way legacy rows actually exist — directly in the table.
    p1_id = await _insert_legacy_human_proposal(
        db,
        run_id=run_id,
        instance_id=domain1_instance,
        field_id=domain1_verdict,
        profile_id=profile_id,
        value="Low",
    )
    p2_id = await _insert_legacy_human_proposal(
        db,
        run_id=run_id,
        instance_id=domain2_instance,
        field_id=domain2_verdict,
        profile_id=profile_id,
        value="High",
    )

    lifecycle = RunLifecycleService(db)

    review_service = ExtractionReviewService(db)
    # Primary reviewer accepts both verdicts. The run stays in EXTRACT where
    # these per-reviewer decisions are recorded directly (no boundary
    # materialization — it was removed with the proposal/review collapse).
    await review_service.record_decision(
        run_id=run_id,
        instance_id=domain1_instance,
        field_id=domain1_verdict,
        reviewer_id=profile_id,
        decision=ExtractionReviewerDecisionType.ACCEPT_PROPOSAL,
        proposal_record_id=p1_id,
    )
    await review_service.record_decision(
        run_id=run_id,
        instance_id=domain2_instance,
        field_id=domain2_verdict,
        reviewer_id=profile_id,
        decision=ExtractionReviewerDecisionType.ACCEPT_PROPOSAL,
        proposal_record_id=p2_id,
    )

    if with_second_reviewer:
        # Per-reviewer verdicts that roll up to *different* Overall labels,
        # so the per-reviewer fan-out is discriminating end-to-end: r1
        # (primary) edits Low on BOTH domains -> r1 Overall Low; r2
        # (reviewer) edits High on both -> r2 Overall High. (The earlier
        # accept_proposal on domain 2 published High; the later edit
        # re-points r1's ReviewerState to Low.) ``edit`` decisions carry the
        # value directly into the all-users value map. Consensus stays High
        # (published Low/High) regardless of these reviewer-axis values.
        await review_service.record_decision(
            run_id=run_id,
            instance_id=domain1_instance,
            field_id=domain1_verdict,
            reviewer_id=profile_id,
            decision=ExtractionReviewerDecisionType.EDIT,
            value={"value": "Low"},
        )
        await review_service.record_decision(
            run_id=run_id,
            instance_id=domain2_instance,
            field_id=domain2_verdict,
            reviewer_id=profile_id,
            decision=ExtractionReviewerDecisionType.EDIT,
            value={"value": "Low"},
        )
        await review_service.record_decision(
            run_id=run_id,
            instance_id=domain1_instance,
            field_id=domain1_verdict,
            reviewer_id=reviewer_id,
            decision=ExtractionReviewerDecisionType.EDIT,
            value={"value": "High"},
        )
        await review_service.record_decision(
            run_id=run_id,
            instance_id=domain2_instance,
            field_id=domain2_verdict,
            reviewer_id=reviewer_id,
            decision=ExtractionReviewerDecisionType.EDIT,
            value={"value": "High"},
        )

    await lifecycle.advance_stage(
        run_id=run_id,
        target_stage=ExtractionRunStage.CONSENSUS,
        user_id=profile_id,
    )

    consensus_service = ExtractionConsensusService(db)
    # Published consensus value per domain. Defaults to Low/High; a caller may
    # override with a coded-disposition marker envelope to exercise the ADR-0016
    # appraisal exclusion end-to-end (published-state → to_export_value → sheet).
    d1_consensus = domain1_consensus if domain1_consensus is not None else {"value": "Low"}
    d2_consensus = domain2_consensus if domain2_consensus is not None else {"value": "High"}
    published_values = [
        (domain1_instance, domain1_verdict, d1_consensus),
        (domain2_instance, domain2_verdict, d2_consensus),
    ]
    if domain1_signalling is not None:
        # The scope classifier for the §5 fidelity test: domain 1's signalling
        # answer is what decides whether domain 2 is in play at all.
        published_values.append(
            (domain1_instance, signalling_by_domain[domain1_et], domain1_signalling)
        )
    for instance_id, field_id, cvalue in published_values:
        _record, published = await consensus_service.record_consensus(
            run_id=run_id,
            instance_id=instance_id,
            field_id=field_id,
            consensus_user_id=profile_id,
            mode=ExtractionConsensusMode.MANUAL_OVERRIDE,
            value=cvalue,
            rationale="appraisal export fixture",
        )
        assert published.run_id == run_id

    await lifecycle.advance_stage(
        run_id=run_id,
        target_stage=ExtractionRunStage.FINALIZED,
        user_id=profile_id,
    )
    run = await db.get(ExtractionRun, run_id)
    assert run is not None
    assert run.stage == ExtractionRunStage.FINALIZED.value

    return QAFixture(
        project_id=project_id,
        qa_template_id=qa_template_id,
        extraction_template_id=extraction_template_id,
        article_ids=(article_id,),
        user_id=profile_id,
        reviewer_id=reviewer_id,
        domain1_label=domain1_label,
        domain2_label=domain2_label,
    )


def entity_type(
    *,
    et_id: UUID,
    template_id: UUID,
    label: str,
    sort_order: int,
) -> ExtractionEntityType:
    return ExtractionEntityType(
        id=et_id,
        project_template_id=template_id,
        name=label.lower(),
        label=label,
        cardinality=ExtractionCardinality.ONE.value,
        parent_entity_type_id=None,
        sort_order=sort_order,
        is_required=False,
    )


async def instances_by_entity_type(
    db: AsyncSession,
    template_id: UUID,
    article_id: UUID,
) -> dict[UUID, UUID]:
    """Map ``entity_type_id -> instance_id`` for the QA run's instances.

    Scoped by ``(template_id, article_id)`` per the fixture-scoping rule.
    """
    rows = (
        await db.execute(
            text(
                "SELECT entity_type_id, id FROM public.extraction_instances "
                "WHERE template_id = :tid AND article_id = :aid"
            ),
            {"tid": str(template_id), "aid": str(article_id)},
        )
    ).all()
    return {UUID(str(et)): UUID(str(iid)) for et, iid in rows}
