"""The Celery task of the protocol draft: what leaves it, its limits and its enqueue."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from logfire.testing import CaptureLogfire
from structlog.testing import capture_logs

from app.llm import provider
from app.repositories.protocol_draft_repository import CLAIM_MARGIN_SECONDS
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials, protocol_draft_runner
from app.services.llm_connection_service import KeyScope
from app.worker import _model, _session
from app.worker.celery_app import celery_app
from app.worker.tasks import protocol_draft_tasks as tasks

_MARKER = "PASTED-MARKER-7f3a"


@pytest.fixture
def no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    @asynccontextmanager
    async def nothing(*_args: Any) -> Any:
        yield MagicMock()

    monkeypatch.setattr(_session, "worker_engine", nothing)
    monkeypatch.setattr(_session, "worker_session", nothing)


@pytest.mark.usefixtures("no_database")
def test_the_task_runs_its_draft(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[UUID] = []

    async def run(_db: Any, draft_id: UUID, **_seams: Any) -> None:
        ran.append(draft_id)

    monkeypatch.setattr(protocol_draft_runner, "run_protocol_draft", run)
    draft_id = uuid4()

    result = tasks.run_protocol_draft_task.apply(args=[str(draft_id)])

    assert (result.state, ran) == ("SUCCESS", [draft_id])


@pytest.mark.usefixtures("no_database")
def test_the_task_swallows_every_error_and_logs_only_its_type(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capfire: CaptureLogfire,
) -> None:
    async def broken(*_args: Any, **_seams: Any) -> None:
        try:
            raise ValueError(f"cause {_MARKER}")
        except ValueError as cause:
            raise RuntimeError(f"error {_MARKER}") from cause

    monkeypatch.setattr(protocol_draft_runner, "run_protocol_draft", broken)
    draft_id = str(uuid4())

    with capture_logs() as logs:
        result = tasks.run_protocol_draft_task.apply(args=[draft_id])

    assert (result.state, result.result, result.traceback) == ("SUCCESS", None, None)
    (event,) = [entry for entry in logs if entry["log_level"] == "error"]
    assert event == {
        "event": "protocol_draft.task_failed",
        "log_level": "error",
        "draft_id": draft_id,
        "error_type": "RuntimeError",
    }
    assert _MARKER not in repr(logs) + caplog.text
    assert _MARKER not in repr(capfire.exporter.exported_spans_as_dict())


def test_the_task_limit_is_above_the_run_and_below_redelivery() -> None:
    task = tasks.run_protocol_draft_task
    run = protocol_draft_runner.RUN_SECONDS
    window = celery_app.conf.broker_transport_options["visibility_timeout"]
    assert (run, task.time_limit, run + CLAIM_MARGIN_SECONDS, window) == (300, 325, 330, 3600)
    assert task.max_retries == 0


def test_a_worker_lost_before_the_claim_gets_its_message_again() -> None:
    """Acknowledged late: the claim, not the broker, makes the run happen once."""
    task = tasks.run_protocol_draft_task
    assert (task.acks_late, task.reject_on_worker_lost) == (True, True)


async def test_model_for_resolves_the_key_and_reports_its_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: dict[str, Any] = {}
    credentials = engine_credentials.EngineCredentials(
        api_key="k",
        key_scope=KeyScope.USER_BYOK,
        base_url="https://host",
        connection_id="c",
        output_mode="tool",
    )

    async def resolve(db: Any, **who: Any) -> Any:
        asked["resolve"] = (db, who)
        return credentials

    def build(*names: str, **how: Any) -> str:
        asked["build"] = (names, how)
        return "model"

    monkeypatch.setattr(engine_credentials, "resolve_engine_credentials", resolve)
    monkeypatch.setattr(provider, "build_model", build)
    db, user_id, project_id = MagicMock(), uuid4(), uuid4()
    target = LlmTarget(provider="openai", model="gpt-test")

    built = await _model.model_for(db)(target, user_id=user_id, project_id=project_id)

    assert built == ("model", "user_byok")
    assert asked["resolve"] == (
        db,
        {
            "user_id": user_id,
            "project_id": project_id,
            "engine": target,
            "allow_global_key": True,
        },
    )
    assert asked["build"] == (
        ("openai", "gpt-test"),
        {
            "api_key": "k",
            "base_url": "https://host",
            "output_mode": "tool",
            "allow_global_key": True,
        },
    )


async def test_model_for_can_refuse_the_deployment_key(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: dict[str, bool] = {}
    credentials = engine_credentials.EngineCredentials(
        api_key="k",
        key_scope=KeyScope.USER_BYOK,
        base_url=None,
        connection_id=None,
        output_mode=None,
    )

    async def resolve(_db: Any, **who: Any) -> Any:
        asked["resolve"] = who["allow_global_key"]
        return credentials

    def build(*_names: str, **how: Any) -> str:
        asked["build"] = how["allow_global_key"]
        return "model"

    monkeypatch.setattr(engine_credentials, "resolve_engine_credentials", resolve)
    monkeypatch.setattr(provider, "build_model", build)
    target = LlmTarget(provider="openai", model="gpt-test")

    seam = _model.model_for(MagicMock(), allow_global_key=False)
    await seam(target, user_id=uuid4(), project_id=uuid4())

    assert asked == {"resolve": False, "build": False}


async def test_a_kick_queues_only_the_draft_id(monkeypatch: pytest.MonkeyPatch) -> None:
    publish = AsyncMock()
    monkeypatch.setattr(tasks, "publish", publish)
    draft_id = uuid4()

    assert await tasks.kick_protocol_draft(draft_id) is True
    publish.assert_awaited_once_with(tasks.run_protocol_draft_task, (str(draft_id),))


async def test_a_failed_enqueue_answers_false(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tasks, "publish", AsyncMock(side_effect=ConnectionError("redis")))

    with capture_logs() as logs:
        assert await tasks.kick_protocol_draft(uuid4()) is False

    assert [(e["event"], e["error_type"]) for e in logs] == [
        ("protocol_draft.enqueue_failed", "ConnectionError")
    ]
