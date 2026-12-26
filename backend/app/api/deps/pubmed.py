"""The dependencies of the routes that call PubMed."""

from collections.abc import AsyncIterator

from redis.asyncio import Redis

from app.core.config import settings
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, web_pubmed_client

# Short: without Redis the answer is asked of PubMed again.
_CACHE_TIMEOUT_S = 1


def pubmed_opener() -> OpenPubMed:
    """An opener, not a client: a missing ``NCBI_EMAIL`` is told only after 404 and 403."""
    return web_pubmed_client


async def day_cache() -> AsyncIterator[DayCache]:
    redis = Redis.from_url(
        settings.REDIS_URL,
        socket_timeout=_CACHE_TIMEOUT_S,
        socket_connect_timeout=_CACHE_TIMEOUT_S,
    )
    try:
        yield DayCache(redis)
    finally:
        await redis.aclose()
