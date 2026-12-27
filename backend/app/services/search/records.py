"""Ten records of a query, by PubMed's relevance or in a fixed random order.

Read-only. The role is read in a session of its own, closed before the quota, the cache and
PubMed; the caller's session is not used. ``best`` stores nothing. ``random`` keeps the ids
of the query for an hour, compressed, under a digest of its text. No text of a query, a
title or an abstract goes into a log or an error.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import zlib
from typing import Literal
from uuid import UUID
from xml.etree import ElementTree as ET

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, ExternalServiceError
from app.core.logging import get_logger
from app.schemas.common import ApiErrorCode
from app.schemas.pubmed_search import PubmedRecord, PubmedRecordsRead
from app.services.article_source_normalization import normalize_pubmed_record
from app.services.pubmed_client import MAX_SEARCH_RECORDS, PubMedClient, PubMedFetchError
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, ensure_can_search
from app.services.search.quotas import RECORDS, spend

logger = get_logger(__name__)

PAGE_SIZE = 10
#: The longest a person waits for both calls to PubMed together.
_DEADLINE_S = 40.0
_LIST_LIFETIME_S = 3600
_KIND = "random_ids"


class RandomTooLargeError(AppError):
    """PubMed cannot list every record of the query, so none can be drawn at random."""

    def __init__(self, count: int) -> None:
        super().__init__(
            code=ApiErrorCode.RANDOM_TOO_LARGE.value,
            message=f"PubMed lists only the first {MAX_SEARCH_RECORDS:,} records of a search.",
            status_code=422,
            details={"count": count, "limit": MAX_SEARCH_RECORDS},
        )


def _pack(count: int, ids: list[str]) -> str:
    value = json.dumps({"count": count, "ids": ids}).encode()
    return base64.b64encode(zlib.compress(value)).decode()


def _unpack(kept: str | None) -> tuple[int, list[str]] | None:
    """The list kept this hour; an unreadable value, or one of another shape, is a miss."""
    if kept is None:
        return None
    try:
        value = json.loads(zlib.decompress(base64.b64decode(kept, validate=True)))
        count, ids = value["count"], value["ids"]
    except (ValueError, KeyError, TypeError, zlib.error):
        return None
    if not isinstance(count, int) or not isinstance(ids, list):
        return None
    if not all(isinstance(pmid, str) for pmid in ids):
        return None
    if len(ids) != (count if count <= MAX_SEARCH_RECORDS else 0):
        return None
    return count, ids


async def _random_list(client: PubMedClient, query: str, cache: DayCache) -> tuple[int, list[str]]:
    """The count and every id of the query, in its random order; no id above the limit."""
    kept = _unpack(await cache.get(_KIND, query))
    if kept is not None:
        return kept
    found = await client.esearch(query, limit=MAX_SEARCH_RECORDS)
    ids: list[str] = []
    if found.count <= MAX_SEARCH_RECORDS:
        ids = sorted(
            set(found.ids),
            key=lambda pmid: hashlib.sha256(f"{query}\0{pmid}".encode()).digest(),
        )
        if len(ids) != found.count:
            raise PubMedFetchError("esearch did not list every record it counts")
    await cache.put(_KIND, query, _pack(found.count, ids), lifetime_s=_LIST_LIFETIME_S)
    return found.count, ids


async def _page_ids(
    client: PubMedClient, query: str, order: Literal["best", "random"], page: int, cache: DayCache
) -> tuple[int, list[str]]:
    start = page * PAGE_SIZE
    if order == "best":
        found = await client.esearch(query, limit=PAGE_SIZE, start=start, sort="relevance")
        # Each record once, as the screen tells them apart by their id.
        ids = list(dict.fromkeys(found.ids[:PAGE_SIZE]))
        # A page that is only short is shown as it is.
        if not ids and found.count > start:
            raise PubMedFetchError("esearch listed no record of those it counts")
        return found.count, ids
    count, ids = await _random_list(client, query, cache)
    if count > MAX_SEARCH_RECORDS:
        raise RandomTooLargeError(count)
    return count, ids[start : start + PAGE_SIZE]


def _read(record: ET.Element | None) -> PubmedRecord | None:
    """The record, or ``None`` when PubMed sent none (a book) or it cannot be read."""
    if record is None:
        return None
    try:
        fields = normalize_pubmed_record(record=record).article_fields
        return PubmedRecord(
            pmid=fields["pmid"],
            title=fields["title"],
            journal=fields["journal_title"],
            year=fields["publication_year"],
            abstract=fields["abstract"],
            mesh=fields["mesh_terms"] or [],
            doi=fields["doi"],
        )
    except Exception as exc:
        # The type only: the error and its traceback can hold the record's text.
        logger.warning("pubmed_record_unreadable", error_type=type(exc).__name__)
        return None


async def read_records(
    db: AsyncSession,
    query: str,
    order: Literal["best", "random"],
    page: int,
    *,
    project_id: UUID,
    user_id: UUID,
    open_client: OpenPubMed,
    cache: DayCache,
) -> PubmedRecordsRead:
    """The ``page``-th ten records of the query, for a reviewer of the project.

    A page past the end is empty. Spends one unit of the person's quota, whatever is kept.
    """
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
    async with open_client() as client:
        spend(RECORDS, "records", user_id)
        try:
            async with asyncio.timeout(_DEADLINE_S):
                count, ids = await _page_ids(client, query, order, page, cache)
                fetched = await client.efetch(ids) if ids else {}
        except (PubMedFetchError, TimeoutError):
            raise ExternalServiceError("PubMed", "did not answer.") from None
    records = [record for pmid in ids if (record := _read(fetched.get(pmid))) is not None]
    return PubmedRecordsRead(count=count, records=records, not_shown=len(ids) - len(records))
