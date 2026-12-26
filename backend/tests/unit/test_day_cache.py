"""The day cache the routes and the worker build the same way."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest

from app.core.config import settings
from app.services.search import day_cache


async def test_the_opened_cache_never_waits_long_and_is_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = AsyncMock()
    redis.get.return_value = b"kept"
    built: dict[str, Any] = {}

    def from_url(url: str, **how: Any) -> Any:
        built.update(url=url, **how)
        return redis

    monkeypatch.setattr(day_cache.Redis, "from_url", from_url)

    async with day_cache.open_day_cache() as cache:
        assert await cache.get("kind", "text") == "kept"
        redis.aclose.assert_not_awaited()

    redis.aclose.assert_awaited_once()
    assert built == {
        "url": settings.REDIS_URL,
        "socket_timeout": 1,
        "socket_connect_timeout": 1,
    }
