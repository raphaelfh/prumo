"""Direct handler calls so the endpoint bodies register in diff coverage."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import external_selection as module
from app.schemas.external_selection import (
    ExternalPreviewRead,
    ExternalPreviewRequest,
    ExternalSelectionRead,
    ExternalSelectionRemove,
    ExternalSelectionResult,
    ExternalSelectionWrite,
)
from app.services.article_read_service import ArticleNotFoundError

_REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


class _Db:
    def __init__(self) -> None:
        self.commits = 0

    async def commit(self) -> None:
        self.commits += 1


def _patch(
    monkeypatch: pytest.MonkeyPatch, name: str, result: Any = None, error: Exception | None = None
) -> dict[str, Any]:
    seen: dict[str, Any] = {}

    async def fake(*args: Any, **kwargs: Any) -> Any:
        seen["args"], seen["kwargs"] = args, kwargs
        if error is not None:
            raise error
        return result

    monkeypatch.setattr(module.service, name, fake)
    return seen


async def test_get_asks_for_the_overlap_only_for_a_manager(monkeypatch: pytest.MonkeyPatch) -> None:
    read = ExternalSelectionRead(items=[], count=0, overlap_count=None)
    seen = _patch(monkeypatch, "read", read)
    handler = module.get_external_selection.__wrapped__
    for manager in (True, False):
        caller = module._Caller(uuid4(), manager)
        response = await handler(_REQUEST, uuid4(), _Db(), caller)
        assert response.data == read and response.trace_id == "t-1"
        assert seen["kwargs"] == {"include_overlap": manager}


async def test_member_refuses_a_non_member_with_404(monkeypatch: pytest.MonkeyPatch) -> None:
    async def not_member(*_a: Any) -> bool:
        return False

    monkeypatch.setattr(module, "is_project_member", not_member)
    with pytest.raises(HTTPException) as caught:
        await module._member(uuid4(), object(), uuid4())  # type: ignore[arg-type]
    assert caught.value.status_code == 404


async def test_manager_refuses_a_non_manager_member_with_403() -> None:
    with pytest.raises(HTTPException) as caught:
        await module._manager(module._Caller(uuid4(), False))
    assert caught.value.status_code == 403
    assert await module._manager(module._Caller(uuid4(), True)) is not None


async def test_preview_wraps_and_maps_a_foreign_article_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    read = ExternalPreviewRead(items=[], entering=0, overlapping=0, already_selected=0, refused=0)
    _patch(monkeypatch, "preview", read)
    body = ExternalPreviewRequest(article_ids=[uuid4()])
    handler = module.preview_external_selection.__wrapped__
    assert (await handler(_REQUEST, uuid4(), body, _Db(), uuid4())).data == read
    _patch(monkeypatch, "preview", error=ArticleNotFoundError("x"))
    with pytest.raises(HTTPException) as caught:
        await handler(_REQUEST, uuid4(), body, _Db(), uuid4())
    assert caught.value.status_code == 404


async def test_put_commits_on_success_and_maps_a_foreign_article_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = ExternalSelectionResult(selected=1, already_selected=0, overlapping=0, skipped=[])
    _patch(monkeypatch, "select_articles", result)
    body = ExternalSelectionWrite(article_ids=[uuid4()], source="Hand search")
    handler = module.put_external_selection.__wrapped__
    db = _Db()
    assert (await handler(_REQUEST, uuid4(), body, db, uuid4())).data == result
    assert db.commits == 1
    _patch(monkeypatch, "select_articles", error=ArticleNotFoundError("x"))
    with pytest.raises(HTTPException) as caught:
        await handler(_REQUEST, uuid4(), body, db, uuid4())
    assert caught.value.status_code == 404 and db.commits == 1


async def test_delete_commits_the_removed_count_and_maps_a_missing_selection_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen = _patch(monkeypatch, "remove", 2)
    handler = module.delete_external_selection.__wrapped__
    ids, db = [uuid4(), uuid4()], _Db()
    body = ExternalSelectionRemove(article_ids=ids)
    response = await handler(_REQUEST, uuid4(), body, db, uuid4())
    assert response.data.removed == 2 and db.commits == 1
    assert seen["args"][2] == ids
    _patch(monkeypatch, "remove", error=module.service.ExternalSelectionNotFoundError("x"))
    with pytest.raises(HTTPException) as caught:
        await handler(_REQUEST, uuid4(), body, db, uuid4())
    assert caught.value.status_code == 404 and db.commits == 1
