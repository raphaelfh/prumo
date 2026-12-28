"""``configure_logging`` changes the whole process; here is what puts it back."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager

import structlog

#: The root, and every logger the set-up touches.
_TOUCHED = (
    None,
    "openai",
    "anthropic",
    "httpx",
    "httpcore",
    "uvicorn",
    "uvicorn.error",
    "uvicorn.access",
    "gunicorn.error",
    "gunicorn.access",
    "multiprocessing",
    "sqlalchemy.engine.Engine",
)


@contextmanager
def logging_state_kept() -> Iterator[None]:
    loggers = [logging.getLogger(name) for name in _TOUCHED]
    before = [(log.handlers, log.level, log.propagate) for log in loggers]
    config = structlog.get_config()
    try:
        yield
    finally:
        structlog.configure(**config)
        for log, (handlers, level, propagate) in zip(loggers, before, strict=True):
            log.handlers, log.propagate = handlers, propagate
            log.setLevel(level)
