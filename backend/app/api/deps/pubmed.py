"""The dependencies of the routes that call PubMed."""

from collections.abc import AsyncIterator

from app.services.search.day_cache import DayCache, open_day_cache
from app.services.search.preview import OpenPubMed, web_pubmed_client


def pubmed_opener() -> OpenPubMed:
    """An opener, not a client: a missing ``NCBI_EMAIL`` is told only after 404 and 403."""
    return web_pubmed_client


async def day_cache() -> AsyncIterator[DayCache]:
    async with open_day_cache() as cache:
        yield cache
