"""How many records PubMed has for one concept, and for the query without it.

The role, then the strategy, are read in one session of their own, closed before the
cache, the quota and PubMed; the caller's session is not used. Each query is kept for the
day on its own. No text of a query or of a concept goes into a log or an error.
"""

from __future__ import annotations

import asyncio
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.schemas.search_strategy import BlocksStrategy, ConceptCounts, StrategyDocument
from app.services.pubmed_client import PubMedFetchError
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, ensure_can_search
from app.services.search.quotas import TERM_COUNTS, spend
from app.services.search.render.pubmed import render_concept, render_query
from app.services.search.strategy import strategy_at

_KIND = "concept"
#: The longest PubMed is asked for both queries.
_ASKING_S = 25


def _queries(document: StrategyDocument, concept_id: str) -> tuple[str, str | None]:
    """The concept alone, and the query without it when two other concepts have a term."""
    if not isinstance(document, BlocksStrategy):
        raise ValidationError("A strategy written as text has no concepts to count.")
    concept = next((found for found in document.concepts if found.id == concept_id), None)
    if concept is None:
        raise ValidationError("This strategy has no such concept.", field="concept_id")
    alone = render_concept(concept)
    if not alone:
        raise ValidationError("This concept has no term yet.", field="concept_id")
    if sum(bool(found.terms) for found in document.concepts) < 3:
        return alone, None
    others = [found for found in document.concepts if found.id != concept_id]
    return alone, render_query(document.model_copy(update={"concepts": others}))


def _kept_count(kept: str | None) -> int | None:
    """The count kept today; an unreadable value is a miss."""
    if kept is None or not (kept.isascii() and kept.isdigit()):
        return None
    return int(kept)


async def count_concept(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    strategy_version: int,
    concept_id: str,
    open_client: OpenPubMed,
    cache: DayCache,
) -> ConceptCounts:
    """Both counts of one concept of the strategy at ``strategy_version``, for a reviewer.

    After PubMed fails, or ``_ASKING_S``, it is not asked again: what is missing is null. A
    spent quota is a 429; a count already made is kept for the day.
    """
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
        document = await strategy_at(own, project_id, strategy_version)
        queries = _queries(document, concept_id)

    counts: list[int | None] = []
    asking = True
    async with open_client() as client:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _ASKING_S
        for query in queries:
            count = None
            if query is not None:
                count = _kept_count(await cache.get(_KIND, query))
                asking = asking and loop.time() < deadline
                if count is None and asking:
                    try:
                        async with asyncio.timeout_at(deadline):
                            spend(TERM_COUNTS, "term", user_id)
                            count = (await client.esearch(query, limit=0)).count
                    except (PubMedFetchError, TimeoutError):
                        asking = False
                    else:
                        await cache.put(_KIND, query, str(count))
            counts.append(count)
    alone, without = counts
    return ConceptCounts(count=alone, without=without)
