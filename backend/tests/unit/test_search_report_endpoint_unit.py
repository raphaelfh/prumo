"""The GET /projects/{id}/reporting/search handler coroutine, called directly."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import reporting_methods
from app.schemas.search_report import SearchReportRead
from app.utils.rate_limiter import limiter

_route = reporting_methods.get_search_report


async def test_handler_returns_the_report(monkeypatch: pytest.MonkeyPatch) -> None:
    report = SearchReportRead(
        title="A review",
        identified=[],
        identified_total=0,
        searches=[],
        strategy=None,
        strategy_unreadable=False,
        databases=[],
        other_methods=None,
        unpublished_studies=None,
        ai_use=[],
    )
    patched = AsyncMock(return_value=report)
    monkeypatch.setattr(reporting_methods, "search_report", patched)
    project_id, user_id, db = uuid4(), uuid4(), object()

    response = await _route.__wrapped__(
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        project_id=project_id,
        db=db,
        user_sub=user_id,
    )

    assert response.ok is True and response.data == report
    assert response.trace_id == "t-1"
    patched.assert_awaited_once_with(db, project_id=project_id, user_id=user_id)


def test_the_route_is_limited_to_60_a_minute() -> None:
    (limit,) = limiter._route_limits[f"{_route.__module__}.{_route.__name__}"]
    assert str(limit.limit) == "60 per 1 minute"
