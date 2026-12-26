"""How many studies ClinicalTrials.gov has for each word, alone.

The role is read in a session of its own, closed before the cache, the quota and the
register; the caller's session is not used. A word counted today costs nothing. No text
of a word goes into a log or an error.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import RateLimitError
from app.schemas.register_search import RegisterWordCount
from app.services.clinicaltrials_client import RegisterFetchError
from app.services.search.day_cache import DayCache
from app.services.search.preview import ensure_can_search
from app.services.search.quotas import REGISTER_WORDS, spend
from app.services.search.register_run import OpenRegister
from app.services.search.render.clinicaltrials import phrase

_KIND = "ctgov"
#: The longest the register is asked for one batch.
_ASKING_S = 25


def _kept_count(kept: str | None) -> RegisterWordCount | None:
    """The count kept today; an unreadable value is a miss."""
    if kept is None:
        return None
    try:
        return RegisterWordCount.model_validate_json(kept)
    except ValueError:
        return None


def _uncounted(*, failed: bool = False) -> RegisterWordCount:
    return RegisterWordCount(status="failed" if failed else "not_counted", count=None)


async def count_words(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    words: Sequence[str],
    open_client: OpenRegister,
    cache: DayCache,
) -> list[RegisterWordCount]:
    """One answer per word, in the order asked, for a reviewer of the project.

    After the first failure, a spent quota or ``_ASKING_S``, the register is not asked
    again: what is left is ``not_counted``, unless it was counted today.
    """
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
    # A word that cannot be sent is refused before any of them is asked.
    texts = [phrase(word) for word in words]

    counts: list[RegisterWordCount] = []
    asking = True
    async with open_client() as client:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _ASKING_S
        for text in texts:
            if kept := _kept_count(await cache.get(_KIND, text)):
                counts.append(kept)
                continue
            asking = asking and loop.time() < deadline
            if not asking:
                counts.append(_uncounted())
                continue
            try:
                async with asyncio.timeout_at(deadline):
                    spend(REGISTER_WORDS, "register_words", user_id)
                    found = await client.count(text)
            except (RateLimitError, TimeoutError):
                asking = False
                counts.append(_uncounted())
            except RegisterFetchError:
                asking = False
                counts.append(_uncounted(failed=True))
            else:
                count = RegisterWordCount(status="counted", count=found)
                await cache.put(_KIND, text, count.model_dump_json())
                counts.append(count)
    return counts
