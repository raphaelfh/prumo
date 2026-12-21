"""A prediction-model template with analysis roles and finalized consensus values (tests only).

Built in the SEED primary project (the reviewer is a member there) through raw SQL and the
real services, inside the test's rolled-back session. The seed has one article, so the
three model entries below are three analysis units of ONE report.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionEvidence, ExtractionRunStage
from app.models.extraction_workflow import ExtractionConsensusMode, ExtractionReviewerDecisionType
from app.services.extraction_consensus_service import ExtractionConsensusService
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.template_versioning import TemplateVersionService
from tests.integration.conftest import SEED
from tests.integration.helpers.export_fixtures import make_run, record_decision
from tests.integration.helpers.template_fixtures import add_section

LONG_QUOTE = "The c-statistic of the logistic model was reported in the results. " * 8


@dataclass(frozen=True)
class PredictionFixture:
    project_id: UUID
    template_id: UUID
    article_id: UUID
    run_id: UUID
    estimate_field_id: UUID
    model_instances: tuple[UUID, ...]
    evidence_text: str


async def _field(
    db: AsyncSession,
    section_id: UUID,
    name: str,
    *,
    kind: str = "text",
    order: int = 0,
    role: str | None = None,
    measure: str | None = None,
) -> UUID:
    field_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.extraction_fields "
            "(id, entity_type_id, name, label, field_type, is_required, sort_order, allow_other, "
            " allows_not_applicable, allows_not_evaluated, analysis_role, measure) "
            "VALUES (:id, :et, :name, :name, CAST(:kind AS extraction_field_type), false, :o, "
            " false, false, false, :role, :measure)"
        ),
        {
            "id": str(field_id),
            "et": str(section_id),
            "name": name,
            "kind": kind,
            "o": order,
            "role": role,
            "measure": measure,
        },
    )
    await db.flush()
    return field_id


async def _instance(db: AsyncSession, section_id: UUID, *, order: int) -> UUID:
    instance_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.extraction_instances "
            "(id, project_id, article_id, template_id, entity_type_id, parent_instance_id, "
            " label, sort_order, created_by) "
            "VALUES (:id, :pid, :aid, :tid, :et, NULL, :label, :o, :uid)"
        ),
        {
            "id": str(instance_id),
            "pid": str(SEED.primary_project),
            "aid": str(SEED.primary_article),
            "tid": str(SEED.primary_template),
            "et": str(section_id),
            "label": f"model {order}",
            "o": order,
            "uid": str(SEED.primary_profile),
        },
    )
    await db.flush()
    return instance_id


async def _singleton(db: AsyncSession, section_id: UUID) -> UUID:
    return (
        await db.execute(
            text(
                "SELECT id FROM public.extraction_instances WHERE entity_type_id = :et "
                "AND article_id = :aid"
            ),
            {"et": str(section_id), "aid": str(SEED.primary_article)},
        )
    ).scalar_one()


async def build_prediction_fixture(
    db: AsyncSession,
    *,
    finalize: bool = True,
    mapped: bool = True,
    unmapped: frozenset[str] = frozenset(),
    timepoint_in_arms: bool = False,
    measure: str = "c-statistic",
    second_estimate: bool = False,
    timepoint_kind: str = "text",
    timepoint_value: object = "1 year",
    forest_estimate: object = 0.83,
) -> PredictionFixture:
    """``unmapped`` drops those roles (a diagnostic-style template without an interval);
    ``timepoint_in_arms`` holds the time point only on a repeating section that is not an
    ancestor of the unit, so no row can be joined to it. ``second_estimate`` adds a second
    estimate field beside lower/upper in the models section (siblings become ambiguous);
    ``timepoint_kind``/``timepoint_value`` store the time point as another field kind;
    ``forest_estimate`` is the published estimate of the second model, verbatim."""
    project_id, template_id, article_id = (
        SEED.primary_project,
        SEED.primary_template,
        SEED.primary_article,
    )

    def role(name: str) -> str | None:
        return name if mapped and name not in unmapped else None

    outcome = await add_section(db, template_id, "outcome", sort_order=10)
    models = await add_section(
        db, template_id, "models", cardinality="many", sort_order=11, entry_label="model"
    )
    f_outcome = await _field(db, outcome, "outcome_name", order=0, role=role("outcome"))
    if timepoint_in_arms:
        arms = await add_section(
            db, template_id, "arms", cardinality="many", sort_order=12, entry_label="arm"
        )
        await _field(db, arms, "arm_time", order=0, role=role("timepoint"))
        f_time = await _field(db, outcome, "time_point", order=1)
    else:
        f_time = await _field(
            db, outcome, "time_point", kind=timepoint_kind, order=1, role=role("timepoint")
        )
    f_model = await _field(db, models, "model_name", order=0, role=role("model"))
    f_cohort = await _field(db, models, "cohort", order=1, role=role("cohort"))
    f_est = await _field(
        db,
        models,
        "c_statistic",
        kind="number",
        order=2,
        role=role("estimate"),
        measure=measure if mapped else None,
    )
    f_low = await _field(db, models, "ci_low", kind="number", order=3, role=role("lower"))
    f_high = await _field(db, models, "ci_high", kind="number", order=4, role=role("upper"))
    f_est2 = (
        await _field(
            db, models, "auc", kind="number", order=5, role=role("estimate"), measure="AUC"
        )
        if second_estimate
        else None
    )
    await TemplateVersionService(db).republish(
        project_id=project_id, project_template_id=template_id, user_id=SEED.primary_profile
    )

    run = await make_run(
        db,
        project_id=project_id,
        article_id=article_id,
        template_id=template_id,
        profile_id=SEED.primary_profile,
    )
    outcome_instance = await _singleton(db, outcome)
    m1, m2, m3 = [await _instance(db, models, order=i) for i in (1, 2, 3)]

    lifecycle = RunLifecycleService(db)
    await lifecycle.advance_stage(
        run_id=run.id, target_stage=ExtractionRunStage.CONSENSUS, user_id=SEED.primary_profile
    )
    consensus = ExtractionConsensusService(db)

    async def publish(instance: UUID, field: UUID, value: object) -> None:
        await consensus.record_consensus(
            run_id=run.id,
            instance_id=instance,
            field_id=field,
            consensus_user_id=SEED.primary_profile,
            mode=ExtractionConsensusMode.MANUAL_OVERRIDE,
            value={"value": value},
        )

    await publish(outcome_instance, f_outcome, "Mortality")
    await publish(outcome_instance, f_time, timepoint_value)
    for instance, name, est, low, high in (
        (m1, "Logistic", 0.81, 0.77, 0.85),
        (m2, "Forest", forest_estimate, 0.79, None),
    ):
        await publish(instance, f_model, name)
        await publish(instance, f_cohort, "UK Biobank")
        await publish(instance, f_low, low) if low is not None else None
        await publish(instance, f_high, high) if high is not None else None
        if instance == m2:
            await publish(instance, f_est, est)
        if f_est2 is not None:
            await publish(instance, f_est2, 0.5)

    # The first model's estimate is the selected reviewer decision, with evidence on it.
    decision = await record_decision(
        db,
        run_id=run.id,
        instance_id=m1,
        field_id=f_est,
        reviewer_id=SEED.reviewer_profile,
        decision=ExtractionReviewerDecisionType.EDIT,
        value={"value": 0.81},
    )
    await consensus.record_consensus(
        run_id=run.id,
        instance_id=m1,
        field_id=f_est,
        consensus_user_id=SEED.primary_profile,
        mode=ExtractionConsensusMode.SELECT_EXISTING,
        selected_decision_id=decision.id,
    )
    db.add(
        ExtractionEvidence(
            project_id=project_id,
            article_id=article_id,
            run_id=run.id,
            reviewer_decision_id=decision.id,
            page_number=4,
            text_content=LONG_QUOTE,
            created_by=SEED.reviewer_profile,
            attribution_label="reviewer secret label",
        )
    )
    await db.flush()
    # A reviewer's unpublished value on the third model: never visible anywhere.
    await record_decision(
        db,
        run_id=run.id,
        instance_id=m3,
        field_id=f_est,
        reviewer_id=SEED.reviewer_profile,
        decision=ExtractionReviewerDecisionType.EDIT,
        value={"value": 7654.321},
    )
    if finalize:
        await lifecycle.advance_stage(
            run_id=run.id, target_stage=ExtractionRunStage.FINALIZED, user_id=SEED.primary_profile
        )
    return PredictionFixture(
        project_id=project_id,
        template_id=template_id,
        article_id=article_id,
        run_id=run.id,
        estimate_field_id=f_est,
        model_instances=(m1, m2, m3),
        evidence_text=LONG_QUOTE,
    )
