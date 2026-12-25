"""Screening config: pure helpers, schema bounds, and the handler coroutines called directly.

Handler lines driven through httpx ASGITransport register no coverage, so each
branch of the endpoints is called here with ``ScreeningConfigService`` patched.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.v1.endpoints import screening as endpoint
from app.schemas.screening import (
    ScreeningConfigRead,
    ScreeningEnrollRequest,
    ScreeningEnrollResult,
)
from app.services.article_read_service import ArticleNotFoundError
from app.services.screening_config_service import ProjectNotFoundError

PROJECT = uuid4()
CALLER = uuid4()

_get = endpoint.get_screening_config.__wrapped__
_enroll = endpoint.enroll_screening.__wrapped__


def _config() -> ScreeningConfigRead:
    return ScreeningConfigRead(
        reviewer_count=2,
        full_text_reviewer_count=None,
        full_text_ready=0,
        full_text_enrolled=0,
        reviewer_capable=3,
        enrolled=1,
        not_enrolled=2,
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        exclusion_reasons=[],
    )


@pytest.fixture
def service(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    instance = MagicMock()
    instance.read = AsyncMock(return_value=_config())
    instance.enroll = AsyncMock(return_value=ScreeningEnrollResult(enrolled=3, already_enrolled=0))
    monkeypatch.setattr(endpoint, "ScreeningConfigService", MagicMock(return_value=instance))
    return instance


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="trace-1"))


def test_enroll_request_rejects_empty_list_and_extra_keys() -> None:
    with pytest.raises(ValidationError):
        ScreeningEnrollRequest(article_ids=[])
    with pytest.raises(ValidationError):
        ScreeningEnrollRequest.model_validate({"unknown": 1})


async def test_get_config_handler_returns_the_config(service: MagicMock) -> None:
    result = await _get(_request(), PROJECT, AsyncMock(), CALLER)

    assert result.ok is True
    assert result.data == _config()
    assert result.trace_id == "trace-1"
    service.read.assert_awaited_once_with(PROJECT, CALLER)


async def test_enroll_handler_commits_and_returns(service: MagicMock) -> None:
    db = AsyncMock()

    result = await _enroll(_request(), PROJECT, db, ScreeningEnrollRequest(), CALLER)

    assert result.data == ScreeningEnrollResult(enrolled=3, already_enrolled=0)
    service.enroll.assert_awaited_once_with(PROJECT, CALLER, None, "title_abstract")
    db.commit.assert_awaited_once()


async def test_enroll_handler_passes_the_phase(service: MagicMock) -> None:
    await _enroll(
        _request(), PROJECT, AsyncMock(), ScreeningEnrollRequest(phase="full_text"), CALLER
    )

    service.enroll.assert_awaited_once_with(PROJECT, CALLER, None, "full_text")


def test_enroll_request_refuses_ids_at_full_text() -> None:
    with pytest.raises(ValidationError):
        ScreeningEnrollRequest(phase="full_text", article_ids=[uuid4()])
    assert ScreeningEnrollRequest(phase="full_text").article_ids is None


async def test_enroll_handler_without_a_body_enrolls_all(service: MagicMock) -> None:
    await _enroll(_request(), PROJECT, AsyncMock(), None, CALLER)

    service.enroll.assert_awaited_once_with(PROJECT, CALLER, None, "title_abstract")


async def test_enroll_handler_foreign_article_is_404(service: MagicMock) -> None:
    service.enroll.side_effect = ArticleNotFoundError("nope")
    db = AsyncMock()

    with pytest.raises(HTTPException) as exc:
        await _enroll(
            _request(), PROJECT, db, ScreeningEnrollRequest(article_ids=[uuid4()]), CALLER
        )

    assert exc.value.status_code == 404
    db.commit.assert_not_awaited()


async def test_enroll_handler_missing_project_is_404(service: MagicMock) -> None:
    service.enroll.side_effect = ProjectNotFoundError()
    db = AsyncMock()

    with pytest.raises(HTTPException) as exc:
        await _enroll(_request(), PROJECT, db, ScreeningEnrollRequest(phase="full_text"), CALLER)

    assert exc.value.status_code == 404
    db.commit.assert_not_awaited()
