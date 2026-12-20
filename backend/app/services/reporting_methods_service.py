"""Facts for the Methods paragraph, read from stored rows only.

``prisma_counts`` is called once and returned whole, so every number in the
paragraph is the diagram's number: source counts come from ``counts.identified``
(this module only adds the import date range) and removed duplicates are the
ones the live removal predicate names. The AI-assisted pre-screening statement is
not built here; the client composes it from the AI run state, which every member
reads. Nothing below depends on a pending, conflict or peer decision.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.project import ProjectMember, ProjectMemberRole
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.duplicate_predicates import removed_duplicate
from app.repositories.project_repository import ProjectRepository
from app.schemas.prisma import PrismaSourceCount
from app.schemas.reporting_methods import MethodsDedupBasis, MethodsFactsRead, MethodsSource
from app.services.prisma_service import prisma_counts
from app.services.screening_settings import reviewer_count_of

MATCHED_AT_IMPORT = "matched_at_import"
_MANUAL = "manual"


async def _import_dates(db: AsyncSession, project_id: UUID) -> dict[str, tuple[datetime, datetime]]:
    source = func.lower(func.coalesce(Article.ingestion_source, _MANUAL))
    stmt = (
        select(source.label("source"), func.min(Article.created_at), func.max(Article.created_at))
        .where(Article.project_id == project_id)
        .group_by(source)
    )
    return {row[0]: (row[1], row[2]) for row in (await db.execute(stmt)).all()}


def sources_with_dates(
    identified: Sequence[PrismaSourceCount], dates: dict[str, tuple[datetime, datetime]]
) -> list[MethodsSource]:
    """Each identified source with its import date range, or ``None`` dates when no article has it."""
    out: list[MethodsSource] = []
    for item in identified:
        first, last = dates.get(item.source, (None, None))
        out.append(
            MethodsSource(
                source=item.source, count=item.count, first_imported=first, last_imported=last
            )
        )
    return out


async def _verdict_bases(db: AsyncSession, project_id: UUID) -> dict[str, int]:
    """Basis of each currently removed article's latest ``duplicate`` verdict, counted per basis."""
    latest = (
        select(ArticleDuplicateVerdict.basis.label("basis"))
        .join(Article, Article.id == ArticleDuplicateVerdict.article_id)
        .where(
            ArticleDuplicateVerdict.project_id == project_id,
            ArticleDuplicateVerdict.verdict == "duplicate",
            Article.project_id == project_id,
            removed_duplicate(Article),
        )
        .distinct(ArticleDuplicateVerdict.article_id)
        .order_by(
            ArticleDuplicateVerdict.article_id,
            ArticleDuplicateVerdict.created_at.desc(),
            ArticleDuplicateVerdict.id.desc(),
        )
        .subquery()
    )
    stmt = select(latest.c.basis, func.count()).group_by(latest.c.basis).order_by(latest.c.basis)
    return dict((await db.execute(stmt)).tuples().all())


def dedup_bases(by_basis: dict[str, int], duplicates_removed: int) -> list[MethodsDedupBasis]:
    """The verdict bases, plus the remainder the diagram removes that no verdict explains.

    A negative remainder (the diagram's own invariant break) adds nothing: the
    diagram already warns, and a negative count would be invented.
    """
    out = [MethodsDedupBasis(basis=basis, count=n) for basis, n in sorted(by_basis.items())]
    remainder = duplicates_removed - sum(by_basis.values())
    if remainder > 0:
        out.append(MethodsDedupBasis(basis=MATCHED_AT_IMPORT, count=remainder))
    return out


async def _arbitrators(db: AsyncSession, project_id: UUID) -> int:
    """Members who can resolve a disagreement (``public.is_project_arbitrator``: manager or consensus)."""
    stmt = (
        select(func.count())
        .select_from(ProjectMember)
        .where(
            ProjectMember.project_id == project_id,
            ProjectMember.role.in_(
                [ProjectMemberRole.MANAGER.value, ProjectMemberRole.CONSENSUS.value]
            ),
        )
    )
    return int((await db.execute(stmt)).scalar_one())


async def methods_facts(db: AsyncSession, project_id: UUID) -> MethodsFactsRead:
    counts = await prisma_counts(db, project_id)
    project = await ProjectRepository(db).get_by_id(project_id)
    settings = project.settings if project else None
    return MethodsFactsRead(
        sources=sources_with_dates(counts.identified, await _import_dates(db, project_id)),
        dedup_bases=dedup_bases(await _verdict_bases(db, project_id), counts.duplicates_removed),
        title_abstract_reviewers=reviewer_count_of(settings, TITLE_ABSTRACT),
        full_text_reviewers=reviewer_count_of(settings, FULL_TEXT),
        arbitrators=await _arbitrators(db, project_id),
        full_text_in_progress=counts.full_text_in_progress,
        reports_not_retrieved=counts.reports_not_retrieved,
        external_groups=counts.externally_selected_groups,
        counts=counts,
    )
