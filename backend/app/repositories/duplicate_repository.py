"""The records the rules compare, the verdicts, waiting pairs and checks, and what a group shows.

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
    cast,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    true,
    tuple_,
)
from sqlalchemy.dialects.postgresql import JSONPATH, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.external_selection import ExternalSelection
from app.models.extraction import ExtractionRun
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionPublishedState,
    ExtractionReviewerDecision,
)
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
from app.repositories.row_lookup import by_index, looked_up
from app.repositories.screening_repository import (
    answered,
    answered_or_ruled,
    any_of,
    counted_answer,
    has_main_pdf,
    selected_elsewhere,
)
from app.schemas.duplicates import Work

# How much of a record's translated titles is read. One over the length is passed over, not cut:
# the rules match whole titles. The length is the most an imported title may have.
_TRANSLATED_TITLES = 20
_TRANSLATED_TITLE_LENGTH = 5_000


def _full_text_work(article: type[Article]) -> ColumnElement[bool]:
    """A counted answer or a ruling after title/abstract."""
    return _assignment(article, ScreeningAssignment.phase != TITLE_ABSTRACT, answered_or_ruled())


def _assignment(article: type[Article], *where: ColumnElement[bool]) -> ColumnElement[bool]:
    """The article has such a screening assignment, in its current project."""
    return looked_up(
        ScreeningAssignment.article_id == article.id,
        ScreeningAssignment.project_id == article.project_id,
        *where,
    )


def _form_answers(
    *where: ColumnElement[bool], since: datetime | None = None, proposed: bool = True
) -> ColumnElement[bool]:
    """Such a run has an answer, a value the AI proposed, or a published value (after ``since``).

    A ``system`` proposal is a copy of a published value, and work of nobody. ``proposed`` False
    leaves out what only the AI proposed.
    """

    def written(
        row: type[ExtractionReviewerDecision | ExtractionProposalRecord | ExtractionPublishedState],
        *kind: ColumnElement[bool],
    ) -> ColumnElement[bool]:
        later = () if since is None else (row.created_at > since,)
        return looked_up(row.run_id == ExtractionRun.id, *kind, *later)

    return looked_up(
        *where,
        or_(
            written(ExtractionReviewerDecision),
            written(ExtractionPublishedState),
            *(
                [
                    written(
                        ExtractionProposalRecord,
                        ExtractionProposalRecord.source != ExtractionProposalSource.SYSTEM.value,
                    )
                ]
                if proposed
                else []
            ),
        ),
    )


def _form_of(article: type[Article]) -> tuple[ColumnElement[bool], ColumnElement[bool]]:
    """The run is of the article, in its current project."""
    return (
        ExtractionRun.article_id == article.id,
        ExtractionRun.project_id.is_not_distinct_from(article.project_id),
    )


def extraction_work(article: type[Article]) -> ColumnElement[bool]:
    """Somebody answered in a form of the article (quality tools included), the AI proposed a
    value there, or one was published, in the article's current project.

    A form that was only opened, or that holds entries without an answer, is no work.
    """
    return _form_answers(*_form_of(article))


def _title_abstract_answer(article: type[Article]) -> ColumnElement[bool]:
    return _assignment(article, ScreeningAssignment.phase == TITLE_ABSTRACT, answered())


def _work(article: type[Article]) -> ColumnElement[Work | None]:
    """The most advanced work on the article, told by its kind."""
    return case(
        (extraction_work(article), "extraction"),
        (_full_text_work(article), "full_text"),
        (_title_abstract_answer(article), "title_abstract"),
        else_=None,
    )


def _in_study(article: type[Article]) -> ColumnElement[bool]:
    """A live study-report link of the article, in its current project."""
    return looked_up(
        StudyReport.article_id == article.id,
        StudyReport.project_id.is_not_distinct_from(article.project_id),
        LIVE_REPORT_LINK,
    )


def protected(article: type[Article]) -> ColumnElement[bool]:
    """A rule never removes this record, and the keep order puts it before all but ``work`` (R12).

    Any :func:`_work`, an active external selection, a live study-report link, or a
    suspected-overlap flag whatever its status, each in the article's current project.
    """
    return or_(
        _title_abstract_answer(article),
        _full_text_work(article),
        extraction_work(article),
        selected_elsewhere(article),
        _in_study(article),
        *(
            looked_up(
                side == article.id,
                StudyOverlapFlag.project_id.is_not_distinct_from(article.project_id),
            )
            for side in (StudyOverlapFlag.article_a, StudyOverlapFlag.article_b)
        ),
    )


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
    translated_titles: tuple[str, ...]
    """The title in other languages (RIS tag TT), each value whole; empty when none is known."""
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
class StoredPair:
    """One pair that the last check left waiting, as found."""

    article_id: UUID
    kept_article_id: UUID
    certain: bool
    label: str
    score: float


@dataclass(frozen=True, slots=True)
class Removal:
    """Where a removed article goes on: the one that stays, past any that was removed in turn."""

    title: str | None
    kept_article_id: UUID
    kept_title: str | None
    worked: bool


@dataclass(frozen=True, slots=True)
class PairVerdict:
    article_id: UUID
    kept_article_id: UUID
    verdict: str
    created_at: datetime


def _translated_titles(article: type[Article]) -> ColumnElement[Any]:
    """The values of the RIS tag TT, the only part of the payload that leaves the database."""
    value = func.jsonb_array_elements_text(
        func.jsonb_path_query_array(
            article.source_payload,
            cast(f"$.ris_fields.TT[0 to {_TRANSLATED_TITLES - 1}]", JSONPATH),
        )
    ).column_valued("translated_title")
    short = select(value).where(func.char_length(value) <= _TRANSLATED_TITLE_LENGTH)
    return func.array(short.scalar_subquery())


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
        _translated_titles(Article).label("translated_titles"),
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
            "translated_titles": tuple(values["translated_titles"]),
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
        async with by_index(self.db):
            rows = (await self.db.execute(stmt)).all()
        return [_source(row) for row in rows]

    async def present(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> set[UUID]:
        """Those of the given articles that are in the project, removed ones included."""
        stmt = select(Article.id).where(
            Article.project_id == project_id, any_of(Article.id, article_ids)
        )
        async with by_index(self.db):
            return set((await self.db.execute(stmt)).scalars())

    async def latest_verdicts(self, *, project_id: UUID) -> list[LatestVerdict]:
        """The latest verdict of each unordered pair whose two articles are in the project."""
        async with by_index(self.db):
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

    async def removed_into(
        self, *, project_id: UUID, article_ids: Sequence[UUID] | None = None
    ) -> dict[UUID, UUID]:
        """Each removed project article (of ``article_ids`` when given) and the one it was
        removed in favour of (the latest)."""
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
        if article_ids is not None:
            stmt = stmt.where(any_of(verdict.article_id, article_ids))
        async with by_index(self.db):
            rows = (await self.db.execute(stmt)).all()
        return {row.article_id: row.kept_article_id for row in rows}

    async def removed_by_person(self, *, project_id: UUID) -> set[UUID]:
        """The removed project articles that a person removed."""
        verdict = ArticleDuplicateVerdict
        stmt = select(verdict.article_id).where(
            verdict.project_id == project_id,
            verdict.decided_by.is_not(None),
            in_project(verdict.article_id, project_id),
            current_duplicate_verdict(verdict),
        )
        async with by_index(self.db):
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
        async with by_index(self.db, among=article_ids):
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
        async with by_index(self.db):
            return (await self.db.execute(stmt)).all()

    async def ruled_apart(self, *, project_id: UUID) -> set[frozenset[UUID]]:
        """The pairs on which a person ever wrote ``distinct`` or ``cleared`` (a rule never does)."""
        verdict = ArticleDuplicateVerdict
        stmt = select(verdict.article_id, verdict.kept_article_id).where(
            verdict.project_id == project_id, verdict.verdict.in_(("distinct", "cleared"))
        )
        return {frozenset(row) for row in (await self.db.execute(stmt)).all()}

    async def any_answered(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> bool:
        """Any of the given project articles has a counted answer or a ruling, in any phase."""
        stmt = (
            select(Article.id)
            .where(
                Article.project_id == project_id,
                any_of(Article.id, article_ids),
                _assignment(Article, answered_or_ruled()),
            )
            .limit(1)
        )
        return (await self.db.execute(stmt)).first() is not None

    async def gained_work_since(
        self, *, project_id: UUID, article_id: UUID, since: datetime
    ) -> bool:
        """The article got a counted answer, a ruling, extraction work, an external selection or
        a study link after ``since``, and still has it."""

        def gained(
            row: type[ExternalSelection | StudyReport],
            *where: ColumnElement[bool],
        ) -> ColumnElement[bool]:
            return exists().where(
                row.project_id == project_id,
                row.article_id == article_id,
                row.created_at > since,
                *where,
            )

        def answer_gained(
            row: type[ScreeningDecision | ScreeningArbitration], *where: ColumnElement[bool]
        ) -> ColumnElement[bool]:
            return looked_up(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.article_id == article_id,
                looked_up(
                    row.assignment_id == ScreeningAssignment.id, row.created_at > since, *where
                ),
            )

        stmt = select(
            or_(
                answer_gained(ScreeningDecision, counted_answer()),
                answer_gained(ScreeningArbitration),
                _form_answers(
                    ExtractionRun.project_id == project_id,
                    ExtractionRun.article_id == article_id,
                    since=since,
                ),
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
        async with by_index(self.db):
            return set((await self.db.execute(stmt)).scalars().all())

    async def with_form_answers(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> set[UUID]:
        """The given project articles that somebody answered a form of, or that have a published
        value: :func:`extraction_work` without what only the AI proposed."""
        if not article_ids:
            return set()
        stmt = select(Article.id).where(
            Article.project_id == project_id,
            any_of(Article.id, article_ids),
            _form_answers(*_form_of(Article), proposed=False),
        )
        async with by_index(self.db):
            return set((await self.db.execute(stmt)).scalars().all())

    async def removal_of(self, *, project_id: UUID, article_id: UUID) -> Removal | None:
        """Where a removed project article goes on, and whether :func:`extraction_work` stands
        on it; None for an article that is not removed."""
        passed = [article_id]
        # The article that stays may have been removed in its turn.
        while into := await self.removed_into(project_id=project_id, article_ids=passed[-1:]):
            if into[passed[-1]] in passed:
                break
            passed.append(into[passed[-1]])
        if len(passed) == 1:
            return None
        kept = passed[-1]
        shown = await self.group_fields(project_id=project_id, article_ids=[article_id, kept])
        untouched = await self.removed_without_extraction_work(
            project_id=project_id, article_ids=[article_id]
        )
        return Removal(
            title=shown[article_id]["title"] if article_id in shown else None,
            kept_article_id=kept,
            kept_title=shown[kept]["title"] if kept in shown else None,
            worked=not untouched,
        )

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

    async def stored_pairs(self, *, project_id: UUID) -> list[StoredPair]:
        """The pairs the last check left waiting, as found, both articles in the project.

        A ruling written since deletes none of them: the reader passes them through
        ``duplicate_rules.waiting_pairs``.
        """
        pair = ArticleDuplicatePair
        stmt = select(
            pair.article_id, pair.kept_article_id, pair.certain, pair.label, pair.score
        ).where(
            pair.project_id == project_id,
            in_project(pair.article_id, project_id),
            in_project(pair.kept_article_id, project_id),
        )
        async with by_index(self.db):
            return [StoredPair(*row) for row in (await self.db.execute(stmt)).all()]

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
            selected_elsewhere(Article).label("selected"),
            _in_study(Article).label("in_study"),
        ).where(Article.project_id == project_id, any_of(Article.id, article_ids))
        async with by_index(self.db):
            rows = (await self.db.execute(stmt)).all()
        return {row.article_id: dict(row._mapping) for row in rows}
