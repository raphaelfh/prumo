"""Extraction Template Version Repository.

Read-side helper for `extraction_template_versions`. Used by the
extraction export service to resolve the **currently active** version
of a project_extraction_template — the layout anchor for the exported
workbook (research.md §4).
"""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import cast, exists, func, select
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import (
    ExtractionEntityType,
    ExtractionField,
    ProjectExtractionTemplate,
)
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.repositories.base import BaseRepository


class ExtractionTemplateVersionRepository(BaseRepository[ExtractionTemplateVersion]):
    """Repository for `extraction_template_versions` rows."""

    def __init__(self, db: AsyncSession):
        super().__init__(db, ExtractionTemplateVersion)

    async def list_for_template(
        self,
        project_template_id: UUID,
    ) -> list[ExtractionTemplateVersion]:
        """Every published version, newest first (B-9e History).

        Ordered by ``version`` rather than ``published_at``: the pair
        ``(project_template_id, version)`` is uniquely indexed, so it is a
        total order, while two publishes inside one transaction can share a
        ``now()`` timestamp and tie.
        """
        rows = await self.db.execute(
            select(ExtractionTemplateVersion)
            .where(ExtractionTemplateVersion.project_template_id == project_template_id)
            .order_by(ExtractionTemplateVersion.version.desc())
        )
        return list(rows.scalars().all())

    async def questions_of(self, template_ids: Collection[UUID]) -> list[tuple[bool, bool]]:
        """Per template: whether its active version asks a question, and whether its draft does.

        A new form is published at once with one section and no question, so an active version
        alone does not say that the form can be answered.
        """
        if not template_ids:
            return []
        asks = func.jsonb_path_exists(
            ExtractionTemplateVersion.schema_, cast("$.entity_types[*].fields[*]", JSONPATH)
        )
        rows = await self.db.execute(
            select(
                exists()
                .where(
                    ExtractionTemplateVersion.project_template_id == ProjectExtractionTemplate.id,
                    ExtractionTemplateVersion.is_active.is_(True),
                    asks,
                )
                .label("published"),
                exists()
                .where(
                    ExtractionEntityType.project_template_id == ProjectExtractionTemplate.id,
                    ExtractionField.entity_type_id == ExtractionEntityType.id,
                )
                .label("drafted"),
            ).where(ProjectExtractionTemplate.id.in_(template_ids))
        )
        return [(published, drafted) for published, drafted in rows]

    async def get_active(
        self,
        project_template_id: UUID,
    ) -> ExtractionTemplateVersion | None:
        """Return the active version for a project_extraction_template.

        Hits the partial unique index
        `idx_extraction_template_versions_active` (one active per template).

        Args:
            project_template_id: project_extraction_templates.id.

        Returns:
            The active ExtractionTemplateVersion row, or None when the
            template has no active version (a transient state right after
            template creation, or a heal-pending state).
        """
        stmt = select(ExtractionTemplateVersion).where(
            ExtractionTemplateVersion.project_template_id == project_template_id,
            ExtractionTemplateVersion.is_active.is_(True),
        )
        result = await self.db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_id(
        self,
        version_id: UUID,
    ) -> ExtractionTemplateVersion | None:
        """Return a version row by id (used to load Run.version_id snapshots)."""
        stmt = select(ExtractionTemplateVersion).where(
            ExtractionTemplateVersion.id == version_id,
        )
        result = await self.db.execute(stmt)
        return result.scalar_one_or_none()
