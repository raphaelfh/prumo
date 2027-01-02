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
from app.schemas.search_run import (
    SearchCorrection,
    SearchListRead,
    SearchLog,
    SearchRunRead,
)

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


def _read(search_id: UUID, user_sub: UUID) -> SearchRunRead:
    return SearchRunRead(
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


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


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
    read = _read(search_id, user_sub)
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


@pytest.mark.parametrize(("reviewer", "manager"), [(True, True), (True, False), (False, False)])
async def test_the_list_is_told_what_the_member_may_do(
    monkeypatch: pytest.MonkeyPatch, reviewer: bool, manager: bool
) -> None:
    project_id, user_sub = uuid4(), uuid4()
    read = SearchListRead(
        searches=[],
        can_review=reviewer,
        compared_with="protocol",
        unnamed_files=[],
        unnamed_records=0,
    )
    _roles(monkeypatch, member=True, reviewer=reviewer, manager=manager)
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "list_searches", service)

    response = await ep.list_search_runs.__wrapped__(
        project_id=project_id, request=_request(), db="db", user_sub=user_sub
    )

    assert (response.data, response.trace_id) == (read, "t-1")
    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, can_review=reviewer, is_manager=manager
    )


async def test_a_non_member_is_not_listed_anything(monkeypatch: pytest.MonkeyPatch) -> None:
    _roles(monkeypatch, member=False, reviewer=False)
    service = AsyncMock()
    monkeypatch.setattr(ep, "list_searches", service)

    with pytest.raises(HTTPException) as exc:
        await ep.list_search_runs.__wrapped__(
            project_id=uuid4(), request=_request(), db="db", user_sub=uuid4()
        )

    assert exc.value.status_code == 404
    service.assert_not_awaited()


_LOG = SearchLog(source="embase", searched_on=date(2026, 3, 1), reported_count=0)


async def _log(project_id: UUID, user_sub: UUID) -> Any:
    return await ep.log_search_run.__wrapped__(
        project_id=project_id, body=_LOG, request=_request(), db="db", user_sub=user_sub
    )


async def test_a_reviewer_logs_a_search(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    read = _read(uuid4(), user_sub)
    _roles(monkeypatch, member=True, reviewer=True)
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "log_search", service)

    response = await _log(project_id, user_sub)

    assert (response.data, response.trace_id) == (read, "t-1")
    service.assert_awaited_once_with("db", project_id=project_id, user_id=user_sub, body=_LOG)


@pytest.mark.parametrize(("member", "status"), [(False, 404), (True, 403)])
async def test_who_may_not_log(monkeypatch: pytest.MonkeyPatch, member: bool, status: int) -> None:
    _roles(monkeypatch, member=member, reviewer=False)
    service = AsyncMock()
    monkeypatch.setattr(ep, "log_search", service)

    with pytest.raises(HTTPException) as exc:
        await _log(uuid4(), uuid4())

    assert exc.value.status_code == status
    service.assert_not_awaited()
