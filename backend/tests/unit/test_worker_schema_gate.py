"""The worker waits for the schema of its own image before it consumes."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from functools import partial
from typing import Any
from unittest.mock import MagicMock

import pytest
import structlog
from alembic.util import CommandError
from asyncpg.exceptions import InvalidPasswordError
from celery import Celery
from celery import _state as celery_process
from celery.exceptions import WorkerShutdown
from celery.signals import worker_init, worker_ready
from celery.worker import WorkController
from sqlalchemy.exc import InterfaceError, OperationalError

from app.core import logging as core_logging
from app.core import schema_version, security
from app.core.config import settings
from app.core.schema_version import ImageRevisions, SchemaVersion, read_schema_version
from app.llm import observability
from app.worker import celery_app as worker
from app.worker import queue_health, schema_gate

IMAGE = ImageRevisions(heads=frozenset({"0113"}), known=frozenset({"0112", "0113"}))
# What a look finds in the database.
READY = frozenset({"0113"})
BEHIND = frozenset({"0112"})
AHEAD = frozenset({"0114"})
URL = "postgresql://u:p@db/x"
UNREACHABLE = OperationalError("SELECT 1", {}, Exception("postgresql://u:secret@host/db"))


Found = frozenset[str] | Exception


class _World:
    """A clock that moves only when the worker sleeps, and what each look finds."""

    def __init__(self, looks: Iterator[Found]) -> None:
        self.looks = looks
        self.now = 0.0
        self.sleeps = 0

    def read(self) -> frozenset[str]:
        found = next(self.looks, None)
        if found is None:  # not an Exception, so that the gate cannot take it for an outage
            pytest.fail("the worker looked again after it had to decide")
        if isinstance(found, Exception):
            raise found
        return found

    def sleep(self, seconds: float) -> None:
        self.sleeps += 1
        self.now += seconds


@pytest.fixture
def wait(monkeypatch: pytest.MonkeyPatch) -> Callable[..., tuple[_World, list[Any]]]:
    monkeypatch.setattr(settings, "SUPABASE_ENV", "production")
    monkeypatch.setattr(schema_gate, "image_revisions", lambda: IMAGE)

    def run(*looks: Found) -> tuple[_World, list[Any]]:
        world = _World(iter(looks))
        monkeypatch.setattr(schema_gate, "read_revisions", world.read)
        with structlog.testing.capture_logs() as logs:
            schema_gate.wait_for_schema(sleep=world.sleep, clock=lambda: world.now)
        return world, logs

    return run


def test_a_schema_at_the_head_starts_at_once_and_in_silence(wait: Any) -> None:
    world, logs = wait(READY)
    assert (world.sleeps, logs) == (0, [])


def test_a_schema_behind_is_looked_at_again_until_it_is_there(wait: Any) -> None:
    world, logs = wait(BEHIND, BEHIND, READY)
    assert world.sleeps == 2
    assert [line["event"] for line in logs] == ["worker_schema_waiting", "worker_schema_ready"]
    assert logs[0]["pending_revisions"] == ["0113"]


def test_the_wait_has_no_limit_and_logs_once_a_minute(wait: Any) -> None:
    looks_per_minute = int(60 / schema_gate.LOOK_EVERY_S)
    world, logs = wait(*[BEHIND] * (looks_per_minute * 120), READY)
    assert world.now == 120 * 60
    events = [line["event"] for line in logs]
    # One at the start, one for each full minute still waiting, one when it goes on.
    assert events == ["worker_schema_waiting"] * 120 + ["worker_schema_ready"]


@pytest.fixture
def boot(monkeypatch: pytest.MonkeyPatch) -> Callable[..., tuple[_World, list[Any], int | None]]:
    """``worker_init`` with these looks: the world, the log, and the exit code if it stopped."""
    assert worker is not None  # imported for its signal handlers
    monkeypatch.setattr(settings, "SUPABASE_ENV", "production")
    monkeypatch.setattr(security, "check_encryption_key", lambda: None)
    monkeypatch.setattr(schema_gate, "image_revisions", lambda: IMAGE)

    def run(*looks: Found) -> tuple[_World, list[Any], int | None]:
        world = _World(iter(looks))
        monkeypatch.setattr(schema_gate, "read_revisions", world.read)
        monkeypatch.setattr(
            schema_gate,
            "wait_for_schema",
            partial(schema_gate.wait_for_schema, sleep=world.sleep, clock=lambda: world.now),
        )
        code = None
        with structlog.testing.capture_logs() as logs:
            try:
                worker_init.send(sender=None)
            except SystemExit as exc:
                code = exc.code  # type: ignore[assignment]
        return world, logs, code

    return run


def test_a_schema_ahead_stops_the_worker_at_once(boot: Any) -> None:
    world, logs, code = boot(AHEAD)
    assert (code, world.sleeps) == (1, 0)
    assert [(line["event"], line["log_level"], line["unknown_revisions"]) for line in logs] == [
        ("worker_schema_ahead", "error", ["0114"])
    ]


def test_a_schema_that_gets_ahead_during_the_wait_stops_the_worker(boot: Any) -> None:
    world, logs, code = boot(BEHIND, AHEAD)
    assert (code, world.sleeps) == (1, 1)
    assert [line["event"] for line in logs] == ["worker_schema_waiting", "worker_schema_ahead"]


def _unreadable_image() -> ImageRevisions:
    raise CommandError("Path doesn't exist: postgresql://u:secret@host/db")


def test_an_image_whose_scripts_cannot_be_read_stops_the_worker(
    boot: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(schema_gate, "image_revisions", _unreadable_image)
    world, logs, code = boot()
    assert (code, world.sleeps) == (1, 0)
    assert [(line["event"], line["log_level"], line["error_type"]) for line in logs] == [
        ("worker_schema_unreadable", "error", "CommandError")
    ]
    assert "secret" not in str(logs)


@pytest.mark.parametrize(
    "error",
    [
        InvalidPasswordError("user of postgresql://u:secret@host/db"),
        ConnectionRefusedError("postgresql://u:secret@host/db"),
        TimeoutError("postgresql://u:secret@host/db"),
        OperationalError("SELECT 1", {}, Exception("postgresql://u:secret@host/db")),
        InterfaceError("SELECT 1", {}, Exception("postgresql://u:secret@host/db")),
        TypeError("connect() got an unexpected option in postgresql://u:secret@host/db"),
    ],
    ids=lambda error: type(error).__name__,
)
def test_a_connection_that_fails_is_waited_for_without_its_address(
    boot: Any, error: Exception
) -> None:
    world, logs, code = boot(error, error, BEHIND, READY)
    assert (code, world.sleeps) == (None, 3)
    assert [line["event"] for line in logs] == ["worker_schema_waiting", "worker_schema_ready"]
    assert logs[0]["error_type"] == type(error).__name__
    assert "secret" not in str(logs)


@pytest.mark.parametrize(
    "found",
    [BEHIND, AHEAD, UNREACHABLE],
    ids=["behind", "ahead", "unreachable"],
)
def test_a_local_worker_looks_once_and_goes_on(
    wait: Any, monkeypatch: pytest.MonkeyPatch, found: Found
) -> None:
    monkeypatch.setattr(settings, "SUPABASE_ENV", "local")
    world, logs = wait(found)
    assert world.sleeps == 0
    assert [line["event"] for line in logs] == ["worker_schema_not_ready_local"]


def test_a_local_worker_goes_on_with_an_image_it_cannot_read(
    wait: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "SUPABASE_ENV", "local")
    monkeypatch.setattr(schema_gate, "image_revisions", _unreadable_image)
    world, logs = wait()
    assert world.sleeps == 0
    assert [line["event"] for line in logs] == ["worker_schema_not_ready_local"]


def test_a_waiting_worker_has_started_nothing_and_gives_no_sign_of_life(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A real worker, over a broker in memory: what happens while it waits, and after."""
    monkeypatch.setattr(settings, "SUPABASE_ENV", "production")
    monkeypatch.setattr(security, "check_encryption_key", lambda: None)
    monkeypatch.setattr(schema_gate, "image_revisions", lambda: IMAGE)
    # The solo pool runs the set-up of a forked child in this process.
    monkeypatch.setattr(observability, "configure_observability", lambda **_: None)
    monkeypatch.setattr(core_logging, "configure_logging", lambda: None)
    # The pool turns this on for the whole process; the patch puts it back.
    monkeypatch.setattr(celery_process, "_task_join_will_block", False)

    order: list[str] = []
    world = _World(iter([BEHIND, BEHIND, READY]))

    def look() -> frozenset[str]:
        order.append("look")
        return world.read()

    def sleep(seconds: float) -> None:
        order.append("wait")
        world.sleep(seconds)

    monkeypatch.setattr(schema_gate, "read_revisions", look)
    monkeypatch.setattr(
        schema_gate,
        "wait_for_schema",
        partial(schema_gate.wait_for_schema, sleep=sleep, clock=lambda: world.now),
    )
    monkeypatch.setattr(queue_health, "mark_worker_alive", lambda: order.append("alive"))

    class Worker(WorkController):
        def on_init_blueprint(self) -> None:
            order.append("blueprint")

        def on_start(self) -> None:
            order.append("start")

        def on_consumer_ready(self, consumer: Any) -> None:
            worker_ready.send(sender=consumer)  # as the command-line worker does
            order.append("consumer")
            # Ends the worker before its loop, which would first poll the empty queue for 2 s.
            raise WorkerShutdown(0)

    app = Celery("gate", broker="memory://", backend="cache+memory://", set_as_current=False)
    # The timer thread sleeps this long at a time, and the worker's stop waits for it.
    Worker(app=app, pool_cls="solo", concurrency=1, timer_precision=0.01).start()

    assert order[:6] == ["look", "wait", "look", "wait", "look", "blueprint"]
    assert "wait" not in order[6:]
    # The hook is alive in this worker: it is the wait that kept it silent.
    assert {"start", "consumer", "alive"} <= set(order[6:])


def test_the_worker_waits_in_the_parent_before_it_consumes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert worker is not None  # imported for its signal handlers
    waited = MagicMock()
    monkeypatch.setattr(schema_gate, "wait_for_schema", waited)
    monkeypatch.setattr(settings, "SUPABASE_ENV", "local")
    worker_init.send(sender=None)
    waited.assert_called_once_with()


@pytest.fixture
def database_at(monkeypatch: pytest.MonkeyPatch) -> Callable[[str | None], MagicMock]:
    """The engine of a database that holds this revision."""

    def at(revision: str | None) -> MagicMock:
        engine = MagicMock()
        context = MagicMock()
        context.configure.return_value.get_current_heads.return_value = (
            (revision,) if revision else ()
        )
        monkeypatch.setattr(schema_version, "create_engine", MagicMock(return_value=engine))
        monkeypatch.setattr(schema_version, "MigrationContext", context)
        return engine

    return at


def test_the_revisions_read_tell_ready_behind_and_ahead(database_at: Any) -> None:
    (head,) = schema_version.image_revisions().heads

    database_at(head)
    assert read_schema_version(URL) == SchemaVersion(frozenset(), frozenset())
    for older in ("0106_protocol_drafts", None):
        database_at(older)
        assert read_schema_version(URL) == SchemaVersion(frozenset({head}), frozenset())
    database_at("9999_newer")
    assert read_schema_version(URL) == SchemaVersion(frozenset({head}), frozenset({"9999_newer"}))


def test_each_look_closes_its_connection_even_when_it_fails(database_at: Any) -> None:
    engine = database_at(None)
    read_schema_version(URL)
    engine.connect.return_value.__exit__.assert_called_once()
    engine.dispose.assert_called_once_with()

    engine = database_at(None)
    engine.connect.side_effect = UNREACHABLE
    with pytest.raises(OperationalError):
        read_schema_version(URL)
    engine.dispose.assert_called_once_with()


def test_the_web_read_only_names_its_driver_in_the_url(database_at: Any) -> None:
    database_at(None)
    read_schema_version(f"{URL}?sslmode=require")
    called = schema_version.create_engine.call_args  # type: ignore[attr-defined]
    assert called.args == ("postgresql+psycopg://u:p@db/x?sslmode=require",)


@pytest.mark.parametrize(("version", "refused"), [(READY, False), (BEHIND, True), (AHEAD, True)])
def test_the_web_boot_reads_the_same_revisions(
    monkeypatch: pytest.MonkeyPatch, version: frozenset[str], refused: bool
) -> None:
    import app.main as main

    monkeypatch.setattr(main, "read_schema_version", lambda _url: IMAGE.compare(version))
    if refused:
        with pytest.raises(SystemExit) as exc:
            main.check_pending_migrations()
        assert exc.value.code == 1
    else:
        main.check_pending_migrations()
