"""THE removal predicate (spec §8.3), in its own module so that both
``duplicate_repository`` and ``screening_repository`` import it without a cycle.

All of it is lookups, one or more for each row that is asked. Which rows are found never depends
on the statistics, but how fast does: a read of many rows runs inside ``row_lookup.by_index``,
or a table that the statistics expect a few rows in is read whole for each of them.

Imports models and ``row_lookup`` only; never import a repository here.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import ColumnElement, and_, or_, select, tuple_
from sqlalchemy.orm import InstrumentedAttribute, aliased
from sqlalchemy.orm.util import AliasedClass

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.repositories.row_lookup import looked_up


def in_project(
    article_id: ColumnElement[UUID] | InstrumentedAttribute[UUID],
    project_id: UUID | InstrumentedAttribute[UUID],
) -> ColumnElement[bool]:
    """The article a row points at is still in ``project_id``; a deleted one is in none.

    A scalar subquery on purpose, never a join or an EXISTS: Postgres turns those into joins of
    the project's articles, and with statistics that know nothing of a new project it pairs every
    article with every other. This is one lookup per row, by the primary key inside ``by_index``.

    Use it where a read lists many rows of a project that point at articles; one that also needs
    the article itself joins :func:`article_of` instead.
    """
    article = aliased(Article)
    home = select(article.project_id).where(article.id == article_id).scalar_subquery()
    return home == project_id


def article_of(article_id: ColumnElement[UUID] | InstrumentedAttribute[UUID]) -> type[Article]:
    """The article a row points at, for a read that needs its columns or ``removed_duplicate``.

    ``.join(article, true())`` it to the row's table and ask its ``project_id`` in the WHERE. A
    LATERAL with OFFSET 0 on purpose, never a join on the id: with statistics that expect one
    article in the whole table, Postgres reads the whole index once per row, and asks
    ``removed_duplicate`` of every article it finds there, before it compares the ids. This is
    one lookup per row, by the primary key inside ``by_index``, and what the WHERE asks is asked
    of that article only.

    The project stays out of the lookup: with it Postgres could take the project's index.
    """
    article = aliased(Article)
    return aliased(Article, select(article).where(article.id == article_id).offset(0).lateral())


def current_duplicate_verdict(
    verdict: type[ArticleDuplicateVerdict] | AliasedClass[ArticleDuplicateVerdict],
) -> ColumnElement[bool]:
    """``verdict`` is a ``duplicate`` row that no later row of its pair supersedes and whose
    kept article is still in the verdict's project (R5). The row-level half of
    ``removed_duplicate``; read a row's basis through it, never re-derive it.
    """
    later = aliased(ArticleDuplicateVerdict)
    same_pair = or_(
        and_(
            later.article_id == verdict.article_id,
            later.kept_article_id == verdict.kept_article_id,
        ),
        and_(
            later.article_id == verdict.kept_article_id,
            later.kept_article_id == verdict.article_id,
        ),
    )
    superseded = looked_up(
        later.project_id.is_not_distinct_from(verdict.project_id),
        same_pair,
        tuple_(later.created_at, later.id) > tuple_(verdict.created_at, verdict.id),
    )
    return and_(
        verdict.verdict == "duplicate",
        in_project(verdict.kept_article_id, verdict.project_id),
        ~superseded,
    )


def removed_duplicate(article: type[Article] | AliasedClass[Article]) -> ColumnElement[bool]:
    """The article is the removed side of its pair's latest verdict, in its current project.

    EXISTS a ``duplicate`` row with ``article_id = article.id`` and
    ``project_id = article.project_id`` that no later row of the same unordered
    pair (same project) supersedes, whose kept article is still in
    ``article.project_id`` (R5: a keeper that left revives the record). Reused
    everywhere; never re-derived.
    """
    verdict = aliased(ArticleDuplicateVerdict)
    # verdict.project_id equals article.project_id (outer WHERE); naming the
    # verdict keeps this EXISTS one correlation level deep.
    return looked_up(
        verdict.article_id == article.id,
        verdict.project_id.is_not_distinct_from(article.project_id),
        current_duplicate_verdict(verdict),
    )
