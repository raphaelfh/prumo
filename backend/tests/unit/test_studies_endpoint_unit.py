"""Direct handler calls so the study endpoint bodies register in diff coverage."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import studies as module
from app.schemas.study import (
    OverlapFlagCreate,
    OverlapFlagRead,
    OverlapFlagStatusWrite,
    StudiesRead,
    StudyCreate,
    StudyRead,
    StudyReportWrite,
)
from app.services.article_read_service import ArticleNotFoundError
from app.services.study_service import StudyNotFoundError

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

    monkeypatch.setattr(module.study_service, name, fake)
    return seen


def _study() -> StudyRead:
    return StudyRead(
        id=uuid4(),
        label="ACME",
        created_by=uuid4(),
        created_by_name=None,
        created_at=datetime.now(UTC),
        reports=[],
        hidden_reports=0,
    )


def _body() -> StudyCreate:
    return StudyCreate(
        label="ACME", reports=[StudyReportWrite(article_id=uuid4(), justification="Same trial")]
    )


async def test_get_studies_wraps_the_read(monkeypatch: pytest.MonkeyPatch) -> None:
    read = StudiesRead(studies=[], overlap_flags=[])
    _patch(monkeypatch, "read_studies", read)
    response = await module.get_studies.__wrapped__(_REQUEST, uuid4(), _Db(), uuid4())
    assert response.data == read and response.trace_id == "t-1"


async def test_post_study_commits_and_wraps(monkeypatch: pytest.MonkeyPatch) -> None:
    study = _study()
    _patch(monkeypatch, "create_study", study)
    db = _Db()
    response = await module.post_study.__wrapped__(_REQUEST, uuid4(), _body(), db, uuid4())
    assert response.data == study and db.commits == 1


async def test_post_study_maps_a_foreign_article_to_404(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch(monkeypatch, "create_study", error=ArticleNotFoundError("x"))
    db = _Db()
    with pytest.raises(HTTPException) as caught:
        await module.post_study.__wrapped__(_REQUEST, uuid4(), _body(), db, uuid4())
    assert caught.value.status_code == 404 and db.commits == 0


async def test_post_study_report_commits_and_maps_both_misses_to_one_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    study = _study()
    item = _body().reports[0]
    _patch(monkeypatch, "link_report", study)
    db = _Db()
    response = await module.post_study_report.__wrapped__(
        _REQUEST, uuid4(), uuid4(), item, db, uuid4()
    )
    assert response.data == study and db.commits == 1
    messages = set()
    for error in (StudyNotFoundError("a"), ArticleNotFoundError("b")):
        _patch(monkeypatch, "link_report", error=error)
        with pytest.raises(HTTPException) as caught:
            await module.post_study_report.__wrapped__(
                _REQUEST, uuid4(), uuid4(), item, _Db(), uuid4()
            )
        assert caught.value.status_code == 404
        messages.add(caught.value.detail)
    assert len(messages) == 1


async def test_delete_study_report_commits_and_maps_a_miss_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    study = _study()
    _patch(monkeypatch, "reverse_report", study)
    db = _Db()
    response = await module.delete_study_report.__wrapped__(
        _REQUEST, uuid4(), uuid4(), uuid4(), db, uuid4()
    )
    assert response.data == study and db.commits == 1
    _patch(monkeypatch, "reverse_report", error=StudyNotFoundError("x"))
    with pytest.raises(HTTPException) as caught:
        await module.delete_study_report.__wrapped__(
            _REQUEST, uuid4(), uuid4(), uuid4(), _Db(), uuid4()
        )
    assert caught.value.status_code == 404


def _flag() -> OverlapFlagRead:
    return OverlapFlagRead(
        id=uuid4(),
        article_a=uuid4(),
        article_b=uuid4(),
        title_a="A",
        title_b="B",
        reason="Shared cohort",
        status="open",
        created_by=uuid4(),
        created_by_name=None,
        created_at=datetime.now(UTC),
        decided_by=None,
        decided_by_name=None,
        decided_at=None,
    )


async def test_post_overlap_flag_commits_and_maps_a_foreign_article(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    flag = _flag()
    body = OverlapFlagCreate(article_a=uuid4(), article_b=uuid4(), reason="Shared cohort")
    _patch(monkeypatch, "create_flag", flag)
    db = _Db()
    response = await module.post_overlap_flag.__wrapped__(_REQUEST, uuid4(), body, db, uuid4())
    assert response.data == flag and db.commits == 1
    _patch(monkeypatch, "create_flag", error=ArticleNotFoundError("x"))
    failing = _Db()
    with pytest.raises(HTTPException) as caught:
        await module.post_overlap_flag.__wrapped__(_REQUEST, uuid4(), body, failing, uuid4())
    assert caught.value.status_code == 404 and failing.commits == 0


async def test_patch_overlap_flag_commits_and_maps_a_miss_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    flag = _flag()
    body = OverlapFlagStatusWrite(status="dismissed")
    _patch(monkeypatch, "set_flag_status", flag)
    db = _Db()
    response = await module.patch_overlap_flag.__wrapped__(
        _REQUEST, uuid4(), uuid4(), body, db, uuid4()
    )
    assert response.data == flag and db.commits == 1
    _patch(monkeypatch, "set_flag_status", error=StudyNotFoundError("x"))
    with pytest.raises(HTTPException) as caught:
        await module.patch_overlap_flag.__wrapped__(
            _REQUEST, uuid4(), uuid4(), body, _Db(), uuid4()
        )
    assert caught.value.status_code == 404
