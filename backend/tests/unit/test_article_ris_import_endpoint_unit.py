"""The RIS import handler coroutines, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import article_ris_import as ep
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportRequest,
    RisImportResult,
)
from app.schemas.search_run import RisFileSeen

_handler = ep.import_ris_articles.__wrapped__


def _body() -> RisImportRequest:
    return RisImportRequest(
        records=[RisArticleRecord(title="t", ris_fields={})], first_index=1, sync_run_id=uuid4()
    )


def _call(project_id, user_sub, body=None, db=None):  # type: ignore[no-untyped-def]
    return _handler(
        project_id=project_id,
        body=body or _body(),
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        db=db or object(),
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


def _importing(monkeypatch: pytest.MonkeyPatch, result: RisImportResult) -> AsyncMock:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=True))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=True))
    service = AsyncMock(return_value=result)
    monkeypatch.setattr(ep.ArticleRisImportService, "import_batch", service)
    return service


async def test_reviewer_gets_the_service_result(monkeypatch: pytest.MonkeyPatch) -> None:
    result = RisImportResult(sync_run_id=uuid4(), created=1, skipped=0, failed=[])
    service = _importing(monkeypatch, result)
    ask = AsyncMock()
    monkeypatch.setattr(ep, "request_check_after_import", ask)
    project_id, user_sub, body, db = uuid4(), uuid4(), _body(), object()

    response = await _call(project_id, user_sub, body, db)

    assert response.data == result
    assert response.trace_id == "t-1"
    assert service.await_args.args == (project_id, user_sub, body)
    ask.assert_awaited_once_with(db, project_id)


async def test_nothing_created_asks_for_no_check(monkeypatch: pytest.MonkeyPatch) -> None:
    _importing(monkeypatch, RisImportResult(sync_run_id=uuid4(), created=0, skipped=1, failed=[]))
    ask = AsyncMock()
    monkeypatch.setattr(ep, "request_check_after_import", ask)

    await _call(uuid4(), uuid4())

    ask.assert_not_awaited()


async def test_a_check_that_cannot_be_asked_for_leaves_the_answer_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = RisImportResult(sync_run_id=uuid4(), created=1, skipped=0, failed=[])
    _importing(monkeypatch, result)
    monkeypatch.setattr(
        "app.services.duplicate_check_service.DuplicateCheckService.request",
        AsyncMock(side_effect=RuntimeError("db went away")),
    )
    db = AsyncMock()

    response = await _call(uuid4(), uuid4(), db=db)

    assert response.data == result
    db.rollback.assert_awaited_once()


def _call_seen(project_id, user_sub):  # type: ignore[no-untyped-def]
    return ep.ris_file_seen.__wrapped__(
        project_id=project_id,
        sha256="a" * 64,
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        db="db",
        user_sub=user_sub,
    )


@pytest.mark.parametrize(("member", "status"), [(False, 404), (True, 403)])
async def test_seen_is_refused_as_the_import_is(
    monkeypatch: pytest.MonkeyPatch, member: bool, status: int
) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=member))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=False))
    service = AsyncMock()
    monkeypatch.setattr(ep, "seen_file", service)

    with pytest.raises(HTTPException) as exc:
        await _call_seen(uuid4(), uuid4())

    assert exc.value.status_code == status
    service.assert_not_awaited()


async def test_a_reviewer_gets_what_is_known_of_the_file(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=True))
    monkeypatch.setattr(ep, "is_project_reviewer", AsyncMock(return_value=True))
    seen = RisFileSeen(imported_at=None, file_name="search.ris", search=None)
    service = AsyncMock(return_value=seen)
    monkeypatch.setattr(ep, "seen_file", service)
    project_id = uuid4()

    response = await _call_seen(project_id, uuid4())

    assert response.data == seen
    assert response.trace_id == "t-1"
    service.assert_awaited_once_with("db", project_id=project_id, sha256="a" * 64)
