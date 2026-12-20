"""The POST /projects/{id}/articles/match-files handler coroutine, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import article_file_match as ep
from app.schemas.article_file_match import FileMatchItem, MatchFilesRequest, MatchFilesResult

_handler = ep.match_article_files.__wrapped__


def _call(project_id, user_sub):  # type: ignore[no-untyped-def]
    return _handler(
        project_id=project_id,
        body=MatchFilesRequest(files=[FileMatchItem(filename="a.pdf", doi="10.1/a")]),
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        db=object(),
        user_sub=user_sub,
    )


async def test_non_member_is_404(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=False))

    with pytest.raises(HTTPException) as exc:
        await _call(uuid4(), uuid4())

    assert exc.value.status_code == 404


async def test_non_reviewer_is_403(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=True))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=False))

    with pytest.raises(HTTPException) as exc:
        await _call(uuid4(), uuid4())

    assert exc.value.status_code == 403


async def test_reviewer_gets_the_service_result(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=True))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=True))
    result = MatchFilesResult(results=[])
    service = AsyncMock(return_value=result)
    monkeypatch.setattr(ep.ArticleFileMatchService, "match", service)
    project_id = uuid4()

    response = await _call(project_id, uuid4())

    assert response.data == result
    assert response.trace_id == "t-1"
    assert service.await_args.args[0] == project_id
