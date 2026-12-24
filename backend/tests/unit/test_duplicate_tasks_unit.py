"""Asking for a duplicate check after an import: order, and that nothing escapes."""

from __future__ import annotations

import threading
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.services.duplicate_check_service import DuplicateCheckService
from app.worker import queue_health
from app.worker.tasks import duplicate_tasks

PROJECT = uuid4()


@pytest.fixture
def order(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []

    async def request(_self: DuplicateCheckService, _project_id: object) -> bool:
        calls.append("request")
        return True

    monkeypatch.setattr(DuplicateCheckService, "request", request)
    monkeypatch.setattr(
        duplicate_tasks.check_duplicates_task,
        "apply_async",
        MagicMock(side_effect=lambda **_: calls.append("kick")),
    )
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    return calls


def _db(order: list[str]) -> MagicMock:
    return MagicMock(
        commit=AsyncMock(side_effect=lambda: order.append("commit")),
        rollback=AsyncMock(side_effect=lambda: order.append("rollback")),
    )


async def test_the_kick_follows_the_commit(order: list[str]) -> None:
    await duplicate_tasks.request_check_after_import(_db(order), PROJECT)

    assert order == ["request", "commit", "kick"]
    duplicate_tasks.check_duplicates_task.apply_async.assert_called_once_with(
        args=(str(PROJECT),), retry=False
    )


async def test_a_request_that_joins_does_not_kick(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(DuplicateCheckService, "request", AsyncMock(return_value=False))

    await duplicate_tasks.request_check_after_import(_db(order), PROJECT)

    assert order == ["commit"]


async def test_a_failed_request_is_rolled_back_and_swallowed(order: list[str]) -> None:
    db = _db(order)
    db.commit = AsyncMock(side_effect=RuntimeError("db went away"))

    await duplicate_tasks.request_check_after_import(db, PROJECT)

    assert order == ["request", "rollback"]


async def test_a_dead_connection_is_swallowed_too(order: list[str]) -> None:
    db = MagicMock(
        commit=AsyncMock(side_effect=RuntimeError("db went away")),
        rollback=AsyncMock(side_effect=RuntimeError("still away")),
    )

    await duplicate_tasks.request_check_after_import(db, PROJECT)

    assert order == ["request"]


async def test_a_broker_that_is_down_is_swallowed(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        duplicate_tasks.check_duplicates_task,
        "apply_async",
        MagicMock(side_effect=OSError("no broker")),
    )

    await duplicate_tasks.request_check_after_import(_db(order), PROJECT)

    assert order == ["request", "commit"]


async def test_a_broker_that_does_not_answer_is_not_published_to(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Celery would retry the publish and its result store for 20 s, or never return."""
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)

    await duplicate_tasks.request_check_after_import(_db(order), PROJECT)

    assert order == ["request", "commit"]


async def test_the_broker_is_never_talked_to_on_the_event_loop(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    threads: list[int] = []

    def probe() -> bool:
        threads.append(threading.get_ident())
        return True

    monkeypatch.setattr(queue_health, "is_queue_available", probe)
    monkeypatch.setattr(
        duplicate_tasks.check_duplicates_task,
        "apply_async",
        MagicMock(side_effect=lambda **_: threads.append(threading.get_ident())),
    )

    await duplicate_tasks.request_check_after_import(_db(order), PROJECT)

    assert len(threads) == 2
    assert threading.get_ident() not in threads


def test_the_publish_leaves_the_result_store_alone() -> None:
    assert duplicate_tasks.check_duplicates_task.ignore_result is True


def test_the_task_has_a_time_limit_and_never_retries() -> None:
    assert duplicate_tasks.check_duplicates_task.time_limit == 600
    assert duplicate_tasks.check_duplicates_task.max_retries == 0
