"""The handlers a page from before the AI match still calls, directly (the ASGI blind spot)."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import screening_ai as ep
from app.schemas.screening_ai import ScreeningAiStateRead, ScreeningCalibrationRead

REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


async def test_get_returns_the_state(monkeypatch: pytest.MonkeyPatch) -> None:
    state = ScreeningAiStateRead(run=None, ai_visible=False, ai_visible_since=None)
    monkeypatch.setattr(ep, "earlier_run", AsyncMock(return_value=state))

    response = await ep.get_screening_ai_run.__wrapped__(
        request=REQUEST, project_id=uuid4(), db=MagicMock(), _user_sub=uuid4()
    )

    assert response.data == state


async def test_calibration_is_the_same_empty_reply_for_every_project() -> None:
    response = await ep.get_screening_calibration.__wrapped__(request=REQUEST, _user_sub=uuid4())

    assert response.data == ScreeningCalibrationRead(prefix_size=None, keys=[])
