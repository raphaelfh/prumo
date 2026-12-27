"""Answers of PubMed kept for the UTC day they were asked.

The key holds a digest of the text sent: no term, no project and no person. Without
Redis nothing is kept and the caller asks PubMed again.
"""

from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger(__name__)

_LIFETIME_S = 24 * 60 * 60
# Short: without Redis the answer is asked of PubMed again.
_CACHE_TIMEOUT_S = 1


def _utc_today() -> date:
    return datetime.now(UTC).date()


def _unavailable(exc: RedisError) -> None:
    # The type only: the error's text can hold the key and the value.
    logger.warning("search_day_cache_unavailable", error_type=type(exc).__name__)


class DayCache:
    def __init__(self, redis: Redis, *, today: Callable[[], date] = _utc_today) -> None:
        self._redis = redis
        self._today = today

    def _key(self, kind: str, text: str) -> str:
        digest = hashlib.sha256(text.encode()).hexdigest()
        return f"search:{kind}:{self._today().isoformat()}:{digest}"

    async def get(self, kind: str, text: str) -> str | None:
        try:
            value = await self._redis.get(self._key(kind, text))
        except RedisError as exc:
            _unavailable(exc)
            return None
        try:
            return value.decode() if isinstance(value, bytes) else value
        except UnicodeDecodeError:
            return None

    async def put(self, kind: str, text: str, value: str, *, lifetime_s: int = _LIFETIME_S) -> None:
        try:
            await self._redis.set(self._key(kind, text), value, ex=lifetime_s)
        except RedisError as exc:
            _unavailable(exc)


@asynccontextmanager
async def open_day_cache() -> AsyncIterator[DayCache]:
    """The cache on its own connection, closed on exit: for a route and for the worker."""
    redis = Redis.from_url(
        settings.REDIS_URL,
        socket_timeout=_CACHE_TIMEOUT_S,
        socket_connect_timeout=_CACHE_TIMEOUT_S,
    )
    try:
        yield DayCache(redis)
    finally:
        await redis.aclose()
