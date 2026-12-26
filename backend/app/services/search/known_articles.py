"""Which of the articles a person expects does the saved query find.

The role, then the strategy, are read in one session of their own, closed before the
cache, the quota and PubMed; the caller's session is not used. The whole query stands in
its own brackets before the ids are added: PubMed reads AND, OR and NOT from left to
right. No text of the query or of an article goes into a log or an error.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ExternalServiceError, ValidationError
from app.schemas.search_strategy import (
    BlocksStrategy,
    KnownArticle,
    KnownArticleRead,
    KnownArticlesRead,
    KnownArticleStatus,
    Limits,
    StrategyDocument,
)
from app.services.pubmed_client import PubMedClient, PubMedFetchError, PubMedSearch
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, ensure_can_search
from app.services.search.query_warnings import query_warnings
from app.services.search.quotas import TERM_COUNTS, spend
from app.services.search.render.pubmed import render_concept, render_query
from app.services.search.strategy import strategy_at

#: The longest one test of the articles takes: 32 calls at most.
_DEADLINE_S = 60
#: What is not closed could swallow the ids added after the query.
_UNCLOSED = {"UNBALANCED_QUOTES", "UNBALANCED_BRACKETS"}


class _PubMed:
    """PubMed for one person: every call costs one unit of their term counts."""

    def __init__(self, client: PubMedClient, user_id: UUID) -> None:
        self._client = client
        self._user_id = user_id

    async def ask(self, query: str, *, limit: int) -> PubMedSearch:
        spend(TERM_COUNTS, "term", self._user_id)
        return await self._client.esearch(query, limit=limit)

    async def among(self, pmids: Sequence[str], query: str | None = None) -> set[str]:
        """Those of ``pmids`` that ``query`` finds; without a query, those that exist.

        An answer that counts other than the ids it holds is ``PubMedFetchError``: an id
        left out of it would read as missed.
        """
        if not pmids:
            return set()
        ids = f"({' OR '.join(f'{pmid}[uid]' for pmid in pmids)})"
        found = await self.ask(f"{query} AND {ids}" if query else ids, limit=len(pmids))
        if found.count != len(found.ids):
            raise PubMedFetchError("esearch did not return every id it counted")
        return set(found.ids)


async def _pmid_of_doi(pubmed: _PubMed, doi: str, cache: DayCache) -> str | None:
    """The one record with this DOI, kept for the day; ``None``, not kept, without one."""
    text = f'"{doi}"[aid]'
    if pmid := await cache.get("doi", text):
        return pmid
    found = await pubmed.ask(text, limit=2)
    if found.count != 1 or len(found.ids) != 1 or found.skipped:
        return None
    await cache.put("doi", text, found.ids[0])
    return found.ids[0]


def _read(
    article: KnownArticle,
    pmid: str | None,
    *,
    status: KnownArticleStatus,
    missed_by: Sequence[str] = (),
    missed_by_limits: bool = False,
) -> KnownArticleRead:
    return KnownArticleRead(
        kind=article.kind,
        value=article.value,
        pmid=pmid,
        status=status,
        missed_by=list(missed_by),
        missed_by_limits=missed_by_limits,
    )


def _stored_pmid(article: KnownArticle) -> str | None:
    return article.value if article.kind == "pmid" else None


async def _test(
    pubmed: _PubMed, document: StrategyDocument, query: str, cache: DayCache
) -> list[KnownArticleRead]:
    pmids = [
        _stored_pmid(article) or await _pmid_of_doi(pubmed, article.value, cache)
        for article in document.known_articles
    ]
    ids = list(dict.fromkeys(pmid for pmid in pmids if pmid))
    in_pubmed = await pubmed.among(ids)
    existing = [pmid for pmid in ids if pmid in in_pubmed]
    matched = await pubmed.among(existing, f"({query})")
    missed = [pmid for pmid in existing if pmid not in matched]
    missed_by: dict[str, list[str]] = {pmid: [] for pmid in missed}
    limited = False
    if isinstance(document, BlocksStrategy):
        limited = document.limits != Limits()
        for concept in document.concepts:
            rendered = render_concept(concept)
            if not missed or not rendered:
                continue
            has_it = await pubmed.among(missed, rendered)
            for pmid in missed:
                if pmid not in has_it:
                    missed_by[pmid].append(concept.id)

    reads: list[KnownArticleRead] = []
    for article, known in zip(document.known_articles, pmids, strict=True):
        if known is None or known not in in_pubmed:
            reads.append(_read(article, known, status="not_in_pubmed"))
        elif known in matched:
            reads.append(_read(article, known, status="found"))
        else:
            reads.append(
                _read(
                    article,
                    known,
                    status="missed",
                    missed_by=missed_by[known],
                    missed_by_limits=limited and not missed_by[known],
                )
            )
    return reads


async def check_known_articles(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    version: int,
    open_client: OpenPubMed,
    cache: DayCache,
) -> KnownArticlesRead:
    """Test the known articles of the strategy at ``version``, for a reviewer.

    With nothing to search, or no article, nothing is asked. A PubMed that does not
    answer, or ``_DEADLINE_S``, is a 502 and no partial answer.
    """
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
        document = await strategy_at(own, project_id, version)

    query = render_query(document)
    if _UNCLOSED & {warning.code for warning in query_warnings(query)}:
        raise ValidationError("The query has a quotation mark or a bracket that is not closed.")
    checked_at = datetime.now(UTC)
    if not query or not document.known_articles:
        articles = [
            _read(article, _stored_pmid(article), status="not_tested")
            for article in document.known_articles
        ]
        return KnownArticlesRead(articles=articles, checked_at=checked_at)
    try:
        async with asyncio.timeout(_DEADLINE_S):
            async with open_client() as client:
                articles = await _test(_PubMed(client, user_id), document, query, cache)
    except (PubMedFetchError, TimeoutError):
        raise ExternalServiceError("PubMed", "did not answer.") from None
    return KnownArticlesRead(articles=articles, checked_at=checked_at)
