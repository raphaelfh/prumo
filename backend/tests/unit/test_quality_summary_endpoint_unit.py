"""The GET /projects/{id}/quality/summary handler coroutine, called directly."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import quality_summary
from app.schemas.quality_summary import QualitySummaryRead
from app.services.project_template_active_service import ProjectTemplateNotFoundError

_handler = quality_summary.get_quality_summary.__wrapped__
_REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


def _empty() -> QualitySummaryRead:
    return QualitySummaryRead(
        template_id=None,
        template_name=None,
        instrument=None,
        status="no_template",
        traffic_light=False,
        scope="included",
        in_scope=0,
        domains=[],
        overall_labels=[],
        rows=[],
        truncated=False,
    )


async def test_handler_returns_the_service_summary(monkeypatch: pytest.MonkeyPatch) -> None:
    patched = AsyncMock(return_value=_empty())
    monkeypatch.setattr(quality_summary.quality_summary_service, "quality_summary", patched)
    project_id, user_id, db = uuid4(), uuid4(), object()

    response = await _handler(
        request=_REQUEST,
        project_id=project_id,
        db=db,
        user_id=user_id,
        scope="all",
        template_id=None,
    )

    assert response.ok is True
    assert response.data == _empty()
    patched.assert_awaited_once_with(
        db, project_id=project_id, user_id=user_id, scope="all", template_id=None
    )


async def test_handler_maps_a_foreign_template_to_404(monkeypatch: pytest.MonkeyPatch) -> None:
    patched = AsyncMock(side_effect=ProjectTemplateNotFoundError("x"))
    monkeypatch.setattr(quality_summary.quality_summary_service, "quality_summary", patched)

    with pytest.raises(HTTPException) as caught:
        await _handler(
            request=_REQUEST,
            project_id=uuid4(),
            db=object(),
            user_id=uuid4(),
            scope="included",
            template_id=uuid4(),
        )

    assert caught.value.status_code == 404
