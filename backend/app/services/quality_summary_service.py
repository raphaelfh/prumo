"""Quality summary: the export's consensus appraisal matrix, as JSON.

Reuses ``ExtractionExportService.resolve_layout`` in CONSENSUS mode, so the
matrix, the overall judgments and the finalized-only eligibility are the
export's, not a second rule. Nothing about an unfinished assessment is returned.
"""

from __future__ import annotations

from typing import Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.quality_summary import QualityCell, QualitySummaryRead, QualitySummaryRow
from app.services import article_scope_service, project_read_service
from app.services.exports.extraction.appraisal_summary import judgment_tone
from app.services.exports.values import ExportValue, display_value
from app.services.extraction_export_service import (
    AppraisalModel,
    AppraisalRow,
    ExportMode,
    ExtractionExportService,
    FieldDescriptor,
)
from app.services.project_template_active_service import owned_template

#: Rows one summary returns; ``truncated`` says when more existed (same shape as the
#: analysis preview's ``ROW_CAP``).
ROW_CAP: Final[int] = 5000
TRAFFIC_LIGHT_INSTRUMENTS = ("probast", "probast_ai", "quadas2")
_WORST_CASE_OVERALL = "Overall"


def _cell(label: object) -> QualityCell:
    text = None if label is None else str(label)
    return QualityCell(label=text, tone=judgment_tone(text))  # type: ignore[arg-type]


def _value_cell(value: ExportValue | None, field: FieldDescriptor) -> QualityCell:
    return _cell(None if value is None else display_value(value, field, target="matrix"))


def overall_columns(
    appraisal: AppraisalModel, row: AppraisalRow
) -> tuple[list[str], list[QualityCell]]:
    """Overall column names and this row's cells, as the Excel export has them: the
    template's derived overalls, else the tool's own recorded overall judgment, else
    the worst-case ``Overall``."""
    if appraisal.derived_labels:
        return list(appraisal.derived_labels), [_cell(v) for v in row.derived_values]
    if (field := appraisal.overall_field) is not None:
        return [field.label], [_value_cell(row.overall, field)]
    return [_WORST_CASE_OVERALL], [_cell(row.overall)]


def _summary(
    scope: str,
    status: str,
    *,
    template: object | None = None,
    in_scope: int = 0,
    domains: list[str] | None = None,
    overall_labels: list[str] | None = None,
    rows: list[QualitySummaryRow] | None = None,
    truncated: bool = False,
) -> QualitySummaryRead:
    instrument = getattr(template, "instrument", None)
    return QualitySummaryRead(
        template_id=getattr(template, "id", None),
        template_name=getattr(template, "name", None),
        instrument=instrument,
        status=status,  # type: ignore[arg-type]
        traffic_light=instrument in TRAFFIC_LIGHT_INSTRUMENTS,
        scope=scope,  # type: ignore[arg-type]
        in_scope=in_scope,
        domains=domains or [],
        overall_labels=overall_labels or [],
        rows=rows or [],
        truncated=truncated,
    )


async def quality_summary(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    scope: str,
    template_id: UUID | None,
) -> QualitySummaryRead:
    summaries = await project_read_service.template_summaries(db, project_id=project_id)
    if template_id is None:
        template_id = next(
            (s.template_id for s in summaries if s.kind == "quality_assessment" and s.is_active),
            None,
        )
    if template_id is None:
        return _summary(scope, "no_template")
    template = await owned_template(
        db, project_id=project_id, template_id=template_id, kind="quality_assessment"
    )
    published = next((s for s in summaries if s.template_id == template.id), None)
    if published is None or published.published_version is None:
        return _summary(scope, "no_template", template=template)
    ids = list((await article_scope_service.resolve_scope(db, project_id, scope)).ids)  # type: ignore[arg-type]
    layout = await ExtractionExportService(db, str(user_id)).resolve_layout(
        project_id=project_id,
        template_id=template.id,
        mode=ExportMode.CONSENSUS,
        article_ids=ids,
        include_ai_metadata=False,
        anonymize_reviewer_names=True,
    )
    appraisal = layout.appraisal
    if not ids or appraisal is None or not appraisal.rows:
        return _summary(scope, "no_reports", template=template, in_scope=len(ids))
    overall_labels, _ = overall_columns(appraisal, appraisal.rows[0])
    rows = [
        QualitySummaryRow(
            article_id=row.article_id,
            label=row.record_label,
            cells=[
                _value_cell(v, field)
                for v, field in zip(row.domain_verdicts, appraisal.domain_fields, strict=True)
            ],
            overalls=overall_columns(appraisal, row)[1],
        )
        for row in appraisal.rows[:ROW_CAP]
    ]
    return _summary(
        scope,
        "ready",
        template=template,
        in_scope=len(ids),
        domains=list(appraisal.domain_labels),
        overall_labels=overall_labels,
        rows=rows,
        truncated=len(appraisal.rows) > ROW_CAP,
    )
