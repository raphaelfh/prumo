"""Screening persistence: assignments, decisions and rulings.

Every read takes ``project_id`` as a required keyword (an id list only narrows
it), and every assignment-to-article read requires the article to still be in the
assignment's project (see :func:`live_assignments`). The two id-keyed calls, ``get_assignment``
and ``lock_assignment``, belong to the by-id guard and run behind it;
``decisions_in_assignment`` is keyed by a guard-bound assignment and runs only
behind ``screening_review_service.owned_decisions``.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, TypeVar
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Select,
    Text,
    and_,
    any_,
    cast,
    func,
    literal,
    or_,
    select,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import QueryableAttribute, aliased
from sqlalchemy.orm.util import AliasedClass

from app.models.article import Article, ArticleFile
from app.models.external_selection import ExternalSelection
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
)
from app.repositories.article_repository import doi_match_key
from app.repositories.duplicate_predicates import article_of, removed_duplicate
from app.repositories.in_use_predicates import ACTIVE_SELECTION
from app.repositories.row_lookup import by_index, looked_up, rows_of
from app.schemas.screening import ScreeningPhase

# The article of each :func:`live_assignments` row: what a caller selects, filters and orders by.
LIVE_ARTICLE = article_of(ScreeningAssignment.article_id)


def live_assignments(project_id: UUID, phase: ScreeningPhase) -> Select[tuple[ScreeningAssignment]]:
    """The project's ``phase`` assignments whose article is still in the project
    and is not a removed duplicate.

    Members can move an article to another project through PostgREST and nothing binds an
    assignment's project_id to the article's current project, so a moved article must read as
    missing. Asked of :data:`LIVE_ARTICLE`, whose lookup keeps the read off the whole article
    list for each assignment.
    """
    return (
        select(ScreeningAssignment)
        .select_from(ScreeningAssignment)
        .join(LIVE_ARTICLE, true())
        .where(
            ScreeningAssignment.project_id == project_id,
            LIVE_ARTICLE.project_id == project_id,
            ScreeningAssignment.phase == phase,
            ~removed_duplicate(LIVE_ARTICLE),
        )
    )


_WITHDRAWN = "withdrawn"


def counted_answer(answer: type[ScreeningDecision] = ScreeningDecision) -> ColumnElement[bool]:
    """THE answer that counts: not a withdrawal, and not withdrawn by a later row."""
    withdrawal = aliased(ScreeningDecision)
    return and_(
        answer.decision != _WITHDRAWN,
        ~looked_up(
            withdrawal.assignment_id == answer.assignment_id,
            withdrawal.withdraws_id == answer.id,
        ),
    )


def answered() -> ColumnElement[bool]:
    """The assignment holds a counted answer; an EXISTS correlated to it."""
    return looked_up(ScreeningDecision.assignment_id == ScreeningAssignment.id, counted_answer())


def answered_or_ruled() -> ColumnElement[bool]:
    """The assignment holds a counted answer or a ruling; an EXISTS correlated to it."""
    return or_(answered(), looked_up(ScreeningArbitration.assignment_id == ScreeningAssignment.id))


# The answers and the rulings of the assignment they are joined to.
ANSWER = rows_of(ScreeningDecision, "assignment_id", ScreeningAssignment.id)
_RULING = rows_of(ScreeningArbitration, "assignment_id", ScreeningAssignment.id)


def has_main_pdf(article: type[Article] | AliasedClass[Article]) -> ColumnElement[bool]:
    """The article has a ``MAIN`` file (its PDF)."""
    return looked_up(ArticleFile.article_id == article.id, ArticleFile.file_role == "MAIN")


def selected_elsewhere(article: type[Article]) -> ColumnElement[bool]:
    """An active external selection of the article, in its current project."""
    return looked_up(
        ExternalSelection.article_id == article.id,
        ExternalSelection.project_id == article.project_id,
        ACTIVE_SELECTION,
    )


# THE queue order (the queue and what the AI reads next use it): md5(assignment id), a
# stable shuffle that is the same for every reviewer. Records imported later mix with the
# old ones.
QUEUE_ORDER = (func.md5(cast(ScreeningAssignment.id, Text)),)


_S = TypeVar("_S", bound=Select[Any])


def any_of(column: QueryableAttribute[UUID], ids: Sequence[UUID]) -> ColumnElement[bool]:
    """``column IN ids`` as one array parameter: PostgreSQL takes 32767 parameters a statement."""
    return column == any_(literal(list(ids), ARRAY(PG_UUID(as_uuid=True))))


def _narrowed(stmt: _S, column: QueryableAttribute[UUID], ids: Sequence[UUID] | None) -> _S:
    """Narrow a project-scoped read to ``ids``; ``None`` keeps the whole project."""
    return stmt if ids is None else stmt.where(any_of(column, ids))


@dataclass(frozen=True, slots=True)
class IdentityRow:
    """A live full-text report and the identifiers it can be matched on; nothing of its screening state."""

    article_id: UUID
    title: str
    doi_key: str | None
    pmid: str | None
    has_main: bool


@dataclass(frozen=True, slots=True)
class LastAnswer:
    """A reviewer's newest counted answer and the record it is on."""

    assignment_id: UUID
    article_id: UUID
    decision_id: UUID


@dataclass(frozen=True, slots=True)
class RecordSource:
    """One record of a phase: its article and assignment (never the abstract)."""

    article_id: UUID
    assignment_id: UUID
    title: str
    authors: list[str] | None
    publication_year: int | None
    journal_title: str | None
    pmid: str | None
    doi: str | None
    ingestion_source: str | None
    has_pdf: bool


class ScreeningRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def count_enrolled(self, *, project_id: UUID, phase: ScreeningPhase) -> int:
        live = live_assignments(project_id, phase).subquery()
        async with by_index(self.db):
            found = await self.db.execute(select(func.count()).select_from(live))
        return int(found.scalar_one())

    async def count_project_articles(self, *, project_id: UUID) -> int:
        stmt = select(func.count()).select_from(Article).where(Article.project_id == project_id)
        return int((await self.db.execute(stmt)).scalar_one())

    async def count_removed(self, *, project_id: UUID) -> int:
        """The project's articles that are removed duplicates."""
        stmt = (
            select(func.count())
            .select_from(Article)
            .where(Article.project_id == project_id, removed_duplicate(Article))
        )
        async with by_index(self.db):
            return int((await self.db.execute(stmt)).scalar_one())

    async def selected_elsewhere_ids(self, *, project_id: UUID) -> set[UUID]:
        """The articles actively selected outside prumo, for a caller that narrows them to
        live records: one gone from the project, or removed as a duplicate, may be among them."""
        stmt = select(ExternalSelection.article_id).where(
            ExternalSelection.project_id == project_id, ACTIVE_SELECTION
        )
        return set((await self.db.execute(stmt)).scalars().all())

    async def removed_among(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> set[UUID]:
        """The given project articles that are removed duplicates."""
        stmt = select(Article.id).where(
            Article.project_id == project_id,
            Article.id.in_(article_ids),
            removed_duplicate(Article),
        )
        async with by_index(self.db, among=article_ids):
            return set((await self.db.execute(stmt)).scalars().all())

    async def removed_duplicate_ids(self, *, project_id: UUID) -> list[UUID]:
        """The project's removed-duplicate article ids, by id."""
        stmt = (
            select(Article.id)
            .where(Article.project_id == project_id, removed_duplicate(Article))
            .order_by(Article.id)
        )
        async with by_index(self.db):
            return list((await self.db.execute(stmt)).scalars().all())

    async def live_article_ids(self, *, project_id: UUID) -> list[UUID]:
        """The project's article ids that are not removed duplicates, by id."""
        stmt = (
            select(Article.id)
            .where(Article.project_id == project_id, ~removed_duplicate(Article))
            .order_by(Article.id)
        )
        async with by_index(self.db):
            return list((await self.db.execute(stmt)).scalars().all())

    async def live_assignment_ids_by_article(
        self,
        *,
        project_id: UUID,
        phase: ScreeningPhase,
        assignment_ids: Sequence[UUID] | None = None,
        article_ids: Sequence[UUID] | None = None,
    ) -> dict[UUID, UUID]:
        """Article id to the id of its live ``phase`` assignment."""
        stmt = live_assignments(project_id, phase).with_only_columns(
            ScreeningAssignment.article_id, ScreeningAssignment.id
        )
        stmt = _narrowed(stmt, ScreeningAssignment.id, assignment_ids)
        stmt = _narrowed(stmt, ScreeningAssignment.article_id, article_ids)
        async with by_index(
            self.db, among=article_ids if assignment_ids is None else assignment_ids
        ):
            return dict((await self.db.execute(stmt)).tuples().all())

    async def texts_after(
        self, *, project_id: UUID, after: UUID | None, limit: int
    ) -> list[tuple[UUID, str, str | None]]:
        """The next live title/abstract records after that one, by id, with their two texts."""
        statement = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.id, LIVE_ARTICLE.title, LIVE_ARTICLE.abstract)
            .order_by(ScreeningAssignment.id)
            .limit(limit)
        )
        if after is not None:
            statement = statement.where(ScreeningAssignment.id > after)
        async with by_index(self.db):
            return list((await self.db.execute(statement)).tuples().all())

    async def assignment_id_of(
        self, *, project_id: UUID, phase: ScreeningPhase, article_id: UUID
    ) -> UUID | None:
        """The article's ``phase`` assignment in the project."""
        stmt = select(ScreeningAssignment.id).where(
            ScreeningAssignment.project_id == project_id,
            ScreeningAssignment.phase == phase,
            ScreeningAssignment.article_id == article_id,
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def answered_assignments(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, tuple[UUID, ScreeningPhase]]:
        """The given articles' assignments that hold a counted answer or a ruling, in any phase:
        assignment id to article id and phase."""
        stmt = select(
            ScreeningAssignment.id, ScreeningAssignment.article_id, ScreeningAssignment.phase
        ).where(
            ScreeningAssignment.project_id == project_id,
            any_of(ScreeningAssignment.article_id, article_ids),
            answered_or_ruled(),
        )
        async with by_index(self.db, among=article_ids):
            return {row[0]: (row[1], row[2]) for row in (await self.db.execute(stmt)).all()}

    async def answered_at_full_text(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> frozenset[UUID]:
        """THE "answered at full text" rule: those of the given articles whose full-text
        assignment holds a counted answer or a ruling."""
        found = await self.answered_assignments(project_id=project_id, article_ids=article_ids)
        return frozenset(article for article, phase in found.values() if phase == FULL_TEXT)

    async def clock(self) -> datetime:
        """The database's time now, the clock answers and choices are dated by."""
        now: datetime = (await self.db.execute(select(func.clock_timestamp()))).scalar_one()
        return now

    async def get_assignment(self, assignment_id: UUID) -> ScreeningAssignment | None:
        """The by-id guard's lookup; nothing else resolves an assignment by id alone."""
        stmt = select(ScreeningAssignment).where(ScreeningAssignment.id == assignment_id)
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def lock_assignment(self, assignment_id: UUID) -> None:
        """``FOR NO KEY UPDATE`` on a guard-bound assignment: serializes its decisions
        without blocking the KEY SHARE a decision's FK insert takes."""
        await self.lock_assignments([assignment_id])

    async def lock_assignments(self, assignment_ids: Sequence[UUID]) -> None:
        """``lock_assignment`` of each, in id order."""
        stmt = (
            select(ScreeningAssignment.id)
            .where(any_of(ScreeningAssignment.id, assignment_ids))
            .order_by(ScreeningAssignment.id)
            .with_for_update(key_share=True)
        )
        await self.db.execute(stmt)

    async def articles_of(
        self, *, project_id: UUID, assignment_ids: Sequence[UUID]
    ) -> dict[UUID, UUID]:
        """The article of each of these records of the project, removed ones too."""
        stmt = select(ScreeningAssignment.id, ScreeningAssignment.article_id).where(
            ScreeningAssignment.project_id == project_id,
            any_of(ScreeningAssignment.id, assignment_ids),
        )
        return dict((await self.db.execute(stmt)).tuples().all())

    async def live_among(self, *, project_id: UUID, article_ids: Sequence[UUID]) -> set[UUID]:
        """Those of the articles with a live title/abstract record in the project."""
        stmt = (
            live_assignments(project_id, TITLE_ABSTRACT)
            .with_only_columns(ScreeningAssignment.article_id)
            .where(any_of(ScreeningAssignment.article_id, article_ids))
        )
        async with by_index(self.db, among=article_ids):
            return set((await self.db.execute(stmt)).scalars())

    async def current_decisions(
        self,
        *,
        project_id: UUID,
        hold: timedelta,
        assignment_ids: Sequence[UUID] | None = None,
    ) -> list[tuple[ScreeningDecision, bool]]:
        """Each reviewer's latest counted answer per assignment of the project, with whether it
        is settled: ``hold`` old, or its reviewer has a later answer, withdrawn or not, on
        another assignment of the same phase."""
        cutoff = func.statement_timestamp() - hold
        stmt = (
            select(
                ANSWER,
                or_(
                    ANSWER.created_at <= cutoff,
                    ANSWER.id.in_(self._answered_past(project_id, cutoff)),
                ),
            )
            .select_from(ScreeningAssignment)
            .join(ANSWER, true())
            .where(ScreeningAssignment.project_id == project_id, counted_answer(ANSWER))
            .distinct(ANSWER.assignment_id, ANSWER.reviewer_id)
            .order_by(
                ANSWER.assignment_id,
                ANSWER.reviewer_id,
                ANSWER.created_at.desc(),
                ANSWER.id.desc(),
            )
        )
        stmt = _narrowed(stmt, ScreeningAssignment.id, assignment_ids)
        # Of one record too: ``_answered_past`` reads the whole project.
        async with by_index(self.db):
            return list((await self.db.execute(stmt)).tuples().all())

    def _answered_past(self, project_id: UUID, cutoff: ColumnElement[datetime]) -> Select[Any]:
        """The ids of answers newer than ``cutoff`` whose reviewer has since answered another
        assignment of the phase: more later answers in the phase than on the assignment.

        An answer after a recent one is recent too, so only those are read, once for the
        whole statement; a lookup per answer grows with the square of them.
        """

        def later(*partition: QueryableAttribute[Any]) -> ColumnElement[int]:
            return func.row_number().over(
                partition_by=partition,
                order_by=(ANSWER.created_at.desc(), ANSWER.id.desc()),
            )

        recent = (
            select(
                ANSWER.id,
                (
                    later(ANSWER.reviewer_id, ScreeningAssignment.phase)
                    > later(ANSWER.reviewer_id, ANSWER.assignment_id)
                ).label("answered_past"),
            )
            .select_from(ScreeningAssignment)
            .join(ANSWER, true())
            .where(
                ScreeningAssignment.project_id == project_id,
                ANSWER.decision != _WITHDRAWN,
                ANSWER.created_at > cutoff,
            )
            .subquery()
        )
        return select(recent.c.id).where(recent.c.answered_past)

    async def newest_answer(
        self, *, project_id: UUID, phase: ScreeningPhase, reviewer_id: UUID
    ) -> LastAnswer | None:
        """The reviewer's newest counted answer on a live ``phase`` assignment."""
        stmt = (
            live_assignments(project_id, phase)
            .join(ANSWER, true())
            .with_only_columns(ScreeningAssignment.id, ScreeningAssignment.article_id, ANSWER.id)
            .where(ANSWER.reviewer_id == reviewer_id, counted_answer(ANSWER))
            .order_by(ANSWER.created_at.desc(), ANSWER.id.desc())
            .limit(1)
        )
        async with by_index(self.db):
            row = (await self.db.execute(stmt)).one_or_none()
        return None if row is None else LastAnswer(*row)

    async def ever_answered(
        self, *, project_id: UUID, reviewer_id: UUID, assignment_ids: Sequence[UUID]
    ) -> set[UUID]:
        """Those of the assignments the reviewer ever answered, withdrawn answers included."""
        stmt = select(ScreeningAssignment.id).where(
            ScreeningAssignment.project_id == project_id,
            any_of(ScreeningAssignment.id, assignment_ids),
            looked_up(
                ScreeningDecision.assignment_id == ScreeningAssignment.id,
                ScreeningDecision.reviewer_id.is_not_distinct_from(reviewer_id),
                ScreeningDecision.decision != _WITHDRAWN,
            ),
        )
        async with by_index(self.db, among=assignment_ids):
            return set((await self.db.execute(stmt)).scalars().all())

    async def first_answer(
        self, *, assignment_id: UUID, reviewer_id: UUID
    ) -> ScreeningDecision | None:
        """The reviewer's first answer on this guard-bound assignment, withdrawn or not."""
        stmt = (
            select(ScreeningDecision)
            .where(
                ScreeningDecision.assignment_id == assignment_id,
                ScreeningDecision.reviewer_id == reviewer_id,
                ScreeningDecision.decision != _WITHDRAWN,
            )
            .order_by(ScreeningDecision.created_at, ScreeningDecision.id)
            .limit(1)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def withdraw_decision(
        self, assignment_id: UUID, reviewer_id: UUID, decision_id: UUID
    ) -> None:
        """One INSERT naming the answer that stops counting; no reason, note or AI flag."""
        self.db.add(
            ScreeningDecision(
                assignment_id=assignment_id,
                reviewer_id=reviewer_id,
                decision=_WITHDRAWN,
                withdraws_id=decision_id,
            )
        )
        await self.db.flush()

    async def latest_rulings(
        self, *, project_id: UUID, assignment_ids: Sequence[UUID] | None = None
    ) -> dict[UUID, ScreeningArbitration]:
        """The latest ruling per assignment of the project."""
        stmt = (
            select(_RULING)
            .select_from(ScreeningAssignment)
            .join(_RULING, true())
            .where(ScreeningAssignment.project_id == project_id)
            .distinct(_RULING.assignment_id)
            .order_by(
                _RULING.assignment_id,
                _RULING.created_at.desc(),
                _RULING.id.desc(),
            )
        )
        stmt = _narrowed(stmt, ScreeningAssignment.id, assignment_ids)
        async with by_index(self.db, among=assignment_ids):
            rows = (await self.db.execute(stmt)).scalars().all()
        return {row.assignment_id: row for row in rows}

    async def assignments_with_articles(
        self, *, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
    ) -> list[tuple[UUID, Article]]:
        """The given live assignments with their articles, in queue order."""
        stmt = (
            live_assignments(project_id, phase)
            .with_only_columns(ScreeningAssignment.id, LIVE_ARTICLE)
            .where(any_of(ScreeningAssignment.id, assignment_ids))
            .order_by(*QUEUE_ORDER)
        )
        async with by_index(self.db, among=assignment_ids):
            return [(row[0], row[1]) for row in (await self.db.execute(stmt)).all()]

    async def record_rows(self, *, project_id: UUID, phase: ScreeningPhase) -> list[RecordSource]:
        """The project's live ``phase`` records in queue order."""
        stmt = (
            live_assignments(project_id, phase)
            .order_by(*QUEUE_ORDER, LIVE_ARTICLE.created_at, LIVE_ARTICLE.id)
            .with_only_columns(
                LIVE_ARTICLE.id,
                ScreeningAssignment.id,
                LIVE_ARTICLE.title,
                LIVE_ARTICLE.authors,
                LIVE_ARTICLE.publication_year,
                LIVE_ARTICLE.journal_title,
                LIVE_ARTICLE.pmid,
                LIVE_ARTICLE.doi,
                LIVE_ARTICLE.ingestion_source,
                has_main_pdf(LIVE_ARTICLE),
            )
        )
        async with by_index(self.db):
            return [RecordSource(*row) for row in (await self.db.execute(stmt)).all()]

    async def full_text_identity_rows(
        self,
        *,
        project_id: UUID,
        assignment_ids: Sequence[UUID],
        doi_keys: Sequence[str],
        pmids: Sequence[str],
    ) -> list[IdentityRow]:
        """The listed full-text reports whose DOI (``doi_match_key``) or PMID is listed.

        ``assignment_ids`` are the live full-text assignments ``assignment_states`` returns,
        so these are the rows the full-text list shows. Oldest first, then id.
        """
        if not doi_keys and not pmids:
            return []
        doi_key = doi_match_key(LIVE_ARTICLE.doi)
        stmt = (
            live_assignments(project_id, FULL_TEXT)
            .with_only_columns(
                LIVE_ARTICLE.id,
                LIVE_ARTICLE.title,
                doi_key,
                LIVE_ARTICLE.pmid,
                has_main_pdf(LIVE_ARTICLE),
            )
            .where(
                any_of(ScreeningAssignment.id, assignment_ids),
                or_(doi_key.in_(list(doi_keys)), LIVE_ARTICLE.pmid.in_(list(pmids))),
            )
            .order_by(LIVE_ARTICLE.created_at, LIVE_ARTICLE.id)
        )
        async with by_index(self.db, among=assignment_ids):
            return [IdentityRow(*row) for row in (await self.db.execute(stmt)).all()]

    async def add_decision(
        self,
        assignment_id: UUID,
        reviewer_id: UUID,
        decision: str,
        exclusion_reason: str | None,
        rationale: str | None,
        *,
        sorting_version: int | None = None,
    ) -> ScreeningDecision:
        """One INSERT: a decision row is never updated, a change is a new row."""
        row = ScreeningDecision(
            assignment_id=assignment_id,
            reviewer_id=reviewer_id,
            decision=decision,
            exclusion_reason=exclusion_reason,
            rationale=rationale,
            sorting_version=sorting_version,
        )
        self.db.add(row)
        await self.db.flush()
        return row

    async def decisions_in_assignment(
        self, assignment_id: UUID, decision_ids: Sequence[UUID]
    ) -> list[ScreeningDecision]:
        """The given decisions that belong to ``assignment_id`` (the scope, in the WHERE clause)."""
        stmt = select(ScreeningDecision).where(
            ScreeningDecision.assignment_id == assignment_id,
            ScreeningDecision.id.in_(decision_ids),
        )
        return list((await self.db.execute(stmt)).scalars().all())

    async def add_arbitration(
        self,
        assignment_id: UUID,
        decision: str,
        exclusion_reason: str | None,
        selected_decision_id: UUID | None,
        rationale: str | None,
        decided_by: UUID,
    ) -> ScreeningArbitration:
        """One INSERT: a ruling is never updated, a re-ruling is a new row."""
        row = ScreeningArbitration(
            assignment_id=assignment_id,
            decision=decision,
            exclusion_reason=exclusion_reason,
            selected_decision_id=selected_decision_id,
            rationale=rationale,
            decided_by=decided_by,
        )
        self.db.add(row)
        await self.db.flush()
        return row

    async def count_full_text_without_main(
        self, *, project_id: UUID, assignment_ids: Sequence[UUID]
    ) -> int:
        """The listed full-text reports with no ``MAIN`` file: the "Missing PDFs" figure.

        ``assignment_ids`` as in ``full_text_identity_rows``, with the same ``has_main_pdf``
        test as the list's ``has_pdf``, so the count and the list cannot disagree.
        """
        missing = (
            live_assignments(project_id, FULL_TEXT)
            .where(any_of(ScreeningAssignment.id, assignment_ids), ~has_main_pdf(LIVE_ARTICLE))
            .subquery()
        )
        async with by_index(self.db, among=assignment_ids):
            found = await self.db.execute(select(func.count()).select_from(missing))
        return int(found.scalar_one())
