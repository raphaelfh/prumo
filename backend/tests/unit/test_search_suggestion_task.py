"""The Celery task of a term suggestion: what leaves it, its limits and its enqueue."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from logfire.testing import CaptureLogfire
from structlog.testing import capture_logs

from app.repositories.search_suggestion_repository import CLAIM_MARGIN_SECONDS
from app.services.search import suggestion_runner
from app.worker import _session
from app.worker.celery_app import celery_app
from app.worker.tasks import search_suggestion_tasks as tasks

_MARKER = "TYPED-MARKER-7f3a"


@pytest.fixture
def no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    @asynccontextmanager
    async def nothing(*_args: Any) -> Any:
        yield MagicMock()

    monkeypatch.setattr(_session, "worker_engine", nothing)
    monkeypatch.setattr(_session, "worker_session", nothing)


@pytest.mark.usefixtures("no_database")
def test_the_task_runs_its_run(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[UUID] = []

    async def run(_db: Any, run_id: UUID, **_seams: Any) -> None:
        ran.append(run_id)

    monkeypatch.setattr(suggestion_runner, "run_suggestion", run)
    run_id = uuid4()

    result = tasks.run_search_suggestion_task.apply(args=[str(run_id)])

    assert (result.state, ran) == ("SUCCESS", [run_id])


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

    monkeypatch.setattr(suggestion_runner, "run_suggestion", broken)
    run_id = str(uuid4())

    with capture_logs() as logs:
        result = tasks.run_search_suggestion_task.apply(args=[run_id])

    assert (result.state, result.result, result.traceback) == ("SUCCESS", None, None)
    (event,) = [entry for entry in logs if entry["log_level"] == "error"]
    assert event == {
        "event": "search_suggestion.task_failed",
        "log_level": "error",
        "run_id": run_id,
        "error_type": "RuntimeError",
    }
    assert _MARKER not in repr(logs) + caplog.text
    assert _MARKER not in repr(capfire.exporter.exported_spans_as_dict())


def test_the_time_limit_is_between_the_run_and_its_deadline() -> None:
    task = tasks.run_search_suggestion_task
    run = suggestion_runner.RUN_SECONDS
    assert (run, task.time_limit, run + CLAIM_MARGIN_SECONDS) == (150, 165, 180)
    assert task.max_retries == 0
    route = celery_app.amqp.router.route({}, task.name)
    assert route["queue"].name == "extractions"


def test_a_kick_queues_only_the_run_id(monkeypatch: pytest.MonkeyPatch) -> None:
    delay = MagicMock()
    monkeypatch.setattr(tasks.run_search_suggestion_task, "delay", delay)
    run_id = uuid4()

    assert tasks.kick_search_suggestion(run_id) is True
    delay.assert_called_once_with(str(run_id))


def test_a_refused_enqueue_answers_false(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        tasks.run_search_suggestion_task,
        "delay",
        MagicMock(side_effect=ConnectionError("redis")),
    )

    with capture_logs() as logs:
        assert tasks.kick_search_suggestion(uuid4()) is False

    assert [(e["event"], e["error_type"]) for e in logs] == [
        ("search_suggestion.enqueue_failed", "ConnectionError")
    ]
