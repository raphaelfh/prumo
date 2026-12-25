"""The search strategy handler coroutines, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import search_strategies as ep
from app.core.error_handler import NotFoundError
from app.schemas.search_strategy import (
    StrategyPageRead,
    StrategyRead,
    StrategySave,
    TextStrategy,
)

_DOCUMENT = TextStrategy(version=1, mode="text", query_text="sepsis", known_articles=[], reused=[])


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


async def test_the_page_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    page = StrategyPageRead(strategy=None, concepts=[], keywords=[], can_review=True)
    member = AsyncMock(return_value=True)
    service = AsyncMock(return_value=page)
    monkeypatch.setattr(ep, "is_project_member", member)
    monkeypatch.setattr(ep, "read_page", service)

    response = await ep.read_search_strategy.__wrapped__(
        project_id=project_id, request=_request(), db="db", user_sub=user_sub
    )

    assert (response.data, response.trace_id) == (page, "t-1")
    member.assert_awaited_once_with("db", project_id, user_sub)
    service.assert_awaited_once_with("db", project_id=project_id, user_id=user_sub)


async def test_a_non_member_reads_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    service = AsyncMock()
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=False))
    monkeypatch.setattr(ep, "read_page", service)

    with pytest.raises(NotFoundError, match="Project not found"):
        await ep.read_search_strategy.__wrapped__(
            project_id=uuid4(), request=_request(), db="db", user_sub=uuid4()
        )

    service.assert_not_awaited()


async def test_a_save_is_forwarded(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    saved = StrategyRead(
        row_version=4,
        document=_DOCUMENT,
        query_text="sepsis",
        updated_at=datetime(2026, 3, 1, tzinfo=UTC),
        updated_by_name=None,
    )
    gate = AsyncMock()
    service = AsyncMock(return_value=saved)
    monkeypatch.setattr(ep, "ensure_can_search", gate)
    monkeypatch.setattr(ep, "save_strategy", service)

    response = await ep.save_search_strategy.__wrapped__(
        project_id=project_id,
        body=StrategySave(row_version=3, document=_DOCUMENT),
        request=_request(),
        db="db",
        user_sub=user_sub,
    )

    assert (response.data, response.trace_id) == (saved, "t-1")
    gate.assert_awaited_once_with("db", project_id, user_sub)
    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, row_version=3, document=_DOCUMENT
    )
