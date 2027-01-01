"""The required questions of a form that an article leaves without an answer: the one rule.

Publishing an extraction refuses while there is one (``RunLifecycleService``, ADR 0009). A
quality assessment is published with some left once the person said so: the list of articles names
them, and the Overview and Methods count them (``incomplete_assessments``).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_versioning import ExtractionTemplateVersion, TemplateKind
from app.models.extraction_workflow import ExtractionPublishedState
from app.services.derived_judgment_service import out_of_scope_sections
from app.services.value_semantics import is_value_filled

#: A question of an article: the entry it stands in, and the field.
Question = tuple[UUID, UUID]


def _unanswered(
    schema: Mapping[str, Any],
    entries: Mapping[UUID, Sequence[UUID]],
    answers: Mapping[Question, Any],
) -> list[Question]:
    sections = schema.get("entity_types", [])
    values = {
        (str(section.get("name")), str(field.get("name"))): answers[question]
        for section in sections
        for field in section.get("fields", [])
        for entry in entries.get(UUID(str(section["id"])), ())
        if (question := (entry, UUID(str(field["id"])))) in answers
    }
    left_out = out_of_scope_sections(schema, values)
    return [
        question
        for section in sections
        if section.get("name") not in left_out
        for field in section.get("fields", [])
        if field.get("is_required")
        for entry in entries.get(UUID(str(section["id"])), ())
        if (question := (entry, UUID(str(field["id"])))) not in answers
    ]


async def unanswered_required(
    db: AsyncSession,
    runs: Sequence[ExtractionRun],
    answers: Mapping[UUID, Mapping[Question, Any]],
) -> dict[UUID, list[Question]]:
    """By run, the required questions that ``answers`` (by run, filled values only) does not hold.

    The questions are those of the version the run is pinned to, so an edit of the form changes
    nothing here. Each is asked once per entry that exists: a repeating section without an entry
    asks nothing. Nor does a section that the article's own answers take out of the assessment.
    """
    schemas = dict(
        (
            await db.execute(
                select(ExtractionTemplateVersion.id, ExtractionTemplateVersion.schema_).where(
                    ExtractionTemplateVersion.id.in_({run.version_id for run in runs})
                )
            )
        )
        .tuples()
        .all()
    )
    rows = await db.execute(
        select(
            ExtractionInstance.article_id,
            ExtractionInstance.template_id,
            ExtractionInstance.entity_type_id,
            ExtractionInstance.id,
        ).where(
            ExtractionInstance.article_id.in_({run.article_id for run in runs}),
            ExtractionInstance.template_id.in_({run.template_id for run in runs}),
        )
    )
    entries: dict[tuple[UUID, UUID], dict[UUID, list[UUID]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for article_id, template_id, section_id, entry_id in rows.tuples().all():
        if article_id is not None:
            entries[(article_id, template_id)][section_id].append(entry_id)
    return {
        run.id: _unanswered(
            schemas.get(run.version_id) or {},
            entries[(run.article_id, run.template_id)],
            answers.get(run.id, {}),
        )
        for run in runs
    }


async def incomplete_assessments(
    db: AsyncSession, *, project_id: UUID, run_ids: Collection[UUID]
) -> dict[UUID, int]:
    """Of the project's ``run_ids``, the published quality assessments with a required question
    without an answer, and how many each has.

    From published answers only, which every member may read.
    """
    if not run_ids:
        return {}
    run, state = ExtractionRun, ExtractionPublishedState
    published = (
        await db.scalars(
            select(run).where(
                run.project_id == project_id,
                run.id.in_(run_ids),
                run.kind == TemplateKind.QUALITY_ASSESSMENT.value,
                run.stage == ExtractionRunStage.FINALIZED.value,
            )
        )
    ).all()
    if not published:
        return {}
    rows = await db.execute(
        select(state.run_id, state.instance_id, state.field_id, state.value).where(
            state.run_id.in_([run.id for run in published])
        )
    )
    answers: dict[UUID, dict[Question, Any]] = defaultdict(dict)
    for run_id, entry_id, field_id, value in rows.tuples().all():
        if is_value_filled(value):
            answers[run_id][(entry_id, field_id)] = value
    unanswered = await unanswered_required(db, published, answers)
    return {run_id: len(questions) for run_id, questions in unanswered.items() if questions}
