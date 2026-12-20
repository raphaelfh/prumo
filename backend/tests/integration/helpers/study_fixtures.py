"""Direct inserts for the related-publication tables (tests only; flush, never commit)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED

MANAGER = SEED.primary_profile


async def add_study(
    db: AsyncSession, project_id: UUID, label: str = "ACME trial", *, by: UUID = MANAGER
) -> UUID:
    study = Study(project_id=project_id, label=label, created_by=by)
    db.add(study)
    await db.flush()
    return study.id


async def add_report(
    db: AsyncSession,
    project_id: UUID,
    study_id: UUID,
    article_id: UUID,
    *,
    role: str = "secondary",
    justification: str = "Same trial",
    by: UUID = MANAGER,
    removed: bool = False,
) -> UUID:
    row = StudyReport(
        project_id=project_id,
        study_id=study_id,
        article_id=article_id,
        role=role,
        justification=justification,
        created_by=by,
    )
    if removed:
        row.removed_at = datetime.now(UTC)
        row.removed_by = by
    db.add(row)
    await db.flush()
    return row.id


async def add_flag(
    db: AsyncSession,
    project_id: UUID,
    article_x: UUID,
    article_y: UUID,
    *,
    reason: str = "Shared cohort",
    status: str = "open",
    by: UUID = MANAGER,
) -> UUID:
    """A flag between two articles; the pair is stored ordered (``article_a < article_b``)."""
    article_a, article_b = sorted((article_x, article_y))
    row = StudyOverlapFlag(
        project_id=project_id,
        article_a=article_a,
        article_b=article_b,
        reason=reason,
        status=status,
        created_by=by,
    )
    if status != "open":
        row.decided_by = by
        row.decided_at = datetime.now(UTC)
    db.add(row)
    await db.flush()
    return row.id
