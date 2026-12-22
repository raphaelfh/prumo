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
from sqlalchemy.orm import aliased

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.project import ProjectMember, ProjectMemberRole
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.duplicate_predicates import current_duplicate_verdict
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.prisma import PrismaSourceCount
from app.schemas.reporting_methods import (
    MethodsDedupBasis,
    MethodsEligibilityChanges,
    MethodsFactsRead,
    MethodsSource,
)
from app.services.prisma_service import prisma_counts
from app.services.protocol_history import eligibility_changes_since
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
    """Basis of each removed article's current ``duplicate`` verdict, counted per basis.

    "Current" is ``current_duplicate_verdict`` (the row-level half of the removal
    predicate): a later duplicate row that a still later verdict supersedes never
    names the basis. An article with several current verdicts counts once, by its latest.
    """
    verdict = aliased(ArticleDuplicateVerdict)
    latest = (
        select(verdict.basis.label("basis"))
        .join(Article, Article.id == verdict.article_id)
        .where(
            verdict.project_id == project_id,
            Article.project_id == project_id,
            current_duplicate_verdict(verdict),
        )
        .distinct(verdict.article_id)
        .order_by(verdict.article_id, verdict.created_at.desc(), verdict.id.desc())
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
    """Members who can resolve a disagreement.

    The role set mirrors the SQL function ``public.is_project_arbitrator`` (migration
    0025), the one the API gate (``ensure_project_arbitrator``) and RLS call; the
    equivalence is pinned by ``test_arbitrators_match_the_sql_function``.
    """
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


async def _eligibility_changes(
    db: AsyncSession, project_id: UUID
) -> MethodsEligibilityChanges | None:
    """Criteria and PICOTS changes since screening began; ``None`` while it has not."""
    began = await ScreeningRepository(db).first_enrolled_at(project_id=project_id)
    if began is None:
        return None
    history = await ProtocolVersionRepository(db).facts(project_id)
    dates = eligibility_changes_since(history, began)
    return MethodsEligibilityChanges(
        count=len(dates), dates=dates, recorded_from=history[0].created_at if history else None
    )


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
        eligibility_changes_after_screening=await _eligibility_changes(db, project_id),
        counts=counts,
    )
