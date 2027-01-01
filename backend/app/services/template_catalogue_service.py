"""Service: read the template catalogue — the global templates offered for
import, and a project's own templates.

Membership is the endpoint's job (``require_project_scope``); these reads take
the already-authorised scope and keep it in the WHERE clause.
"""

from collections.abc import Mapping
from typing import Final
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import (
    ExtractionEntityType,
    ExtractionTemplateGlobal,
    ProjectExtractionTemplate,
)
from app.schemas.extraction import InstrumentCode
from app.schemas.project_details import ReviewTypeValue
from app.schemas.template_catalogue import (
    GlobalTemplateSummaryRead,
    ProjectTemplateRead,
    TemplateKindLiteral,
)

#: The types of review each quality tool is made for: the one place that says it.
_MADE_FOR: Final[Mapping[InstrumentCode, tuple[ReviewTypeValue, ...]]] = {
    "probast": ("predictive_model",),
    "probast_ai": ("predictive_model",),
    "quadas2": ("diagnostic",),
}


async def list_global_templates(
    db: AsyncSession, *, kind: TemplateKindLiteral
) -> list[GlobalTemplateSummaryRead]:
    """The global templates of one kind still offered for import, by name.

    ``kind`` is required: the table is ONE catalogue for both lineages, so an
    unfiltered listing puts quality-assessment tools in the extraction picker.
    ``is_global = false`` retires a template from the catalogue.
    """
    stmt = (
        select(
            ExtractionTemplateGlobal.id,
            ExtractionTemplateGlobal.name,
            ExtractionTemplateGlobal.description,
            ExtractionTemplateGlobal.framework,
            ExtractionTemplateGlobal.instrument,
            ExtractionTemplateGlobal.version,
            ExtractionTemplateGlobal.kind,
            func.count(ExtractionEntityType.id).label("entity_types_count"),
        )
        .outerjoin(
            ExtractionEntityType,
            ExtractionEntityType.template_id == ExtractionTemplateGlobal.id,
        )
        .where(
            ExtractionTemplateGlobal.kind == kind,
            ExtractionTemplateGlobal.is_global.is_(True),
        )
        .group_by(ExtractionTemplateGlobal.id)
        .order_by(ExtractionTemplateGlobal.name)
    )
    rows = (await db.execute(stmt)).all()
    return [
        GlobalTemplateSummaryRead.model_validate(
            {**row._mapping, "made_for": _MADE_FOR.get(row.instrument, ())}
        )
        for row in rows
    ]


async def offers_tool_for(db: AsyncSession, review_type: ReviewTypeValue | None) -> bool | None:
    """Whether a quality tool on offer is made for this type of review; None without a type."""
    if review_type is None:
        return None
    tools = await list_global_templates(db, kind="quality_assessment")
    return any(review_type in tool.made_for for tool in tools)


async def list_catalogue_for_project(
    db: AsyncSession, *, project_id: UUID, kind: TemplateKindLiteral
) -> list[tuple[GlobalTemplateSummaryRead, bool]]:
    """The import catalogue of one kind, each row paired with whether
    ``project_id`` already has a template cloned from it."""
    imported = set(
        (
            await db.execute(
                select(ProjectExtractionTemplate.global_template_id).where(
                    ProjectExtractionTemplate.project_id == project_id,
                    ProjectExtractionTemplate.global_template_id.is_not(None),
                )
            )
        ).scalars()
    )
    return [(row, row.id in imported) for row in await list_global_templates(db, kind=kind)]


async def list_project_templates(
    db: AsyncSession, *, project_id: UUID, kind: TemplateKindLiteral
) -> list[ProjectTemplateRead]:
    """A project's templates of one kind, active and inactive, newest first."""
    stmt = (
        select(ProjectExtractionTemplate)
        .where(
            ProjectExtractionTemplate.project_id == project_id,
            ProjectExtractionTemplate.kind == kind,
        )
        .order_by(ProjectExtractionTemplate.created_at.desc())
    )
    templates = (await db.execute(stmt)).scalars().all()
    return [ProjectTemplateRead.model_validate(tpl, from_attributes=True) for tpl in templates]
