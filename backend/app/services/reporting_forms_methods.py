"""What Methods says of data extraction and quality assessment, from published reports only.

A report counts once its current run is finalized: then its answers are open to every member
(``extraction_run_read_service.run_reveals_peers``), so no figure here tells what a blinded
person may not know. Whether a report is published is ``eligible_consensus``, the export's own
test, so the text and the file name the same number. A reopened report is not published until
it is published again; who answered is then read from the earlier runs as well, since a
reopened run starts from their result and holds no answers of its own.

Whether two people worked without seeing each other's answers is not recorded, so it is not here.
"""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Literal, cast
from uuid import UUID

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage, ProjectExtractionTemplate
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionPublishedState,
    ExtractionReviewerDecision,
    ExtractionReviewerState,
)
from app.schemas.reporting_methods import MethodsForm, MethodsForms
from app.services.article_scope_service import resolve_scope
from app.services.exports.extraction.eligibility import eligible_consensus
from app.services.required_answers import Question, incomplete_assessments
from app.services.value_semantics import resolve_reviewer_value


@dataclass
class _Report:
    """What one published report's runs hold, the newest run first."""

    runs: list[UUID]
    people: set[UUID] = field(default_factory=set)
    by_two: set[Question] = field(default_factory=set)
    #: The newest run in which people differed on a question, and who they were.
    differed: dict[Question, tuple[UUID, frozenset[UUID]]] = field(default_factory=dict)


async def _reports_in_review(db: AsyncSession, project_id: UUID) -> tuple[list[UUID], int]:
    """The included reports and those selected outside prumo, every one without screening; and how
    many of them only the selection brought."""
    included = await resolve_scope(db, project_id, "included")
    external = await resolve_scope(db, project_id, "external")
    ids = {*included.ids, *external.ids}
    if not ids and included.screening == "unconfigured":
        ids = set((await resolve_scope(db, project_id, "all")).ids)
    return sorted(ids), len(set(external.ids).difference(included.ids))


async def _with_earlier_runs(
    db: AsyncSession, template_id: UUID, current: Iterable[ExtractionRun]
) -> list[_Report]:
    """Each published run with the finalized runs it was reopened from."""
    rows = await db.execute(
        select(ExtractionRun.id, ExtractionRun.parameters["parent_run_id"].astext).where(
            ExtractionRun.template_id == template_id,
            ExtractionRun.stage == ExtractionRunStage.FINALIZED.value,
        )
    )
    parents: dict[UUID, str | None] = dict(rows.tuples().all())
    by_text = {str(run_id): run_id for run_id in parents}
    reports = []
    for run in current:
        chain = [run.id]
        while (parent := by_text.get(parents.get(chain[-1]) or "")) and parent not in chain:
            chain.append(parent)
        reports.append(_Report(chain))
    return reports


async def _read_answers(db: AsyncSession, reports: list[_Report]) -> None:
    """Fill in who answered what, from each person's answer that counts."""
    state, decision, proposal = (
        ExtractionReviewerState,
        ExtractionReviewerDecision,
        ExtractionProposalRecord,
    )
    rows = await db.execute(
        select(state.run_id, state.instance_id, state.field_id, state.reviewer_id)
        .add_columns(decision.decision, decision.value, proposal.proposed_value)
        .join(decision, state.current_decision_id == decision.id)
        .outerjoin(proposal, decision.proposal_record_id == proposal.id)
        .where(state.run_id.in_([run_id for report in reports for run_id in report.runs]))
    )
    answers: dict[UUID, dict[Question, dict[UUID, str]]] = defaultdict(lambda: defaultdict(dict))
    for run_id, instance_id, field_id, person, kind, value, proposed in rows.all():
        answer = resolve_reviewer_value(kind, value, proposed)
        if answer is not None:
            # As "Publish" compares them: the whole envelope, its unit included.
            answers[run_id][(instance_id, field_id)][person] = json.dumps(
                answer, sort_keys=True, default=str
            )
    for report in reports:
        for run_id in report.runs:
            for question, given in answers.get(run_id, {}).items():
                report.people.update(given)
                if len(given) < 2:
                    continue
                report.by_two.add(question)
                if len(set(given.values())) > 1:
                    report.differed.setdefault(question, (run_id, frozenset(given)))


async def _publishers(
    db: AsyncSession, run_ids: Collection[UUID]
) -> Mapping[tuple[UUID, Question], UUID]:
    """Who chose the answer that was published, by run and question."""
    state = ExtractionPublishedState
    rows = await db.execute(
        select(state.run_id, state.instance_id, state.field_id, state.published_by).where(
            state.run_id.in_(run_ids)
        )
    )
    return {(run_id, (instance, fid)): person for run_id, instance, fid, person in rows.all()}


async def _ai_models(db: AsyncSession, run_ids: Collection[UUID]) -> Mapping[UUID, set[str]]:
    """The models that suggested answers, by run; an unnamed one is ``""``. A row that stored
    how it was made names its model there, an older one in its provenance (``proposal_engine``)."""
    p = ExtractionProposalRecord
    model = case(
        (
            func.jsonb_typeof(p.generation_snapshot) == "object",
            p.generation_snapshot["model"].astext,
        ),
        else_=p.provenance["model"].astext,
    )
    rows = await db.execute(
        select(p.run_id, model)
        .where(p.run_id.in_(run_ids), p.source == ExtractionProposalSource.AI.value)
        .distinct()
    )
    models: dict[UUID, set[str]] = defaultdict(set)
    for run_id, name in rows.all():
        models[run_id].add(name or "")
    return models


async def _form(
    db: AsyncSession, template: ProjectExtractionTemplate, current: list[ExtractionRun]
) -> MethodsForm:
    reports = await _with_earlier_runs(db, template.id, current)
    await _read_answers(db, reports)
    publishers = await _publishers(
        db, {run_id for report in reports for run_id, _ in report.differed.values()}
    )
    settled = [
        publishers[(run_id, question)] in people
        for report in reports
        for question, (run_id, people) in report.differed.items()
        if (run_id, question) in publishers
    ]
    models = await _ai_models(db, [run_id for report in reports for run_id in report.runs])
    with_ai = [
        set().union(*(models[run_id] for run_id in report.runs if run_id in models))
        for report in reports
    ]
    versions = await db.scalars(
        select(ExtractionTemplateVersion.version)
        .where(ExtractionTemplateVersion.id.in_({run.version_id for run in current}))
        .order_by(ExtractionTemplateVersion.version)
    )
    return MethodsForm(
        kind=cast(Literal["extraction", "quality_assessment"], template.kind),
        name=template.name,
        versions=list(versions),
        published=len(reports),
        incomplete=len(
            await incomplete_assessments(
                db, project_id=template.project_id, run_ids=[run.id for run in current]
            )
        ),
        by_one=sum(len(report.people) == 1 for report in reports),
        by_two=sum(len(report.people) > 1 for report in reports),
        questions_by_two=sum(len(report.by_two) for report in reports),
        differed=sum(len(report.differed) for report in reports),
        settled_by_answerer=sum(settled),
        settled_by_other=len(settled) - sum(settled),
        ai_reports=sum(bool(names) for names in with_ai),
        ai_models=sorted(set().union(*with_ai) - {""}),
    )


async def forms_facts(db: AsyncSession, project_id: UUID) -> MethodsForms:
    """The active forms with a published report, extraction before quality."""
    in_review, selected_outside = await _reports_in_review(db, project_id)
    templates = await db.scalars(
        select(ProjectExtractionTemplate)
        .where(
            ProjectExtractionTemplate.project_id == project_id,
            ProjectExtractionTemplate.is_active.is_(True),
        )
        .order_by(
            ProjectExtractionTemplate.kind,
            ProjectExtractionTemplate.name,
            ProjectExtractionTemplate.id,
        )
    )
    forms = []
    for template in templates.all() if in_review else ():
        found = await eligible_consensus(
            db, template_id=template.id, project_id=project_id, candidate_ids=in_review
        )
        if found.kept:
            current = [found.runs_by_article[article_id] for article_id in found.kept]
            forms.append(await _form(db, template, current))
    return MethodsForms(in_review=len(in_review), selected_outside=selected_outside, forms=forms)
