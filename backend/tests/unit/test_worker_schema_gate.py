"""The worker waits for the schema of its own image before it consumes."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import MagicMock

import pytest
import structlog
from celery.signals import worker_init
from sqlalchemy.exc import OperationalError

from app.core import schema_version
from app.core.config import settings
from app.core.schema_version import SchemaVersion, read_schema_version
from app.worker import celery_app as worker
from app.worker import queue_health, schema_gate

READY = SchemaVersion(pending=frozenset(), unknown=frozenset())
BEHIND = SchemaVersion(pending=frozenset({"0113"}), unknown=frozenset())
AHEAD = SchemaVersion(pending=frozenset({"0113"}), unknown=frozenset({"0114"}))
URL = "postgresql://u:p@db/x"
UNREACHABLE = OperationalError("SELECT 1", {}, Exception("postgresql://u:secret@host/db"))


class _World:
    """A clock that moves only when the worker sleeps, and what each look finds."""

    def __init__(self, looks: Iterator[SchemaVersion | Exception]) -> None:
        self.looks = looks
        self.now = 0.0
        self.sleeps = 0

    def read(self, database_url: str) -> SchemaVersion:
        self.read_from = database_url
        found = next(self.looks)
        if isinstance(found, Exception):
            raise found
        return found

    def sleep(self, seconds: float) -> None:
        self.sleeps += 1
        self.now += seconds


@pytest.fixture
def wait(monkeypatch: pytest.MonkeyPatch) -> Callable[..., tuple[_World, list[Any]]]:
    monkeypatch.setattr(settings, "SUPABASE_ENV", "production")

    def run(*looks: SchemaVersion | Exception) -> tuple[_World, list[Any]]:
        world = _World(iter(looks))
        monkeypatch.setattr(schema_gate, "read_schema_version", world.read)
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


def test_a_schema_ahead_goes_on_and_says_so(wait: Any) -> None:
    world, logs = wait(AHEAD)
    assert world.sleeps == 0
    assert [(line["event"], line["unknown_revisions"]) for line in logs] == [
        ("worker_schema_ahead", ["0114"])
    ]


def test_a_database_out_of_reach_is_waited_for_without_its_address(wait: Any) -> None:
    world, logs = wait(UNREACHABLE, UNREACHABLE, BEHIND, READY)
    assert world.sleeps == 3
    assert logs[0]["error_type"] == "OperationalError"
    assert "secret" not in str(logs)


@pytest.mark.parametrize("found", [BEHIND, UNREACHABLE], ids=["behind", "unreachable"])
def test_a_local_worker_looks_once_and_goes_on(
    wait: Any, monkeypatch: pytest.MonkeyPatch, found: SchemaVersion | Exception
) -> None:
    monkeypatch.setattr(settings, "SUPABASE_ENV", "local")
    world, logs = wait(found)
    assert world.sleeps == 0
    assert [line["event"] for line in logs] == ["worker_schema_not_ready_local"]


def test_a_waiting_worker_gives_no_sign_of_life(wait: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    redis = MagicMock()
    monkeypatch.setattr(queue_health, "Redis", redis)
    wait(BEHIND, READY)
    redis.from_url.assert_not_called()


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
    (head,) = schema_version.image_heads()

    database_at(head)
    assert read_schema_version(URL) == READY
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


@pytest.mark.parametrize("url", [URL, "postgresql+asyncpg://u:p@db/x"])
def test_the_url_of_either_driver_is_read(database_at: Any, url: str) -> None:
    database_at(None)
    read_schema_version(url)
    called = schema_version.create_engine.call_args  # type: ignore[attr-defined]
    assert called.args[0].render_as_string(hide_password=False) == "postgresql+psycopg://u:p@db/x"


@pytest.mark.parametrize("direct", [None, "postgresql://u:p@unreachable/x"])
def test_the_worker_reads_the_database_its_tasks_use(
    wait: Any, monkeypatch: pytest.MonkeyPatch, direct: str | None
) -> None:
    monkeypatch.setattr(settings, "DIRECT_DATABASE_URL", direct)
    monkeypatch.setattr(settings, "DATABASE_URL", URL)
    world, _ = wait(READY)
    assert world.read_from == URL


@pytest.mark.parametrize(("version", "refused"), [(READY, False), (BEHIND, True), (AHEAD, True)])
def test_the_web_boot_reads_the_same_revisions(
    monkeypatch: pytest.MonkeyPatch, version: SchemaVersion, refused: bool
) -> None:
    import app.main as main

    monkeypatch.setattr(main, "read_schema_version", lambda _url: version)
    if refused:
        with pytest.raises(SystemExit) as exc:
            main.check_pending_migrations()
        assert exc.value.code == 1
    else:
        main.check_pending_migrations()
