"""The handlers a page from before the AI match still calls, directly (the ASGI blind spot)."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import screening_ai as ep
from app.schemas.screening_ai import (
    ScreeningAiStateRead,
    ScreeningAiVisibilityUpdate,
    ScreeningCalibrationRead,
)
from app.services.screening_config_service import ProjectNotFoundError

_get = ep.get_screening_ai_run.__wrapped__
_visibility = ep.set_screening_ai_visibility.__wrapped__

REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


class _World:
    def __init__(self, monkeypatch: pytest.MonkeyPatch):
        self.events: list[str] = []
        self.state = ScreeningAiStateRead(run=None, ai_visible=False, ai_visible_since=None)
        self.read = AsyncMock(return_value=self.state)
        monkeypatch.setattr(ep, "earlier_run", self.read)
        config = MagicMock()
        config.set_ai_visible = AsyncMock(
            side_effect=lambda *_a: self.events.append("set"), return_value=None
        )
        monkeypatch.setattr(ep, "ScreeningConfigService", lambda _db: config)
        self.config = config
        self.db = MagicMock()
        self.db.commit = AsyncMock(side_effect=lambda: self.events.append("commit"))


async def test_get_returns_the_state(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World(monkeypatch)

    response = await _get(request=REQUEST, project_id=uuid4(), db=world.db, _user_sub=uuid4())

    assert response.data == world.state


async def test_visibility_writes_commits_then_reads_the_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World(monkeypatch)
    project_id = uuid4()

    response = await _visibility(
        request=REQUEST,
        project_id=project_id,
        body=ScreeningAiVisibilityUpdate(ai_visible=True),
        db=world.db,
        user_sub=uuid4(),
    )

    assert response.data == world.state
    assert world.events == ["set", "commit"]
    world.config.set_ai_visible.assert_awaited_once_with(project_id, True)
    world.read.assert_awaited_once_with(world.db, project_id, ai_visible=True)


async def test_visibility_on_a_missing_project_is_a_404(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World(monkeypatch)
    world.config.set_ai_visible.side_effect = ProjectNotFoundError
    with pytest.raises(HTTPException) as caught:
        await _visibility(
            request=REQUEST,
            project_id=uuid4(),
            body=ScreeningAiVisibilityUpdate(ai_visible=True),
            db=world.db,
            user_sub=uuid4(),
        )
    assert caught.value.status_code == 404
    assert world.events == []


@pytest.mark.parametrize("manager", [True, False])
async def test_calibration_passes_the_manager_flag_to_the_service(
    monkeypatch: pytest.MonkeyPatch, manager: bool
) -> None:
    report = ScreeningCalibrationRead(prefix_size=None, keys=[])
    service = MagicMock()
    service.read = AsyncMock(return_value=report)
    monkeypatch.setattr(ep, "ScreeningCalibrationService", lambda _db: service)
    monkeypatch.setattr(ep, "is_project_manager", AsyncMock(return_value=manager))
    project_id = uuid4()

    response = await ep.get_screening_calibration.__wrapped__(
        request=REQUEST, project_id=project_id, db=MagicMock(), user_sub=uuid4()
    )

    assert response.data == report
    service.read.assert_awaited_once_with(project_id, is_manager=manager)
