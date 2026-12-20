"""The AI pre-screen handler coroutines, called directly (the ASGI blind spot).

Order is the contract: the service writes, the endpoint commits, THEN it kicks; a
queue that does not answer is the shared 503 and neither commits nor kicks.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import screening_ai as ep
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import (
    ScreeningAiStateRead,
    ScreeningAiVisibilityUpdate,
    ScreeningCalibrationRead,
)
from app.services.screening_config_service import ProjectNotFoundError
from app.worker.queue_health import QueueUnavailableError

_start = ep.start_screening_ai_prescreen.__wrapped__
_cancel = ep.cancel_screening_ai_run.__wrapped__
_get = ep.get_screening_ai_run.__wrapped__
_visibility = ep.set_screening_ai_visibility.__wrapped__

REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
ENGINE = LlmTarget(provider="openai", model="gpt-4o-mini")


class _World:
    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, start_error: Exception | None = None):
        self.events: list[str] = []
        self.run_id = uuid4()
        state = ScreeningAiStateRead(run=None, ai_visible=False, ai_visible_since=None)
        service = MagicMock()
        service.start = AsyncMock(
            side_effect=start_error, return_value=SimpleNamespace(run_id=self.run_id)
        )
        service.cancel = AsyncMock(return_value=state)
        service.state = AsyncMock(return_value=state)
        monkeypatch.setattr(ep, "ScreeningAiRunService", lambda _db: service)
        config = MagicMock()
        config.set_ai_visible = AsyncMock(
            side_effect=lambda *_a: self.events.append("set"), return_value=None
        )
        monkeypatch.setattr(ep, "ScreeningConfigService", lambda _db: config)
        self.config = config
        monkeypatch.setattr(ep.screening_ai_tasks, "kick_screening_ai_run", self._kick)
        gate = AsyncMock(return_value=ENGINE)
        monkeypatch.setattr(ep, "assert_ai_kickoff", gate)
        self.gate = gate
        self.service = service
        self.state = state
        self.db = MagicMock()
        self.db.commit = AsyncMock(side_effect=lambda: self.events.append("commit"))

    def _kick(self, run_id: object) -> None:
        self.events.append(f"kick:{run_id}")


async def test_start_commits_then_kicks_and_gates_on_the_manager_role(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World(monkeypatch)
    project_id, user = uuid4(), uuid4()

    response = await _start(request=REQUEST, project_id=project_id, db=world.db, user_sub=user)

    assert response.ok is True
    assert world.events == ["commit", f"kick:{world.run_id}"]
    kwargs = world.gate.await_args.kwargs
    assert kwargs["role"] == "manager" and kwargs["project_id"] == project_id


async def test_start_with_the_queue_down_is_the_shared_503_without_commit_or_kick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _World(monkeypatch, start_error=QueueUnavailableError())

    response = await _start(request=REQUEST, project_id=uuid4(), db=world.db, user_sub=uuid4())

    assert response.status_code == 503
    assert b"SERVICE_UNAVAILABLE" in response.body
    assert world.events == []


async def test_cancel_commits_and_returns_the_state(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _World(monkeypatch)

    response = await _cancel(request=REQUEST, project_id=uuid4(), db=world.db, user_sub=uuid4())

    assert response.data == world.state
    assert world.events == ["commit"]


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
    report = ScreeningCalibrationRead(prefix_size=None, prefix_by_enrollment=None, keys=[])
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
