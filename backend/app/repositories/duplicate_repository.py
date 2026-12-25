"""The records the rules compare, the verdicts, waiting pairs and checks, and the compare fields.

Every read takes ``project_id`` and binds each article to it in the WHERE
clause; a verdict is listed only while both of its articles are in the project.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Row,
    Select,
    case,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    text,
    true,
    tuple_,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.external_selection import ExternalSelection
from app.models.extraction import ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.models.screening import (
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
)
from app.models.study import StudyOverlapFlag, StudyReport
from app.repositories.article_repository import doi_match_key
from app.repositories.duplicate_predicates import (
    article_of,
    current_duplicate_verdict,
    in_project,
    removed_duplicate,
)
from app.repositories.in_use_predicates import ACTIVE_SELECTION, LIVE_REPORT_LINK
from app.repositories.screening_repository import (
    ARTICLE_STILL_IN_PROJECT,
    answered_or_ruled,
    any_of,
    counted_answer,
    has_main_pdf,
    live_assignments,
)
from app.schemas.duplicates import DuplicateSide, Work


def refusing_work(article: type[Article]) -> ColumnElement[bool]:
    """Work that refuses a ``duplicate`` verdict on the article (R11), in its current project.

    :func:`_full_text_work` or :func:`extraction_work`. ``extraction_batch_items`` do not count.
    """
    return or_(_full_text_work(article), extraction_work(article))


def _full_text_work(article: type[Article]) -> ColumnElement[bool]:
    """A counted answer or a ruling after title/abstract."""
    return (
        exists()
        .where(
            ScreeningAssignment.phase != TITLE_ABSTRACT,
            ARTICLE_STILL_IN_PROJECT,
            answered_or_ruled(),
        )
        .correlate(article)
    )


def extraction_work(article: type[Article]) -> ColumnElement[bool]:
    """An extraction run (QA runs included) or instance on the article, in its current project."""
    run = exists().where(
        ExtractionRun.article_id == article.id, ExtractionRun.project_id == article.project_id
    )
    instance = exists().where(
        ExtractionInstance.article_id == article.id,
        ExtractionInstance.project_id == article.project_id,
    )
    return or_(run, instance)


def review_work(article: type[Article]) -> ColumnElement[bool]:
    """A counted title/abstract answer, or :func:`refusing_work`."""
    return or_(_title_abstract_answer(article), refusing_work(article))


def _title_abstract_answer(article: type[Article]) -> ColumnElement[bool]:
    return (
        exists()
        .where(
            ScreeningDecision.assignment_id == ScreeningAssignment.id,
            ScreeningAssignment.phase == TITLE_ABSTRACT,
            ARTICLE_STILL_IN_PROJECT,
            counted_answer(),
        )
        .correlate(article)
    )


def _work(article: type[Article]) -> ColumnElement[Work | None]:
    """The most advanced work on the article: :func:`review_work`, told by its kind."""
    return case(
        (extraction_work(article), "extraction"),
        (_full_text_work(article), "full_text"),
        (_title_abstract_answer(article), "title_abstract"),
        else_=None,
    )


def _selected(article: type[Article]) -> ColumnElement[bool]:
    """An active external selection of the article, in its current project."""
    return exists().where(
        ExternalSelection.article_id == article.id,
        ExternalSelection.project_id == article.project_id,
        ACTIVE_SELECTION,
    )


def _in_study(article: type[Article]) -> ColumnElement[bool]:
    """A live study-report link of the article, in its current project."""
    return exists().where(
        StudyReport.article_id == article.id,
        StudyReport.project_id == article.project_id,
        LIVE_REPORT_LINK,
    )


def protected(article: type[Article]) -> ColumnElement[bool]:
    """A rule never removes this record, and the keep order puts it before all but ``work`` (R12).

    :func:`review_work`, an active external selection, a live study-report link, or a
    suspected-overlap flag whatever its status, each in the article's current project.
    A person's own ruling asks only :func:`refusing_work`.
    """
    flagged = exists().where(
        StudyOverlapFlag.project_id == article.project_id,
        or_(StudyOverlapFlag.article_a == article.id, StudyOverlapFlag.article_b == article.id),
    )
    return or_(review_work(article), _selected(article), _in_study(article), flagged)


def _has_abstract(article: type[Article]) -> ColumnElement[bool]:
    return func.coalesce(func.btrim(article.abstract), "") != ""


@dataclass(frozen=True)
class CandidateSource:
    """One project article as the matcher and the keep order see it."""

    article_id: UUID
    title: str
    pmid: str | None
    doi_key: str | None
    publication_year: int | None
    journal_title: str | None
    article_type: str | None
    zotero_item_type: str | None
    authors: tuple[str, ...]
    volume: str | None
    pages: str | None
    work: Work | None
    """Orders the kept copy; what a rule may not remove is ``protected``, which it implies."""
    protected: bool
    has_pdf: bool
    has_abstract: bool
    created_at: datetime


@dataclass(frozen=True)
class LatestVerdict:
    id: UUID
    article_id: UUID
    kept_article_id: UUID
    verdict: str
    basis: str
    decided_by: UUID | None  # None: a rule wrote it
    rule: str | None
    rule_version: int | None
    score: float | None
    created_at: datetime


@dataclass(frozen=True, slots=True)
class PairVerdict:
    article_id: UUID
    kept_article_id: UUID
    verdict: str
    created_at: datetime


def _sources_stmt(project_id: UUID) -> Select[Any]:
    return select(
        Article.id.label("article_id"),
        Article.title,
        Article.pmid,
        doi_match_key(Article.doi).label("doi_key"),
        Article.publication_year,
        Article.journal_title,
        Article.article_type,
        Article.source_payload["data"]["itemType"].astext.label("zotero_item_type"),
        Article.authors,
        Article.volume,
        Article.pages,
        _work(Article).label("work"),
        protected(Article).label("protected"),
        has_main_pdf(Article).label("has_pdf"),
        _has_abstract(Article).label("has_abstract"),
        Article.created_at,
    ).where(Article.project_id == project_id)


def _source(row: Any) -> CandidateSource:
    values = dict(row._mapping)
    return CandidateSource(
        **{
            **values,
            "pmid": (values["pmid"] or "").strip() or None,
            "doi_key": values["doi_key"] or None,
            "authors": tuple(values["authors"] or ()),
        }
    )


_LOW = func.least(ArticleDuplicateVerdict.article_id, ArticleDuplicateVerdict.kept_article_id)
_HIGH = func.greatest(ArticleDuplicateVerdict.article_id, ArticleDuplicateVerdict.kept_article_id)


def _latest_stmt(project_id: UUID) -> Select[Any]:
    """One row per unordered pair, its latest verdict; both articles bound to the project."""
    verdict = ArticleDuplicateVerdict
    return (
        select(
            verdict.id,
            verdict.article_id,
            verdict.kept_article_id,
            verdict.verdict,
            verdict.basis,
            verdict.decided_by,
            verdict.rule,
            verdict.rule_version,
            verdict.score,
            verdict.created_at,
        )
        .where(
            verdict.project_id == project_id,
            in_project(verdict.article_id, project_id),
            in_project(verdict.kept_article_id, project_id),
        )
        .distinct(_LOW, _HIGH)
        .order_by(_LOW, _HIGH, verdict.created_at.desc(), verdict.id.desc())
    )


class DuplicateRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def lock_articles(
        self, *, project_id: UUID, article_ids: Sequence[UUID] | None = None
    ) -> None:
        """Hold the key of the given project articles (``None``: of every one), in id order, to
        the end of the transaction.

        A deletion takes its articles in the same order and only then reaches the rows that
        point at them, so whoever writes such rows and holds the keys first cannot deadlock
        with it. A record deleted meanwhile is gone from every later read.
        """
        stmt = select(Article.id).where(Article.project_id == project_id).order_by(Article.id)
        if article_ids is not None:
            stmt = stmt.where(any_of(Article.id, article_ids))
        await self.db.execute(stmt.with_for_update(read=True, key_share=True))

    async def article_sources(
        self, *, project_id: UUID, article_ids: Sequence[UUID] | None = None
    ) -> list[CandidateSource]:
        """The given project articles, removed ones included; ``None`` is every one."""
        stmt = _sources_stmt(project_id)
        if article_ids is not None:
            stmt = stmt.where(any_of(Article.id, article_ids))
        return [_source(row) for row in await self._by_index(stmt)]

    async def _by_index(self, stmt: Select[Any]) -> Sequence[Row[Any]]:
        """The rows of a statement that looks each article up in many other tables.

        With statistics that expect a few rows in a large one, Postgres reads all of it for each
        article, not its index: 48 s for the 20,000 records of a check, under the project lock.
        So this statement alone goes by the indexes.
        """
        await self.db.execute(text("SET LOCAL enable_seqscan = off"))
        rows = (await self.db.execute(stmt)).all()
        await self.db.execute(text("SET LOCAL enable_seqscan TO DEFAULT"))
        return rows

    async def latest_verdicts(self, *, project_id: UUID) -> list[LatestVerdict]:
        """The latest verdict of each unordered pair whose two articles are in the project."""
        rows = (await self.db.execute(_latest_stmt(project_id))).all()
        return [LatestVerdict(*row) for row in rows]

    async def latest_pair_verdict(
        self, *, project_id: UUID, article_id: UUID, other_article_id: UUID
    ) -> LatestVerdict | None:
        """The latest verdict of one unordered pair of project articles, if any."""
        return await self._pair_verdict(project_id, {article_id, other_article_id})

    async def latest_rule_removal(
        self, *, project_id: UUID, article_id: UUID, other_article_id: UUID
    ) -> LatestVerdict | None:
        """The latest verdict a rule wrote on the pair, whatever was ruled since."""
        return await self._pair_verdict(
            project_id,
            {article_id, other_article_id},
            ArticleDuplicateVerdict.rule.is_not(None),
        )

    async def pair_verdict_before(
        self, *, project_id: UUID, verdict: LatestVerdict
    ) -> LatestVerdict | None:
        """What stood on the pair when ``verdict`` was written."""
        row = ArticleDuplicateVerdict
        return await self._pair_verdict(
            project_id,
            {verdict.article_id, verdict.kept_article_id},
            tuple_(row.created_at, row.id)
            < tuple_(literal(verdict.created_at), literal(verdict.id)),
        )

    async def rulings_of(
        self, *, project_id: UUID, user_id: UUID, verdict_ids: Sequence[UUID]
    ) -> set[UUID]:
        """Those of the given verdicts by which this person ruled in the project.

        Only ``duplicate_answer_service.owned_verdicts`` asks.
        """
        verdict = ArticleDuplicateVerdict
        stmt = select(verdict.id).where(
            verdict.id.in_(verdict_ids),
            verdict.project_id == project_id,
            verdict.decided_by == user_id,
            verdict.verdict != "cleared",
        )
        return set((await self.db.execute(stmt)).scalars())

    async def _pair_verdict(
        self, project_id: UUID, ends: set[UUID], *where: ColumnElement[bool]
    ) -> LatestVerdict | None:
        verdict = ArticleDuplicateVerdict
        stmt = _latest_stmt(project_id).where(
            verdict.article_id.in_(ends), verdict.kept_article_id.in_(ends), *where
        )
        row = (await self.db.execute(stmt)).first()
        return None if row is None else LatestVerdict(*row)

    async def removed_into(self, *, project_id: UUID) -> dict[UUID, UUID]:
        """Each removed project article and the one it was removed in favour of (the latest)."""
        verdict = ArticleDuplicateVerdict
        stmt = (
            select(verdict.article_id, verdict.kept_article_id)
            .where(
                verdict.project_id == project_id,
                in_project(verdict.article_id, project_id),
                current_duplicate_verdict(verdict),
            )
            .order_by(verdict.created_at, verdict.id)
        )
        return {row.article_id: row.kept_article_id for row in (await self.db.execute(stmt)).all()}

    async def removed_by_person(self, *, project_id: UUID) -> set[UUID]:
        """The removed project articles that a person removed."""
        verdict = ArticleDuplicateVerdict
        stmt = select(verdict.article_id).where(
            verdict.project_id == project_id,
            verdict.decided_by.is_not(None),
            in_project(verdict.article_id, project_id),
            current_duplicate_verdict(verdict),
        )
        return set((await self.db.execute(stmt)).scalars().all())

    async def pair_history(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> list[PairVerdict]:
        """Every verdict between two of the given articles in the project, oldest first."""
        verdict = ArticleDuplicateVerdict
        stmt = (
            select(verdict.article_id, verdict.kept_article_id, verdict.verdict, verdict.created_at)
            .where(
                verdict.project_id == project_id,
                any_of(verdict.article_id, article_ids),
                any_of(verdict.kept_article_id, article_ids),
            )
            .order_by(verdict.created_at, verdict.id)
        )
        return [PairVerdict(*row) for row in (await self.db.execute(stmt)).all()]

    async def removed_page(
        self, *, project_id: UUID, offset: int, limit: int
    ) -> Sequence[Row[Any]]:
        """Each removed project article once, by its latest removal, newest first."""
        verdict = ArticleDuplicateVerdict
        copy, kept = article_of(verdict.article_id), article_of(verdict.kept_article_id)
        latest = (
            select(
                verdict.id,
                verdict.article_id,
                copy.title,
                copy.ingestion_source,
                verdict.kept_article_id,
                kept.title.label("kept_title"),
                verdict.rule,
                verdict.decided_by,
                verdict.created_at,
            )
            .select_from(verdict)
            .join(copy, true())
            .join(kept, true())
            .where(
                verdict.project_id == project_id,
                copy.project_id == project_id,
                current_duplicate_verdict(verdict),
            )
            .distinct(verdict.article_id)
            .order_by(verdict.article_id, verdict.created_at.desc(), verdict.id.desc())
            .subquery()
        )
        stmt = (
            select(latest)
            .order_by(latest.c.created_at.desc(), latest.c.id.desc())
            .offset(offset)
            .limit(limit)
        )
        return (await self.db.execute(stmt)).all()

    async def ruled_apart(self, *, project_id: UUID) -> set[frozenset[UUID]]:
        """The pairs on which a person ever wrote ``distinct`` or ``cleared`` (a rule never does)."""
        verdict = ArticleDuplicateVerdict
        stmt = select(verdict.article_id, verdict.kept_article_id).where(
            verdict.project_id == project_id, verdict.verdict.in_(("distinct", "cleared"))
        )
        return {frozenset(row) for row in (await self.db.execute(stmt)).all()}

    async def has_refusing_work(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> bool:
        """Any of the given project articles has :func:`refusing_work`."""
        stmt = select(
            exists().where(
                Article.project_id == project_id,
                Article.id.in_(article_ids),
                refusing_work(Article),
            )
        )
        return bool((await self.db.execute(stmt)).scalar_one())

    async def any_answered(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> bool:
        """Any of the given project articles has a counted answer or a ruling, in any phase."""
        answered = exists().where(ARTICLE_STILL_IN_PROJECT, answered_or_ruled()).correlate(Article)
        stmt = select(
            exists().where(
                Article.project_id == project_id, any_of(Article.id, article_ids), answered
            )
        )
        return bool((await self.db.execute(stmt)).scalar_one())

    async def gained_work_since(
        self, *, project_id: UUID, article_id: UUID, since: datetime
    ) -> bool:
        """The article got a counted answer, a ruling, extraction work, an external selection or
        a study link after ``since``, and still has it."""

        def gained(
            row: type[ExtractionRun | ExtractionInstance | ExternalSelection | StudyReport],
            *where: ColumnElement[bool],
        ) -> ColumnElement[bool]:
            return exists().where(
                row.project_id == project_id,
                row.article_id == article_id,
                row.created_at > since,
                *where,
            )

        def answered(
            row: type[ScreeningDecision | ScreeningArbitration], *where: ColumnElement[bool]
        ) -> ColumnElement[bool]:
            return exists().where(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.article_id == article_id,
                row.assignment_id == ScreeningAssignment.id,
                row.created_at > since,
                *where,
            )

        stmt = select(
            or_(
                answered(ScreeningDecision, counted_answer()),
                answered(ScreeningArbitration),
                gained(ExtractionRun),
                gained(ExtractionInstance),
                gained(ExternalSelection, ACTIVE_SELECTION),
                gained(StudyReport, LIVE_REPORT_LINK),
            )
        )
        return bool((await self.db.execute(stmt)).scalar_one())

    async def removed_without_extraction_work(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> set[UUID]:
        """The given project articles that are removed duplicates with no :func:`extraction_work`."""
        stmt = select(Article.id).where(
            Article.project_id == project_id,
            Article.id.in_(article_ids),
            removed_duplicate(Article),
            ~extraction_work(Article),
        )
        return set((await self.db.execute(stmt)).scalars().all())

    async def enrolled_among(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, UUID | None]:
        """The given articles with a live title/abstract assignment, and who enrolled each."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .where(ScreeningAssignment.article_id.in_(article_ids))
            .with_only_columns(ScreeningAssignment.article_id, ScreeningAssignment.enrolled_by)
        )
        return {row.article_id: row.enrolled_by for row in (await self.db.execute(stmt)).all()}

    async def selected_among(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> set[UUID]:
        """The given project articles that are actively selected outside this review."""
        stmt = select(Article.id).where(
            Article.project_id == project_id, Article.id.in_(article_ids), _selected(Article)
        )
        return set((await self.db.execute(stmt)).scalars())

    async def add_verdict(
        self,
        *,
        project_id: UUID,
        article_id: UUID,
        kept_article_id: UUID,
        verdict: str,
        basis: str,
        decided_by: UUID | None,
        rule: str | None = None,
        rule_version: int | None = None,
        score: float | None = None,
    ) -> UUID:
        """Append one verdict row (flushed, so the next read in the batch sees it): its id.

        By a person, or by a rule whose removal is put back.
        """
        row = ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=article_id,
            kept_article_id=kept_article_id,
            verdict=verdict,
            basis=basis,
            decided_by=decided_by,
            rule=rule,
            rule_version=rule_version,
            score=score,
        )
        self.db.add(row)
        await self.db.flush()
        return row.id

    async def add_rule_verdicts(self, verdicts: Sequence[ArticleDuplicateVerdict]) -> None:
        """Append the removals of one check, in bulk (the project row is locked meanwhile)."""
        self.db.add_all(verdicts)
        await self.db.flush()

    async def stored_pairs(self, *, project_id: UUID) -> list[ArticleDuplicatePair]:
        """The pairs the last check left waiting, as found, both articles in the project.

        A ruling written since deletes none of them: the reader passes them through
        ``duplicate_rules.waiting_pairs``.
        """
        pair = ArticleDuplicatePair
        stmt = select(pair).where(
            pair.project_id == project_id,
            in_project(pair.article_id, project_id),
            in_project(pair.kept_article_id, project_id),
        )
        return list((await self.db.execute(stmt)).scalars())

    async def add_waiting(self, pair: ArticleDuplicatePair) -> None:
        """Store one more waiting pair (the project row is locked meanwhile)."""
        self.db.add(pair)
        await self.db.flush()

    async def replace_waiting(
        self, *, project_id: UUID, pairs: Sequence[ArticleDuplicatePair]
    ) -> None:
        """The project's waiting pairs become ``pairs``. The caller holds ``lock_articles``."""
        await self.db.execute(
            delete(ArticleDuplicatePair).where(ArticleDuplicatePair.project_id == project_id)
        )
        self.db.add_all(pairs)
        await self.db.flush()

    async def add_check(self, *, project_id: UUID) -> bool:
        """The project's first check, pending; False when it already has a row."""
        stmt = (
            insert(ArticleDuplicateCheck)
            .values(project_id=project_id, status="pending", requested_at=func.clock_timestamp())
            .on_conflict_do_nothing(index_elements=["project_id"])
            .returning(ArticleDuplicateCheck.project_id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None

    async def check(
        self, *, project_id: UUID, for_update: bool = False
    ) -> ArticleDuplicateCheck | None:
        """The project's check row, never a stale identity-map copy."""
        stmt = (
            select(ArticleDuplicateCheck)
            .where(ArticleDuplicateCheck.project_id == project_id)
            .execution_options(populate_existing=True)
        )
        if for_update:
            stmt = stmt.with_for_update()
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def clock(self) -> datetime:
        """The database's time now. Read it after ``check(for_update=True)``: every time of a
        check is taken under its row lock, so a request is before or after a start, never both."""
        now: datetime = (await self.db.execute(select(func.clock_timestamp()))).scalar_one()
        return now

    async def group_fields(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, dict[str, Any]]:
        """What a group shows of each of the given project articles."""
        stmt = select(
            Article.id.label("article_id"),
            Article.title,
            func.coalesce(Article.authors, []).label("authors"),
            Article.publication_year,
            Article.journal_title,
            Article.doi,
            Article.pmid,
            Article.abstract,
            Article.ingestion_source,
            has_main_pdf(Article).label("has_pdf"),
            _work(Article).label("work"),
            _selected(Article).label("selected"),
            _in_study(Article).label("in_study"),
        ).where(Article.project_id == project_id, any_of(Article.id, article_ids))
        return {row.article_id: dict(row._mapping) for row in await self._by_index(stmt)}

    async def compare_fields(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, DuplicateSide]:
        """The compare fields of the given project articles."""
        stmt = select(
            Article.id.label("article_id"),
            Article.title,
            Article.authors,
            Article.publication_year,
            Article.journal_title,
            Article.doi,
            Article.pmid,
            Article.ingestion_source,
            has_main_pdf(Article).label("has_pdf"),
            _has_abstract(Article).label("has_abstract"),
            review_work(Article).label("has_review_work"),
            refusing_work(Article).label("has_refusing_work"),
        ).where(Article.project_id == project_id, Article.id.in_(article_ids))
        sides: dict[UUID, DuplicateSide] = {}
        for row in (await self.db.execute(stmt)).mappings().all():
            sides[row["article_id"]] = DuplicateSide.model_validate(
                {**row, "authors": row["authors"] or []}
            )
        return sides
