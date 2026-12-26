"""The worker's schema gate on a real database, over the engine its tasks use."""

from __future__ import annotations

import socket
from collections.abc import Callable, Iterator
from dataclasses import replace
from typing import Any

import pytest
import structlog
from sqlalchemy.engine import URL, make_url

from app.core.config import settings
from app.core.schema_version import image_revisions, read_schema_version
from app.worker import schema_gate

Boot = Callable[..., tuple[int, int | None, list[Any]]]


@pytest.fixture
def boot(monkeypatch: pytest.MonkeyPatch) -> Boot:
    """The gate of a production worker: its sleeps, its exit code if it stopped, its log."""
    monkeypatch.setattr(settings, "SUPABASE_ENV", "production")

    def run(on_sleep: Callable[[], None] | None = None) -> tuple[int, int | None, list[Any]]:
        sleeps = 0

        def sleep(_seconds: float) -> None:
            nonlocal sleeps
            sleeps += 1
            if on_sleep is None:
                pytest.fail("the worker waits, and nothing here will change")
            on_sleep()

        code = None
        with structlog.testing.capture_logs() as logs:
            try:
                schema_gate.wait_for_schema(sleep=sleep, clock=lambda: 0.0)
            except SystemExit as exc:
                code = exc.code  # type: ignore[assignment]
        return sleeps, code, logs

    return run


@pytest.fixture
def database() -> URL:
    return make_url(str(settings.DATABASE_URL))


@pytest.fixture
def silent_port() -> Iterator[int]:
    """A server that takes the connection and never says a word."""
    with socket.create_server(("127.0.0.1", 0)) as server:
        yield server.getsockname()[1]


@pytest.fixture
def closed_port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as server:
        return int(server.getsockname()[1])


def _use(monkeypatch: pytest.MonkeyPatch, url: URL) -> None:
    monkeypatch.setattr(settings, "DATABASE_URL", url.render_as_string(hide_password=False))


def test_a_database_at_the_head_lets_the_worker_start(boot: Boot) -> None:
    assert boot() == (0, None, [])


@pytest.mark.parametrize("option", [{"prepared_statement_cache_size": "0"}, {"ssl": "prefer"}])
def test_an_option_only_the_driver_of_the_tasks_knows_lets_the_worker_start(
    boot: Boot, database: URL, monkeypatch: pytest.MonkeyPatch, option: dict[str, str]
) -> None:
    _use(monkeypatch, database.update_query_dict(option))
    with pytest.raises(Exception, match="invalid"):  # the driver of the web read refuses it
        read_schema_version(str(settings.DATABASE_URL))
    assert boot() == (0, None, [])


def test_a_direct_url_is_not_read(boot: Boot, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "DIRECT_DATABASE_URL", "postgresql://u:p@unreachable.invalid/x")
    assert boot() == (0, None, [])


def test_a_database_behind_the_image_is_waited_for(
    boot: Boot, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = image_revisions()
    newer = replace(image, heads=frozenset({"9999_next"}), known=image.known | {"9999_next"})
    monkeypatch.setattr(schema_gate, "image_revisions", lambda: newer)

    def migrated() -> None:
        monkeypatch.setattr(schema_gate, "image_revisions", lambda: image)

    sleeps, code, logs = boot(migrated)
    assert (sleeps, code) == (1, None)
    assert [line["event"] for line in logs] == ["worker_schema_waiting", "worker_schema_ready"]
    assert logs[0]["pending_revisions"] == ["9999_next"]


def test_a_database_ahead_of_the_image_stops_the_worker(
    boot: Boot, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = image_revisions()
    older = replace(image, heads=frozenset({"0112_old"}), known=image.known - image.heads)
    monkeypatch.setattr(schema_gate, "image_revisions", lambda: older)
    sleeps, code, logs = boot()
    assert (sleeps, code) == (0, 1)
    assert [(line["event"], line["unknown_revisions"]) for line in logs] == [
        ("worker_schema_ahead", sorted(image.heads))
    ]


def _refused(url: URL, port: int) -> URL:
    # One address: a name with two (localhost) gives both refusals as a plain OSError.
    return url.set(host="127.0.0.1", password="the-secret", port=port)


def _wrong_password(url: URL, _port: int) -> URL:
    return url.set(password="the-secret")


@pytest.mark.parametrize(
    ("break_url", "error_type"),
    [(_refused, "ConnectionRefusedError"), (_wrong_password, "InvalidPasswordError")],
    ids=["refused", "wrong_password"],
)
def test_a_connection_that_fails_is_waited_for_and_its_address_not_logged(
    boot: Boot,
    database: URL,
    closed_port: int,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    break_url: Callable[[URL, int], URL],
    error_type: str,
) -> None:
    broken = break_url(database, closed_port)
    _use(monkeypatch, broken)
    sleeps, code, logs = boot(lambda: _use(monkeypatch, database))
    assert (sleeps, code) == (1, None)
    assert [line["event"] for line in logs] == ["worker_schema_waiting", "worker_schema_ready"]
    assert logs[0]["error_type"] == error_type
    for part in ("the-secret", str(broken.host), str(database.host), str(closed_port)):
        assert part not in str(logs) + caplog.text
    assert str(database.username) not in str(logs)


def test_a_server_that_never_answers_bounds_the_look(
    boot: Boot, database: URL, silent_port: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(schema_gate, "LOOK_TIMEOUT_S", 0.2)
    _use(monkeypatch, database.set(host="127.0.0.1", port=silent_port))

    def answers_again() -> None:
        monkeypatch.setattr(schema_gate, "LOOK_TIMEOUT_S", 30.0)
        _use(monkeypatch, database)

    sleeps, code, logs = boot(answers_again)
    assert (sleeps, code) == (1, None)
    assert logs[0]["error_type"] == "TimeoutError"
