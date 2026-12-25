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

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.error_handler import AppError
from app.core.integrity import violates_constraint
from app.models.article import Article
from app.models.study import Study, StudyOverlapFlag, StudyReport
from app.repositories.duplicate_predicates import in_project, removed_duplicate
from app.repositories.in_use_predicates import LIVE_REPORT_LINK
from app.repositories.project_repository import ProjectRepository
from app.schemas.common import ApiErrorCode
from app.schemas.study import (
    OverlapFlagCreate,
    OverlapFlagRead,
    ReconciliationRead,
    StudiesRead,
    StudyCreate,
    StudyRead,
    StudyReportRead,
    StudyReportWrite,
)
from app.services.article_read_service import ArticleNotFoundError, owned_articles
from app.services.profile_names import profile_names
from app.services.screening_review_service import included_article_ids

_LIVE_ARTICLE_UQ = "uq_study_reports_live_article"
_LIVE_PRIMARY_UQ = "uq_study_reports_live_primary"
_FLAG_PAIR_UQ = "uq_study_overlap_flags_pair"


class StudyNotFoundError(Exception):
    """A study or link is missing or belongs to another project (same answer)."""


class StudyConflictError(AppError):
    """A 409: the request contradicts a live link or the study's primary report."""

    def __init__(
        self, code: ApiErrorCode, message: str, details: dict[str, Any] | None = None
    ) -> None:
        super().__init__(code=code.value, message=message, status_code=409, details=details)


def _study_where(project_id: UUID, study_id: UUID | None = None) -> ColumnElement[bool]:
    """THE study predicate: the project's studies, narrowed to one id when given."""
    scope = Study.project_id == project_id
    return scope if study_id is None else and_(Study.id == study_id, scope)


def _live_report_where(project_id: UUID) -> ColumnElement[bool]:
    """THE live-link predicate: the project's links that have not been reversed."""
    return and_(StudyReport.project_id == project_id, LIVE_REPORT_LINK)


async def _linked_article_ids(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]
) -> set[UUID]:
    stmt = select(StudyReport.article_id).where(
        _live_report_where(project_id), StudyReport.article_id.in_(article_ids)
    )
    return set((await db.execute(stmt)).scalars())


async def _live_review_articles(
    db: AsyncSession, project_id: UUID, requested: Sequence[UUID]
) -> list[UUID]:
    """The articles to link or flag: each in the project and none a removed duplicate.

    A removed duplicate is not part of the live review (Ruling 2); linking or flagging one
    would meet a hidden row as an untraceable 409, so it answers the same 404 as a missing
    article. The project row is held ``FOR SHARE`` from here to the commit, so none of
    them is removed meanwhile; a caller takes no other row lock before.
    """
    await ProjectRepository(db).settings_for_share(project_id)
    article_ids = await owned_articles(db, project_id=project_id, article_ids=list(requested))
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


async def _hidden_primary(db: AsyncSession, project_id: UUID, study_id: UUID) -> UUID | None:
    """The article of the study's live primary link when that article is a removed duplicate.

    Such a link is hidden from every read yet still holds ``uq_study_reports_live_primary``;
    the manager can reverse it by id, but only if told it exists.
    """
    stmt = (
        select(StudyReport.article_id)
        .join(Article, Article.id == StudyReport.article_id)
        .where(
            _live_report_where(project_id),
            StudyReport.study_id == study_id,
            StudyReport.role == "primary",
            Article.project_id == project_id,
            removed_duplicate(Article),
        )
    )
    return (await db.execute(stmt)).scalar_one_or_none()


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
                in_project(StudyReport.article_id, project_id),
                StudyReport.study_id.in_([study.id for study in studies]),
                ~removed_duplicate(Article),
            )
            .order_by(StudyReport.created_at, StudyReport.id)
        )
    ).all()
    hidden_rows = (
        (
            await db.execute(
                select(StudyReport.study_id, func.count())
                .join(Article, Article.id == StudyReport.article_id)
                .where(
                    _live_report_where(project_id),
                    StudyReport.study_id.in_([study.id for study in studies]),
                    in_project(StudyReport.article_id, project_id),
                    removed_duplicate(Article),
                )
                .group_by(StudyReport.study_id)
            )
        )
        .tuples()
        .all()
    )
    hidden_by_study: dict[UUID, int] = dict(hidden_rows)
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
            hidden_reports=hidden_by_study.get(study.id, 0),
        )
        for study in studies
    ]


async def read_studies(db: AsyncSession, project_id: UUID) -> StudiesRead:
    """Every study of the project with all its links, reversed ones included."""
    return StudiesRead(
        studies=await _study_reads(db, project_id),
        overlap_flags=await _flag_reads(db, project_id),
    )


async def create_study(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: StudyCreate
) -> StudyRead:
    """A study and its first links, all or none (one savepoint, one 404, one 409)."""
    article_ids = await _live_review_articles(
        db, project_id, [item.article_id for item in body.reports]
    )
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
    article_ids = await _live_review_articles(db, project_id, [item.article_id])
    if await _linked_article_ids(db, project_id, article_ids):
        raise StudyConflictError(
            ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED, "A report is already linked to a study"
        )
    if item.role == "primary":
        hidden = await _hidden_primary(db, project_id, study_id)
        if hidden is not None:
            raise StudyConflictError(
                ApiErrorCode.STUDY_PRIMARY_EXISTS,
                "The study's primary report is a removed duplicate, hidden from the list; "
                "reverse its link to add another primary",
                {"reason": "primary_is_removed_duplicate", "article_id": str(hidden)},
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


def _flag_where(project_id: UUID, flag_id: UUID | None = None) -> ColumnElement[bool]:
    """THE flag predicate: the project's flags, narrowed to one id when given."""
    scope = StudyOverlapFlag.project_id == project_id
    return scope if flag_id is None else and_(StudyOverlapFlag.id == flag_id, scope)


async def owned_overlap_flag(
    db: AsyncSession, *, project_id: UUID, flag_id: UUID
) -> StudyOverlapFlag:
    """THE flag-in-project guard (same 404-class answer for a foreign and a missing id)."""
    flag = (
        await db.execute(select(StudyOverlapFlag).where(_flag_where(project_id, flag_id)))
    ).scalar_one_or_none()
    if flag is None:
        raise StudyNotFoundError("Overlap flag not found")
    return flag


async def _flag_reads(
    db: AsyncSession, project_id: UUID, flag_id: UUID | None = None
) -> list[OverlapFlagRead]:
    first, second = aliased(Article), aliased(Article)
    # The titles are joined by primary key and the project is asked through ``in_project``,
    # which keeps the read off the project's whole article list for each flag.
    rows = (
        await db.execute(
            select(StudyOverlapFlag, first.title, second.title)
            .join(first, first.id == StudyOverlapFlag.article_a)
            .join(second, second.id == StudyOverlapFlag.article_b)
            .where(
                _flag_where(project_id, flag_id),
                in_project(StudyOverlapFlag.article_a, project_id),
                in_project(StudyOverlapFlag.article_b, project_id),
                ~removed_duplicate(first),
                ~removed_duplicate(second),
            )
            .order_by(StudyOverlapFlag.created_at, StudyOverlapFlag.id)
        )
    ).all()
    actors = {flag.created_by for flag, _, _ in rows} | {
        flag.decided_by for flag, _, _ in rows if flag.decided_by is not None
    }
    names = await profile_names(db, actors)
    return [
        OverlapFlagRead(
            id=flag.id,
            article_a=flag.article_a,
            article_b=flag.article_b,
            title_a=title_a,
            title_b=title_b,
            reason=flag.reason,
            status=flag.status,
            created_by=flag.created_by,
            created_by_name=names.get(flag.created_by),
            created_at=flag.created_at,
            decided_by=flag.decided_by,
            decided_by_name=names.get(flag.decided_by) if flag.decided_by else None,
            decided_at=flag.decided_at,
        )
        for flag, title_a, title_b in rows
    ]


async def create_flag(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: OverlapFlagCreate
) -> OverlapFlagRead:
    """Flag one unordered pair; 404 for a foreign article, 409 when the pair is already flagged."""
    await _live_review_articles(db, project_id, [body.article_a, body.article_b])
    low, high = sorted((body.article_a, body.article_b))
    flag = StudyOverlapFlag(
        project_id=project_id,
        article_a=low,
        article_b=high,
        reason=body.reason,
        status="open",
        created_by=user_id,
    )
    try:
        async with db.begin_nested():
            db.add(flag)
            await db.flush()
    except IntegrityError as exc:
        if violates_constraint(exc, _FLAG_PAIR_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_FLAG_EXISTS, "These reports are already flagged"
            ) from exc
        raise
    return (await _flag_reads(db, project_id, flag.id))[0]


async def set_flag_status(
    db: AsyncSession, project_id: UUID, flag_id: UUID, user_id: UUID, status: str
) -> OverlapFlagRead:
    """Move a flag between open, dismissed and confirmed; ``open`` clears the decider."""
    flag = await owned_overlap_flag(db, project_id=project_id, flag_id=flag_id)
    if not await _flag_reads(db, project_id, flag.id):
        # a flag whose report left the live review is not editable: refuse before any write
        raise StudyNotFoundError("Overlap flag not found")
    flag.status = status
    flag.decided_by = None if status == "open" else user_id
    flag.decided_at = None if status == "open" else datetime.now(UTC)
    await db.flush()
    return (await _flag_reads(db, project_id, flag.id))[0]


_REPORTING = "reporting"
_RECONCILED_KEY = "studies_reconciled_at"
_RECONCILED_REPORTS_KEY = "studies_reconciled_reports"


@dataclass(frozen=True)
class StudiesFigure:
    """The PRISMA study figure; every field is ``None`` until a manager verifies the links."""

    studies_included: int | None = None
    reconciled_at: datetime | None = None
    reports_at_verification: int | None = None
    reports_now: int | None = None


def _reconciled_at(project_settings: Mapping[str, Any] | None) -> datetime | None:
    raw = ((project_settings or {}).get(_REPORTING) or {}).get(_RECONCILED_KEY)
    return datetime.fromisoformat(raw) if isinstance(raw, str) else None


def _reports_at_verification(project_settings: Mapping[str, Any] | None) -> int | None:
    raw = ((project_settings or {}).get(_REPORTING) or {}).get(_RECONCILED_REPORTS_KEY)
    return raw if isinstance(raw, int) and not isinstance(raw, bool) else None


async def studies_figure(
    db: AsyncSession,
    project_id: UUID,
    project_settings: Mapping[str, Any] | None,
    included_ids: Collection[UUID] | None = None,
) -> StudiesFigure:
    """PRISMA ``studies_included`` and what the manager vouched for.

    Empty until ``settings.reporting.studies_reconciled_at`` is set: an included report with
    no link is one study only once the manager vouched that every grouping is recorded. Then:
    included reports with no live link, plus the distinct studies of the included reports
    that have one. The included set is ``included_article_ids`` (externally selected reports
    are not unioned); flags, history and reversed links never enter. ``reports_now`` against
    ``reports_at_verification`` tells the reader how many reports were included since.
    A caller that already resolved the included set passes it as ``included_ids`` so the
    resolution (several queries) runs once per request; only the live links of that set are read.
    """
    reconciled_at = _reconciled_at(project_settings)
    if reconciled_at is None:
        return StudiesFigure()
    included = set(
        (await included_article_ids(db, project_id)).ids if included_ids is None else included_ids
    )
    study_of: dict[UUID, UUID] = {}
    if included:
        rows = (
            (
                await db.execute(
                    select(StudyReport.article_id, StudyReport.study_id).where(
                        _live_report_where(project_id), StudyReport.article_id.in_(included)
                    )
                )
            )
            .tuples()
            .all()
        )
        study_of = dict(rows)
    return StudiesFigure(
        studies_included=len(included - study_of.keys()) + len(set(study_of.values())),
        reconciled_at=reconciled_at,
        reports_at_verification=_reports_at_verification(project_settings),
        reports_now=len(included),
    )


async def set_reconciliation(
    db: AsyncSession, project_id: UUID, reconciled: bool
) -> ReconciliationRead:
    """Stamp (with the included-report count) or clear the verification; only its keys change.

    Accepted race: the included set is read BEFORE the settings row is locked by
    ``update_settings_key``, so a decision committed in between is missing from the stamped
    ``studies_reconciled_reports``. That is harmless by design: ``studies_current_reports``
    is always recomputed on read, and a stamp older than the live count is exactly what the
    reader sees as "reports included since verification" (a prompt to verify again).
    """
    included = (await included_article_ids(db, project_id)).ids
    included_now = len(included)

    def _update(old: Any) -> dict[str, Any]:
        reporting = dict(old or {})
        if reconciled:
            reporting[_RECONCILED_KEY] = datetime.now(UTC).isoformat()
            reporting[_RECONCILED_REPORTS_KEY] = included_now
        else:
            reporting.pop(_RECONCILED_KEY, None)
            reporting.pop(_RECONCILED_REPORTS_KEY, None)
        return reporting

    project = await ProjectRepository(db).update_settings_key(project_id, _REPORTING, _update)
    if project is None:
        raise StudyNotFoundError("Project not found")
    figure = await studies_figure(db, project_id, project.settings, included)
    return ReconciliationRead(
        studies_reconciled_at=figure.reconciled_at,
        studies_included=figure.studies_included,
        studies_reconciled_reports=figure.reports_at_verification,
        studies_current_reports=figure.reports_now,
    )
