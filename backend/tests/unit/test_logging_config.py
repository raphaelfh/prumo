"""What the process prints: one JSON object per line in production, a readable console in DEBUG."""

from __future__ import annotations

import io
import json
import logging
import sys
from collections.abc import Callable, Iterator
from typing import Any

import pytest
import structlog
from celery.signals import celeryd_init, setup_logging
from gunicorn.config import Config
from sqlalchemy import create_engine
from uvicorn.config import LOGGING_CONFIG

from app.core.config import settings
from app.core.logging import configure_logging, get_logger
from app.utils.gunicorn_logger import JsonLogger
from app.utils.json_logs import MAX_TEXT
from app.worker import celery_app as worker
from tests.unit.helpers.logging_state import logging_state_kept

SetUp = Callable[..., io.StringIO]


@pytest.fixture
def set_up(monkeypatch: pytest.MonkeyPatch) -> Iterator[SetUp]:
    """Configure logging as a process does, and give back what it prints."""
    monkeypatch.delenv("LOGFIRE_TOKEN", raising=False)

    def run(*, debug: bool = False, configure: Callable[[], Any] = configure_logging):
        monkeypatch.setattr(settings, "DEBUG", debug)
        printed = io.StringIO()
        monkeypatch.setattr(sys, "stdout", printed)
        configure()
        return printed

    with logging_state_kept():
        yield run


def _lines(printed: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in printed.getvalue().splitlines()]


def _fail(depth: int = 0, message: str = "boom") -> None:
    in_the_frame = "a local " + "value"
    if depth:
        _fail(depth - 1, message)
    raise RuntimeError(message + in_the_frame[:0])


@pytest.mark.parametrize(
    "name",
    [
        "app.somewhere",
        "alembic.runtime.migration",
        "asyncio",
        "celery.app.trace",
        "celery.task",
        "gunicorn.error",
        "mcp.server",
        "sqlalchemy.pool",
        "uvicorn",
        "uvicorn.error",
    ],
)
def test_a_library_line_is_one_json_object(set_up: SetUp, name: str) -> None:
    printed = set_up()
    logging.getLogger(name).warning("first %s\nsecond", "x" * 300)
    [line] = _lines(printed)
    assert line["event"] == "first " + "x" * 300 + "\nsecond"
    assert (line["logger"], line["level"]) == (name, "warning")
    assert line["timestamp"]


def test_an_app_line_is_one_json_object_with_its_fields(set_up: SetUp) -> None:
    printed = set_up()
    with structlog.contextvars.bound_contextvars(trace_id="t-1"):
        get_logger("app.somewhere").info("saved", rows=3)
        logging.getLogger("asyncio").warning("slow")
    ours, library = _lines(printed)
    assert (ours["event"], ours["rows"], ours["level"]) == ("saved", 3, "info")
    assert ours["logger"] == "app.somewhere"
    assert ours["trace_id"] == library["trace_id"] == "t-1"


def test_what_another_library_set_up_before_is_replaced(set_up: SetUp) -> None:
    """The MCP SDK gives the root a Rich handler when it is imported; uvicorn, under
    gunicorn and alone, gives its loggers handlers of their own."""
    theirs = io.StringIO()

    def configure() -> None:
        logging.getLogger().addHandler(logging.StreamHandler(theirs))
        for name in ("uvicorn", "uvicorn.error", "gunicorn.error"):
            logger = logging.getLogger(name)
            logger.handlers = [logging.StreamHandler(theirs)]
            logger.propagate = False
        configure_logging()
        configure_logging()  # a forked worker child does it again

    printed = set_up(configure=configure)
    for name in ("app", "uvicorn", "uvicorn.error", "gunicorn.error"):
        logging.getLogger(name).error("once")
    assert [line["logger"] for line in _lines(printed)] == [
        "app",
        "uvicorn",
        "uvicorn.error",
        "gunicorn.error",
    ]
    assert theirs.getvalue() == ""


@pytest.mark.parametrize("debug", [False, True])
@pytest.mark.parametrize("name", ["uvicorn.access", "gunicorn.access"])
def test_an_access_line_is_never_printed(set_up: SetUp, name: str, debug: bool) -> None:
    """It has the raw path and query, which ``app.core.redaction`` keeps out of the log."""
    assert "uvicorn.access" in LOGGING_CONFIG["loggers"]
    printed = set_up(debug=debug)
    logging.getLogger(name).info('"GET /x?search=%s"', "typed")
    assert printed.getvalue() == ""
    # uvicorn asks this before it makes the line at all.
    assert not logging.getLogger(name).hasHandlers()


def test_the_extra_of_a_library_record_is_not_printed(set_up: SetUp) -> None:
    """Celery puts a task's arguments there."""
    printed = set_up()
    logging.getLogger("celery.worker.strategy").info(
        "Task received", extra={"data": {"args": "typed text"}}
    )
    assert "typed text" not in printed.getvalue()
    assert set(_lines(printed)[0]) == {"event", "level", "logger", "timestamp"}


@pytest.mark.parametrize("by", ["structlog", "stdlib"])
def test_a_traceback_is_a_bounded_field_without_local_values(set_up: SetUp, by: str) -> None:
    printed = set_up()
    logger = get_logger("app.x") if by == "structlog" else logging.getLogger("x")
    try:
        _fail()
    except RuntimeError:
        logger.error("failed", exc_info=True)
    [line] = _lines(printed)
    assert line["exception"].startswith("Traceback (most recent call last):")
    assert line["exception"].endswith("RuntimeError: boom")
    assert "in _fail" in line["exception"]
    assert "a local value" not in printed.getvalue()
    assert "exc_info" not in line


@pytest.mark.parametrize("debug", [False, True])
def test_a_traceback_is_text_in_the_record_itself(
    set_up: SetUp, caplog: pytest.LogCaptureFixture, debug: bool
) -> None:
    """What the privacy tests read, through ``caplog``, is what is printed."""
    set_up(debug=debug)
    logging.getLogger().addHandler(caplog.handler)
    try:
        _fail(message="quoted text")
    except RuntimeError:
        get_logger("app.x").exception("failed")
    assert "quoted text" in caplog.text


@pytest.mark.parametrize("message", ["m" * 1_000_000, "line of a message\n" * 100_000])
def test_a_long_traceback_keeps_its_start_and_its_end(set_up: SetUp, message: str) -> None:
    printed = set_up()
    try:
        try:
            _fail(message=message)
        except RuntimeError:
            _fail(message="the last one")
    except RuntimeError:
        logging.getLogger("x").exception("failed")
    [line] = _lines(printed)
    assert len(line["exception"]) < MAX_TEXT + 100
    assert line["exception"].startswith("Traceback (most recent call last):")
    assert line["exception"].endswith("RuntimeError: the last one")


def test_a_long_text_in_any_field_is_bounded(set_up: SetUp) -> None:
    """uvicorn logs a failed startup as a message that is the traceback."""
    printed = set_up()
    logging.getLogger("uvicorn.error").error("start" + "x" * 50_000 + "end")
    get_logger("app.x").error("failed", error="start" + "x" * 50_000 + "end")
    message, field = _lines(printed)
    for text in (message["event"], field["error"]):
        assert text.startswith("startx")
        assert text.endswith("xend")
        assert len(text) < MAX_TEXT + 100


def test_deep_frames_are_not_all_formatted(set_up: SetUp) -> None:
    printed = set_up()
    try:
        _fail(depth=400)
    except RuntimeError:
        logging.getLogger("x").exception("failed")
    assert _lines(printed)[0]["exception"].count("in _fail") <= 50


def test_the_type_stays_beside_a_message_of_one_long_line(set_up: SetUp) -> None:
    printed = set_up()
    try:
        _fail(message="the cause, then a statement " + "S" * 50_000)
    except RuntimeError:
        logging.getLogger("x").exception("failed")
    assert "RuntimeError: the cause" in _lines(printed)[0]["exception"]


@pytest.mark.parametrize("by", ["structlog", "stdlib"])
def test_a_debug_traceback_is_plain_and_holds_no_local_values(set_up: SetUp, by: str) -> None:
    """The default draws each frame with its locals: seconds of work on the event loop, for
    one error, in which no request is answered."""
    printed = set_up(debug=True)
    logger = get_logger("app.x") if by == "structlog" else logging.getLogger("x")
    try:
        _fail()
    except RuntimeError:
        logger.error("failed", exc_info=True)
    assert "RuntimeError: boom\n" in printed.getvalue()
    assert not printed.getvalue().startswith("{")
    assert "a local value" not in printed.getvalue()


def test_debug_prints_the_debug_lines_of_the_app_only(set_up: SetUp) -> None:
    """At DEBUG a library may write what it was sent: the MCP SDK does, message by message."""
    printed = set_up(debug=True)
    get_logger("ArticleService").debug("ours")
    logging.getLogger("mcp.server").debug("theirs")
    assert "ours" in printed.getvalue()
    assert "theirs" not in printed.getvalue()


def test_an_engine_that_echoes_prints_each_statement_once(set_up: SetUp) -> None:
    """The worker makes an engine for each task, after logging is set up."""
    printed = set_up(debug=True)
    with create_engine("sqlite://", echo=True).connect() as connection:
        connection.exec_driver_sql("SELECT 41 + 1")
    assert printed.getvalue().count("SELECT 41 + 1") == 1


def test_the_parent_of_the_worker_uses_the_same_lines(set_up: SetUp) -> None:
    assert worker is not None  # imported for its signal handlers
    printed = set_up(configure=lambda: setup_logging.send(sender=None, loglevel=logging.INFO))
    logging.getLogger("celery.worker.consumer").info("Connected")
    # How billiard says that a child was killed.
    logging.getLogger("multiprocessing").error("exited with 'signal 9 (SIGKILL)'")
    logging.getLogger("multiprocessing").info("child process calling self.run()")
    assert [line["event"] for line in _lines(printed)] == [
        "Connected",
        "exited with 'signal 9 (SIGKILL)'",
    ]


def test_a_parent_mirrors_nothing_into_a_trace(
    set_up: SetUp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Logfire is set up in each child, after the fork; in the parent it would only warn."""
    monkeypatch.setenv("LOGFIRE_TOKEN", "fake")

    def names() -> list[str]:
        return [type(processor).__name__ for processor in structlog.get_config()["processors"]]

    set_up(configure=lambda: configure_logging(traced=False))
    assert "LogfireProcessor" not in names()
    assert structlog.get_config()["cache_logger_on_first_use"] is False
    set_up()
    assert "LogfireProcessor" in names()


@pytest.mark.parametrize("debug", [False, True])
def test_the_worker_logs_as_the_app_does_before_it_waits_for_the_schema(
    set_up: SetUp, debug: bool
) -> None:
    """``worker_init`` comes before Celery asks who sets up logging."""

    class Program:
        quiet = False

    program = Program()
    printed = set_up(
        debug=debug,
        configure=lambda: celeryd_init.send(sender="celery@x", instance=program, conf=None),
    )
    get_logger("app.worker.schema_gate").warning("worker_waiting_for_schema")
    assert printed.getvalue().startswith("{") is not debug
    # The banner is drawn text.
    assert program.quiet is not debug


def test_gunicorn_writes_json_before_the_app_is_loaded(monkeypatch: pytest.MonkeyPatch) -> None:
    """The master never loads the app, and uvicorn's worker copies these handlers."""
    printed = io.StringIO()
    monkeypatch.setattr(sys, "stdout", printed)
    with logging_state_kept():
        logger = JsonLogger(Config())
        logger.info("Listening at: %s (%s)", "http://0.0.0.0:8000", 7)
        logging.getLogger("x").warning("from the root")
        assert logger.access_log.handlers == []
    first, second = _lines(printed)
    assert first["event"] == "Listening at: http://0.0.0.0:8000 (7)"
    assert (first["logger"], first["level"]) == ("gunicorn.error", "info")
    assert second["event"] == "from the root"
