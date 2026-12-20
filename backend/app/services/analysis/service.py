"""The analysis preview: the consensus layout, role-mapped units, flags, gaps and evidence.

Blind review: values come only from FINALIZED runs through the one published-value
projection the extraction export reads (``resolve_layout`` in consensus mode, whose
``eligible_consensus`` keeps ``stage == finalized`` and whose value map keeps the
consensus slot only). Membership is the export's own gate (``assert_can_export``);
nothing in the output depends on who the caller is beyond that, and nothing names
who extracted or decided a value. Rows are capped BEFORE the evidence is loaded.

``resolve_layout`` also loads reviewer cells and AI proposals that this read never
uses; a consensus-only loader would be lighter but must live beside the export
service (a baselined file that may not grow), so the preview reuses the full read.

Order is deterministic: ``rows`` follow the template's section walk, then the article order
of the export layout, then the record order inside the article, then the estimate field
order; ``omitted`` lists the not-finalized articles first (layout order), then the units
the dataset refused in that same row order. ``facets`` (sorted) and ``missing`` are both
computed over the rows RETURNED, i.e. after the cap, so they always describe what the
caller can see; ``truncated`` says rows beyond the cap exist.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping
from typing import TYPE_CHECKING, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.schemas.article_scope import ArticleScopeName
from app.schemas.extraction_analysis import (
    AnalysisEvidenceRead,
    AnalysisFacetsRead,
    AnalysisGapRead,
    AnalysisMissingRead,
    AnalysisMissingRoleRead,
    AnalysisOmittedRead,
    AnalysisPreviewRead,
    AnalysisRowRead,
    AnalysisValueRead,
)
from app.services import study_service
from app.services.analysis import evidence
from app.services.analysis.adapter import dataset_from_layout
from app.services.analysis.dataset import (
    IDENTITY_ROLES,
    VALUE_ROLES,
    AnalysisRow,
    Dataset,
    StudyContext,
)
from app.services.analysis.roles import FieldRole, mapped_roles, read_field_roles
from app.services.article_scope_service import resolve_scope
from app.services.project_template_active_service import ProjectTemplateNotFoundError

if TYPE_CHECKING:
    from app.services.extraction_export_service import ExportMode, ExtractionExportService

#: Rows one preview returns; ``truncated`` says when more existed. Applied before evidence loads.
ROW_CAP: Final[int] = 5000
_ROLE_ORDER: Final[tuple[str, ...]] = (*VALUE_ROLES, *IDENTITY_ROLES)


def _consensus_export(db: AsyncSession, user_id: str) -> tuple[ExtractionExportService, ExportMode]:
    # Imported here: ``extraction_export_service`` has to load AFTER ``exports.extraction``
    # (its package imports the workbook, which imports the service back), so a module-level
    # import would make this module's own import order load-bearing.
    from app.services.extraction_export_service import ExportMode, ExtractionExportService

    return ExtractionExportService(db=db, user_id=user_id), ExportMode.CONSENSUS


async def study_context(db: AsyncSession, project_id: UUID) -> StudyContext:
    """Which reports share a study and which pairs carry an OPEN overlap flag."""
    read = await study_service.read_studies(db, project_id)
    return StudyContext(
        study_of={
            report.article_id: str(study.id)
            for study in read.studies
            for report in study.reports
            if report.removed_at is None
        },
        open_overlap=frozenset(
            frozenset({flag.article_a, flag.article_b})
            for flag in read.overlap_flags
            if flag.status == "open"
        ),
    )


async def build_published_dataset(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: str,
    template_id: UUID,
    roles: Mapping[UUID, FieldRole],
    article_ids: list[UUID],
) -> Dataset:
    """The dataset of ``article_ids``: published values of finalized runs, role-mapped.

    The articles the consensus eligibility refuses come back in the omitted list as
    ``not_finalized``, whatever their stage, so nothing about an unfinished run is revealed.
    """
    export, consensus = _consensus_export(db, user_id)
    layout = await export.resolve_layout(
        project_id=project_id,
        template_id=template_id,
        mode=consensus,
        article_ids=article_ids,
        include_ai_metadata=False,
        anonymize_reviewer_names=True,
    )
    return dataset_from_layout(layout, roles, await study_context(db, project_id))


def _empty(template_id: UUID, *, roles_present: list[str]) -> AnalysisPreviewRead:
    return AnalysisPreviewRead(
        template_id=template_id,
        mapped=False,
        roles_present=roles_present,
        evaluated_articles=0,
        truncated=False,
        facets=AnalysisFacetsRead(outcomes=[], timepoints=[], models=[], cohorts=[]),
        missing=AnalysisMissingRead(rows=0, rows_with_gaps=0, by_role=[]),
        rows=[],
        omitted=[],
    )


def _facet(values: Iterable[str | None]) -> list[str]:
    return sorted({value for value in values if value})


def _missing(rows: list[AnalysisRow]) -> AnalysisMissingRead:
    """Rows, rows with a gap and rows lacking each role, over the rows given."""
    by_role: Counter[str] = Counter()
    for row in rows:
        by_role.update({g.role for g in row.gaps})
    return AnalysisMissingRead(
        rows=len(rows),
        rows_with_gaps=len([row for row in rows if row.gaps]),
        by_role=[AnalysisMissingRoleRead(role=r, rows=c) for r, c in sorted(by_role.items())],
    )


def _row_read(
    row: AnalysisRow,
    anchors: dict[evidence.ValueCoordinate, evidence.EvidenceAnchor],
) -> AnalysisRowRead:
    ordered = sorted(row.values, key=lambda v: _ROLE_ORDER.index(v.role))
    return AnalysisRowRead(
        unit_key=row.unit_key,
        article_id=row.article_id,
        article_label=row.article_label,
        outcome=row.outcome,
        timepoint=row.timepoint,
        model=row.model,
        cohort=row.cohort,
        measure=row.measure,
        estimate=row.estimate,
        lower=row.lower,
        upper=row.upper,
        se=row.se,
        n=row.n,
        events=row.events,
        unit=row.unit,
        flags=list(row.flags),  # type: ignore[arg-type]
        gaps=[AnalysisGapRead(role=g.role, reason=g.reason) for g in row.gaps],  # type: ignore[arg-type]
        values=[
            AnalysisValueRead(
                role=v.role,
                field_name=v.field_name,
                status=v.status,
                value=v.value,
                unit=v.unit,
                evidence=_evidence_read(row.article_id, anchors.get(evidence.coordinate(v))),
            )
            for v in ordered
        ],
    )


def _evidence_read(
    article_id: UUID, anchor: evidence.EvidenceAnchor | None
) -> AnalysisEvidenceRead:
    if anchor is None:
        return AnalysisEvidenceRead(
            article_id=article_id,
            article_file_id=None,
            page=None,
            locator=None,
            quote=None,
            stale=False,
        )
    return AnalysisEvidenceRead(
        article_id=article_id,
        article_file_id=anchor.article_file_id,
        page=anchor.page,
        locator=anchor.locator,
        quote=anchor.quote,
        stale=anchor.stale,
    )


async def preview(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: str,
    template_id: UUID,
    scope: ArticleScopeName,
) -> AnalysisPreviewRead:
    """The analysis dataset of the articles in ``scope``, published values only."""
    export, consensus = _consensus_export(db, user_id)
    await export.assert_can_export(project_id, consensus, None)
    try:
        roles = await read_field_roles(db, project_id=project_id, template_id=template_id)
    except ProjectTemplateNotFoundError as exc:
        raise NotFoundError("Project template") from exc
    if not mapped_roles(roles):
        return _empty(template_id, roles_present=[])

    article_ids = list((await resolve_scope(db, project_id, scope)).ids)
    dataset = await build_published_dataset(
        db,
        project_id=project_id,
        user_id=user_id,
        template_id=template_id,
        roles=roles,
        article_ids=article_ids,
    )
    kept = list(dataset.rows[:ROW_CAP])
    anchors = await evidence.anchors_for(
        db, project_id=project_id, values=[v for row in kept for v in row.values]
    )
    return AnalysisPreviewRead(
        template_id=template_id,
        mapped=True,
        roles_present=sorted(mapped_roles(roles)),
        evaluated_articles=len(article_ids),
        truncated=len(dataset.rows) > ROW_CAP,
        facets=AnalysisFacetsRead(
            outcomes=_facet(row.outcome for row in kept),
            timepoints=_facet(row.timepoint for row in kept),
            models=_facet(row.model for row in kept),
            cohorts=_facet(row.cohort for row in kept),
        ),
        missing=_missing(kept),
        rows=[_row_read(row, anchors) for row in kept],
        omitted=[
            AnalysisOmittedRead(
                article_id=o.article_id,
                article_label=o.article_label,
                unit_key=o.unit_key,
                detail=o.detail,
                reason=o.reason,  # type: ignore[arg-type]
            )
            for o in dataset.omitted
        ],
    )
