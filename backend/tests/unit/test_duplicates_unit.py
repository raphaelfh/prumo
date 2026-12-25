"""The duplicates endpoints: their routes, rate limits, and the handlers called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
endpoint coroutines are called here with the service patched.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.deps.security import require_project_manager
from app.api.v1.endpoints import duplicates as endpoint
from app.main import app
from app.schemas.duplicates import (
    DuplicateAnswerCreate,
    DuplicateAnswerResult,
    DuplicateCheckRead,
    DuplicateGroupsRead,
    DuplicateRemovedIdsRead,
    DuplicateRemovedRead,
    DuplicateRestoreCreate,
    DuplicateRestoreResult,
    DuplicateStatusRead,
    DuplicateUndoCreate,
    DuplicateUndoResult,
)
from app.services.article_read_service import ArticleNotFoundError
from app.services.screening_config_service import ProjectNotFoundError
from app.utils.rate_limiter import limiter

PROJECT = uuid4()
_ROUTE = "/api/v1/projects/{project_id}/duplicates"


def test_the_pair_list_and_its_verdicts_are_gone() -> None:
    paths = {getattr(r, "path", "") for r in app.routes}

    assert not paths & {_ROUTE, f"{_ROUTE}/verdicts"}


_CHECK = DuplicateCheckRead(status="never", finished_at=None, records=0, outdated=False)
ARTICLE = uuid4()


@pytest.mark.parametrize(
    ("handler", "params", "method", "called", "read", "path", "limit"),
    [
        (
            "get_duplicate_status",
            {},
            "status",
            {},
            DuplicateStatusRead(check=_CHECK, groups=0, removed=0),
            "/check",
            "120 per 1 minute",
        ),
        (
            "get_duplicate_groups",
            {"offset": 20, "limit": 5, "article": ARTICLE},
            "groups_page",
            {"offset": 20, "limit": 5, "article_id": ARTICLE},
            DuplicateGroupsRead(total=0, offset=0, groups=[]),
            "/groups",
            "60 per 1 minute",
        ),
        (
            "get_removed_duplicates",
            {"offset": 50, "limit": 10},
            "removed_page",
            {"offset": 50, "limit": 10},
            DuplicateRemovedRead(total=0, items=[]),
            "/removed",
            "60 per 1 minute",
        ),
        (
            "get_removed_duplicate_ids",
            {},
            "removed_ids",
            {},
            DuplicateRemovedIdsRead(article_ids=[]),
            "/removed/ids",
            "60 per 1 minute",
        ),
    ],
    ids=["check", "groups", "removed", "removed_ids"],
)
async def test_a_page_read_is_for_managers_and_returns_what_the_service_read(
    monkeypatch: pytest.MonkeyPatch,
    handler: str,
    params: dict[str, object],
    method: str,
    called: dict[str, object],
    read: object,
    path: str,
    limit: str,
) -> None:
    service_method = AsyncMock(return_value=read)
    service = MagicMock(**{method: service_method})
    monkeypatch.setattr(endpoint, "DuplicateReadService", MagicMock(return_value=service))
    request = SimpleNamespace(state=SimpleNamespace(trace_id="trace-4"))

    result = await getattr(endpoint, handler).__wrapped__(request, PROJECT, MagicMock(), **params)

    assert (result.ok, result.trace_id) == (True, "trace-4")
    assert result.data is read
    service_method.assert_awaited_once_with(PROJECT, **called)
    route = next(
        r for r in app.routes if getattr(r, "path", "") == _ROUTE + path and "GET" in r.methods
    )
    assert [d.dependency for d in route.dependencies] == [require_project_manager]
    limits = limiter._route_limits[f"app.api.v1.endpoints.duplicates.{handler}"]
    assert [str(item.limit) for item in limits] == [limit]


USER = uuid4()
_WRITES = [
    (
        "post_duplicate_answer",
        "answer",
        DuplicateAnswerCreate(version="v", kept_article_id=ARTICLE, same=[uuid4()], different=[]),
        lambda body: body,
        DuplicateAnswerResult(verdict_ids=[], removed=1, enrolled_kept=0, remaining=[]),
        "120 per 1 minute",
    ),
    (
        "post_duplicate_undo",
        "undo",
        DuplicateUndoCreate(verdict_ids=[ARTICLE]),
        lambda body: body.verdict_ids,
        DuplicateUndoResult(written=1),
        "60 per 1 minute",
    ),
    (
        "post_duplicate_restore",
        "restore",
        DuplicateRestoreCreate(article_id=ARTICLE),
        lambda body: body.article_id,
        DuplicateRestoreResult(verdict_id=ARTICLE),
        "60 per 1 minute",
    ),
]
_WRITE_IDS = ["answers", "undo", "restore"]


@pytest.mark.parametrize(
    ("handler", "method", "body", "sent", "result", "limit"), _WRITES, ids=_WRITE_IDS
)
async def test_a_write_commits_and_returns(
    monkeypatch: pytest.MonkeyPatch,
    handler: str,
    method: str,
    body: Any,
    sent: Callable[[Any], object],
    result: object,
    limit: str,
) -> None:
    write = AsyncMock(return_value=result)
    service = MagicMock(**{method: write})
    monkeypatch.setattr(endpoint, "DuplicateAnswerService", MagicMock(return_value=service))
    db = MagicMock(commit=AsyncMock())
    request = SimpleNamespace(state=SimpleNamespace(trace_id="trace-2"))

    response = await getattr(endpoint, handler).__wrapped__(request, PROJECT, body, db, USER)

    assert (response.ok, response.trace_id) == (True, "trace-2")
    assert response.data is result
    write.assert_awaited_once_with(PROJECT, USER, sent(body))
    db.commit.assert_awaited_once()
    limits = limiter._route_limits[f"app.api.v1.endpoints.duplicates.{handler}"]
    assert [str(item.limit) for item in limits] == [limit]


@pytest.mark.parametrize(
    "error",
    [ArticleNotFoundError("Article x not found"), ProjectNotFoundError()],
    ids=["article", "project"],
)
@pytest.mark.parametrize(("handler", "method", "body"), [w[:3] for w in _WRITES], ids=_WRITE_IDS)
async def test_a_write_maps_missing_to_404(
    monkeypatch: pytest.MonkeyPatch, handler: str, method: str, body: Any, error: Exception
) -> None:
    service = MagicMock(**{method: AsyncMock(side_effect=error)})
    monkeypatch.setattr(endpoint, "DuplicateAnswerService", MagicMock(return_value=service))
    db = MagicMock(commit=AsyncMock())
    request = SimpleNamespace(state=SimpleNamespace(trace_id=None))

    with pytest.raises(HTTPException) as raised:
        await getattr(endpoint, handler).__wrapped__(request, PROJECT, body, db, USER)

    assert raised.value.status_code == 404
    db.commit.assert_not_awaited()


def test_check_route_limit() -> None:
    limits = limiter._route_limits["app.api.v1.endpoints.duplicates.post_duplicate_check"]

    assert [str(limit.limit) for limit in limits] == ["10 per 1 minute"]


@pytest.mark.parametrize("must_kick", [True, False])
async def test_check_handler_commits_then_kicks_only_a_new_check(
    monkeypatch: pytest.MonkeyPatch, must_kick: bool
) -> None:
    order: list[str] = []
    read = DuplicateCheckRead(status="pending", finished_at=None, records=3, outdated=False)
    service = MagicMock(
        request=AsyncMock(return_value=must_kick), read=AsyncMock(return_value=read)
    )
    monkeypatch.setattr(endpoint, "DuplicateCheckService", MagicMock(return_value=service))
    kicked_on: list[int] = []

    def kick(_project_id: object) -> None:
        order.append("kick")
        kicked_on.append(threading.get_ident())

    monkeypatch.setattr(endpoint, "kick_duplicate_check", kick)
    db = MagicMock(commit=AsyncMock(side_effect=lambda: order.append("commit")))
    request = SimpleNamespace(state=SimpleNamespace(trace_id="trace-3"))

    response = await endpoint.post_duplicate_check.__wrapped__(request, PROJECT, db)

    assert response.data is read
    assert response.trace_id == "trace-3"
    assert order == (["commit", "kick"] if must_kick else ["commit"])
    service.request.assert_awaited_once_with(PROJECT)
    assert threading.get_ident() not in kicked_on  # a slow broker must not hold the event loop
