"""Direct handler call so the endpoint body registers in diff coverage."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from app.api.v1.endpoints import article_scope as module
from app.schemas.article_scope import ArticleScopeRead

_handler = module.get_article_scope.__wrapped__  # without @limiter.limit


async def test_handler_wraps_the_resolution_in_the_envelope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_id = uuid4()
    read = ArticleScopeRead(
        scope="all",
        ids=[uuid4()],
        count=1,
        screening="configured",
        awaiting_full_text=0,
        external_selected=0,
    )
    seen: dict[str, Any] = {}

    async def fake_resolve(_db: object, pid: object, scope: object) -> ArticleScopeRead:
        seen.update(pid=pid, scope=scope)
        return read

    monkeypatch.setattr(module, "resolve_scope", fake_resolve)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
    response = await _handler(request, project_id, object(), uuid4(), "all")
    assert response.data == read and response.trace_id == "t-1"
    assert seen == {"pid": project_id, "scope": "all"}
