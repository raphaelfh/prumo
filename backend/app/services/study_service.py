"""Related publications (spec 5.8): the guards, the reads and the writes.

``owned_study``, ``owned_report`` and ``owned_overlap_flag`` are THE row-in-parent guards of
this family (`backend/AGENTS.md` § Ownership guards): scope in the WHERE clause, "missing"
and "foreign" the same ``StudyNotFoundError``. ``studies_included`` is the PRISMA figure,
built on ``screening_review_service.included_article_ids`` (THE included-set rule) and
written to nothing. A related publication is not a duplicate: nothing here reads the
duplicate verdicts except through ``removed_duplicate`` (a removed duplicate is not part of
the live review, so it is hidden from reads, Ruling 2).
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.core.integrity import violates_constraint
from app.models.article import Article
from app.models.study import Study, StudyReport
from app.repositories.duplicate_predicates import removed_duplicate
from app.schemas.common import ApiErrorCode
from app.schemas.study import (
    StudiesRead,
    StudyCreate,
    StudyRead,
    StudyReportRead,
    StudyReportWrite,
)
from app.services.article_read_service import ArticleNotFoundError, owned_articles
from app.services.profile_names import profile_names

_LIVE_ARTICLE_UQ = "uq_study_reports_live_article"
_LIVE_PRIMARY_UQ = "uq_study_reports_live_primary"


class StudyNotFoundError(Exception):
    """A study or link is missing or belongs to another project (same answer)."""


class StudyConflictError(AppError):
    """A 409: the request contradicts a live link or the study's primary report."""

    def __init__(self, code: ApiErrorCode, message: str) -> None:
        super().__init__(code=code.value, message=message, status_code=409)


def _study_where(project_id: UUID, study_id: UUID | None = None) -> ColumnElement[bool]:
    """THE study predicate: the project's studies, narrowed to one id when given."""
    scope = Study.project_id == project_id
    return scope if study_id is None else and_(Study.id == study_id, scope)


def _live_report_where(project_id: UUID) -> ColumnElement[bool]:
    """THE live-link predicate: the project's links that have not been reversed."""
    return and_(StudyReport.project_id == project_id, StudyReport.removed_at.is_(None))


async def _linked_article_ids(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]
) -> set[UUID]:
    stmt = select(StudyReport.article_id).where(
        _live_report_where(project_id), StudyReport.article_id.in_(article_ids)
    )
    return set((await db.execute(stmt)).scalars())


async def _live_review_articles(
    db: AsyncSession, project_id: UUID, items: Sequence[StudyReportWrite]
) -> list[UUID]:
    """The articles to link: each in the project and none a removed duplicate.

    A removed duplicate is not part of the live review (Ruling 2); linking one would meet a
    hidden link as an untraceable 409, so it answers the same 404 as a missing article.
    """
    article_ids = await owned_articles(
        db, project_id=project_id, article_ids=[item.article_id for item in items]
    )
    hidden = (
        await db.execute(
            select(Article.id).where(
                Article.id.in_(article_ids),
                Article.project_id == project_id,
                removed_duplicate(Article),
            )
        )
    ).first()
    if hidden is not None:
        raise ArticleNotFoundError(f"Article {hidden[0]} not found")
    return article_ids


async def _insert_reports(
    db: AsyncSession,
    project_id: UUID,
    study_id: UUID,
    user_id: UUID,
    items: Sequence[StudyReportWrite],
) -> None:
    """Insert the links; a lost race on a partial unique index is the same 409 as the pre-check."""
    db.add_all(
        StudyReport(
            project_id=project_id,
            study_id=study_id,
            article_id=item.article_id,
            role=item.role,
            justification=item.justification,
            created_by=user_id,
        )
        for item in items
    )
    try:
        await db.flush()
    except IntegrityError as exc:
        if violates_constraint(exc, _LIVE_ARTICLE_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED,
                "A report is already linked to a study",
            ) from exc
        if violates_constraint(exc, _LIVE_PRIMARY_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_PRIMARY_EXISTS, "The study already has a primary report"
            ) from exc
        raise


async def _study_reads(
    db: AsyncSession, project_id: UUID, study_id: UUID | None = None
) -> list[StudyRead]:
    studies = list(
        (
            await db.execute(
                select(Study)
                .where(_study_where(project_id, study_id))
                .order_by(Study.created_at, Study.id)
            )
        ).scalars()
    )
    if not studies:
        return []
    rows = (
        await db.execute(
            select(StudyReport, Article)
            .join(Article, Article.id == StudyReport.article_id)
            .where(
                StudyReport.project_id == project_id,
                Article.project_id == project_id,
                StudyReport.study_id.in_([study.id for study in studies]),
                ~removed_duplicate(Article),
            )
            .order_by(StudyReport.created_at, StudyReport.id)
        )
    ).all()
    actors = {study.created_by for study in studies}
    for link, _ in rows:
        actors.add(link.created_by)
        if link.removed_by is not None:
            actors.add(link.removed_by)
    names = await profile_names(db, actors)
    by_study: dict[UUID, list[StudyReportRead]] = {study.id: [] for study in studies}
    for link, article in rows:
        by_study[link.study_id].append(
            StudyReportRead(
                article_id=article.id,
                title=article.title,
                doi=article.doi,
                pmid=article.pmid,
                publication_year=article.publication_year,
                journal_title=article.journal_title,
                role=link.role,
                justification=link.justification,
                created_by=link.created_by,
                created_by_name=names.get(link.created_by),
                created_at=link.created_at,
                removed_at=link.removed_at,
                removed_by=link.removed_by,
                removed_by_name=names.get(link.removed_by) if link.removed_by else None,
            )
        )
    return [
        StudyRead(
            id=study.id,
            label=study.label,
            created_by=study.created_by,
            created_by_name=names.get(study.created_by),
            created_at=study.created_at,
            reports=by_study[study.id],
        )
        for study in studies
    ]


async def read_studies(db: AsyncSession, project_id: UUID) -> StudiesRead:
    """Every study of the project with all its links, reversed ones included."""
    return StudiesRead(studies=await _study_reads(db, project_id))


async def create_study(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: StudyCreate
) -> StudyRead:
    """A study and its first links, all or none (one savepoint, one 404, one 409)."""
    article_ids = await _live_review_articles(db, project_id, body.reports)
    if await _linked_article_ids(db, project_id, article_ids):
        raise StudyConflictError(
            ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED, "A report is already linked to a study"
        )
    async with db.begin_nested():
        study = Study(project_id=project_id, label=body.label, created_by=user_id)
        db.add(study)
        await db.flush()
        await _insert_reports(db, project_id, study.id, user_id, body.reports)
    return (await _study_reads(db, project_id, study.id))[0]


async def owned_study(db: AsyncSession, *, project_id: UUID, study_id: UUID) -> Study:
    """THE study-in-project guard: the study, only when it belongs to ``project_id``."""
    study = (
        await db.execute(select(Study).where(_study_where(project_id, study_id)))
    ).scalar_one_or_none()
    if study is None:
        raise StudyNotFoundError("Study not found")
    return study


async def owned_report(
    db: AsyncSession,
    *,
    project_id: UUID,
    study_id: UUID,
    article_id: UUID,
    for_update: bool = False,
) -> StudyReport:
    """THE live-link guard: the article's LIVE link in ``study_id``, in ``project_id``.

    A reversed link, a link of another study and a link of another project are all the
    same ``StudyNotFoundError``. ``for_update`` locks the row for a writer.
    """
    stmt = select(StudyReport).where(
        _live_report_where(project_id),
        StudyReport.study_id == study_id,
        StudyReport.article_id == article_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    link = (await db.execute(stmt)).scalar_one_or_none()
    if link is None:
        raise StudyNotFoundError("Study link not found")
    return link


async def link_report(
    db: AsyncSession, project_id: UUID, study_id: UUID, user_id: UUID, item: StudyReportWrite
) -> StudyRead:
    """Add one report to a study; 404 for a foreign study or article, 409 for a live conflict."""
    await owned_study(db, project_id=project_id, study_id=study_id)
    article_ids = await _live_review_articles(db, project_id, [item])
    if await _linked_article_ids(db, project_id, article_ids):
        raise StudyConflictError(
            ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED, "A report is already linked to a study"
        )
    async with db.begin_nested():
        await _insert_reports(db, project_id, study_id, user_id, [item])
    return (await _study_reads(db, project_id, study_id))[0]


async def reverse_report(
    db: AsyncSession, project_id: UUID, study_id: UUID, article_id: UUID, user_id: UUID
) -> StudyRead:
    """Stamp the live link as removed; the row and its justification stay as history."""
    link = await owned_report(
        db, project_id=project_id, study_id=study_id, article_id=article_id, for_update=True
    )
    link.removed_at = datetime.now(UTC)
    link.removed_by = user_id
    await db.flush()
    return (await _study_reads(db, project_id, study_id))[0]
