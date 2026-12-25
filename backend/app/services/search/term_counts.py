"""How many records PubMed has for each term of a strategy, alone.

The role is read in a session of its own, closed before the cache, the quota and PubMed;
the caller's session is not used. A term counted today costs nothing. No text of a term
goes into a log or an error.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import RateLimitError
from app.schemas.search_strategy import Term, TermCount
from app.services.pubmed_client import PubMedFetchError
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, ensure_can_search
from app.services.search.quotas import TERM_COUNTS, spend
from app.services.search.render.pubmed import render_term

_KIND = "term"
#: The longest PubMed is asked for one batch.
_ASKING_S = 25


def _kept_count(kept: str | None) -> TermCount | None:
    """The count kept today; an unreadable value is a miss."""
    if kept is None:
        return None
    try:
        return TermCount.model_validate_json(kept)
    except ValueError:
        return None


def _uncounted(*, failed: bool = False) -> TermCount:
    return TermCount(status="failed" if failed else "not_counted", count=None, skipped=False)


async def count_terms(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    terms: Sequence[Term],
    open_client: OpenPubMed,
    cache: DayCache,
) -> list[TermCount]:
    """One answer per term, in the order asked, for a reviewer of the project.

    After the first failure, a spent quota or ``_ASKING_S``, PubMed is not asked again:
    what is left is ``not_counted``, unless it was counted today.
    """
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)

    counts: list[TermCount] = []
    asking = True
    async with open_client() as client:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _ASKING_S
        for term in terms:
            text = render_term(term)
            if kept := _kept_count(await cache.get(_KIND, text)):
                counts.append(kept)
                continue
            asking = asking and loop.time() < deadline
            if not asking:
                counts.append(_uncounted())
                continue
            try:
                async with asyncio.timeout_at(deadline):
                    spend(TERM_COUNTS, _KIND, user_id)
                    found = await client.esearch(text, limit=0)
            except (RateLimitError, TimeoutError):
                asking = False
                counts.append(_uncounted())
            except PubMedFetchError:
                asking = False
                counts.append(_uncounted(failed=True))
            else:
                count = TermCount(status="counted", count=found.count, skipped=bool(found.skipped))
                await cache.put(_KIND, text, count.model_dump_json())
                counts.append(count)
    return counts
