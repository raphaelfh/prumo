"""The search run handler coroutines, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from datetime import date
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import search_runs as ep
from app.schemas.search_run import SearchCorrection, SearchRunRead

_ROUTES = ("correct", "withdraw")
_BODY = SearchCorrection(platform="Ovid")


async def _call(route: str, project_id: UUID, search_id: UUID, user_sub: UUID) -> Any:
    shared: dict[str, Any] = {
        "project_id": project_id,
        "search_run_id": search_id,
        "request": SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        "db": "db",
        "user_sub": user_sub,
    }
    if route == "correct":
        return await ep.correct_search_run.__wrapped__(body=_BODY, **shared)
    return await ep.withdraw_search_run.__wrapped__(**shared)


def _roles(
    monkeypatch: pytest.MonkeyPatch, *, member: bool, reviewer: bool, manager: bool = False
) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=member))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=reviewer))
    monkeypatch.setattr(ep, "is_project_manager", AsyncMock(return_value=manager))


def _service(monkeypatch: pytest.MonkeyPatch, route: str, answer: Any = None) -> AsyncMock:
    service = AsyncMock(return_value=answer)
    monkeypatch.setattr(ep, f"{route}_search", service)
    return service


@pytest.mark.parametrize("route", _ROUTES)
@pytest.mark.parametrize(("member", "status"), [(False, 404), (True, 403)])
async def test_who_is_not_a_reviewer_is_refused(
    monkeypatch: pytest.MonkeyPatch, route: str, member: bool, status: int
) -> None:
    _roles(monkeypatch, member=member, reviewer=False)
    service = _service(monkeypatch, route)

    with pytest.raises(HTTPException) as exc:
        await _call(route, uuid4(), uuid4(), uuid4())

    assert exc.value.status_code == status
    service.assert_not_awaited()


@pytest.mark.parametrize("route", _ROUTES)
@pytest.mark.parametrize("manager", [True, False])
async def test_a_reviewer_gets_the_service_answer(
    monkeypatch: pytest.MonkeyPatch, route: str, manager: bool
) -> None:
    project_id, search_id, user_sub = uuid4(), uuid4(), uuid4()
    read = SearchRunRead(
        id=search_id,
        source="embase",
        source_label=None,
        searched_on=date(2026, 3, 1),
        kind="database",
        platform=None,
        query_text=None,
        query_origin="not_recorded",
        limits_note=None,
        reported_count=None,
        created_by=user_sub,
        corrections=[],
        withdrawn_at=None,
        withdrawn_by=None,
    )
    _roles(monkeypatch, member=True, reviewer=True, manager=manager)
    service = _service(monkeypatch, route, read)

    response = await _call(route, project_id, search_id, user_sub)

    assert (response.data, response.trace_id) == (read, "t-1")
    expected: dict[str, Any] = {
        "project_id": project_id,
        "search_run_id": search_id,
        "user_id": user_sub,
        "is_manager": manager,
    }
    if route == "correct":
        expected["body"] = _BODY
    service.assert_awaited_once_with("db", **expected)
