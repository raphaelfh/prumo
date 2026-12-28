"""
Logging Configuration.

One set-up for everything the process logs, through structlog or the standard library:
- One JSON object per line on stdout in production (``app.utils.json_logs``)
- A readable console in development (``DEBUG``)
- Automatic context (trace_id, user_id, etc.)
"""

import logging
import os
import sys
from typing import Any

import structlog
from structlog.types import Processor

from app.core.config import settings
from app.utils.json_logs import FOREIGN_PRE_CHAIN, json_handler, render_traceback

#: Servers that give their loggers handlers of their own.
_SERVER_LOGGERS = ("uvicorn", "uvicorn.error", "gunicorn.error")
#: Their lines have the raw path and query; ``LoggingMiddleware`` logs each request
#: through ``app.core.redaction`` instead.
_ACCESS_LOGGERS = ("uvicorn.access", "gunicorn.access")


def _app_or_info(record: logging.LogRecord) -> bool:
    """Below INFO only structlog's records: a library may write what it was sent there."""
    return record.levelno >= logging.INFO or hasattr(record, "_logger")


def _console_handler() -> logging.Handler:
    handler = logging.StreamHandler(sys.stdout)
    handler.addFilter(_app_or_info)
    handler.setFormatter(
        structlog.stdlib.ProcessorFormatter(
            foreign_pre_chain=FOREIGN_PRE_CHAIN,
            processors=[
                structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                # Told, or it warns of a traceback that is a text already.
                structlog.dev.ConsoleRenderer(
                    colors=True, exception_formatter=structlog.dev.plain_traceback
                ),
            ],
        )
    )
    return handler


def configure_logging(*, traced: bool = True) -> None:
    """
    Configure logging for the whole process; the last call wins.

    ``settings.DEBUG`` chooses the console; without it (production) every line is JSON.

    Args:
        traced: False in a process that sets up no Logfire. Its loggers are not cached
            either, so a child it forks can configure them again.
    """
    processors: list[Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.PositionalArgumentsFormatter(),
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.StackInfoRenderer(),
        structlog.processors.UnicodeDecoder(),
    ]

    if traced and os.getenv("LOGFIRE_TOKEN"):
        # Mirrors every structlog event into the active Logfire trace so
        # extraction logs and LLM spans correlate. Gated on the token so
        # local/CI logging behavior is byte-identical to before.
        import logfire

        processors.append(logfire.StructlogProcessor())

    structlog.configure(
        processors=[
            *processors,
            render_traceback,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        wrapper_class=structlog.stdlib.BoundLogger,
        context_class=dict,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=traced,
    )

    # Not basicConfig: it does nothing once the root has a handler, and importing the MCP
    # server gives it one (Rich: wrapped lines, and up to a second for one traceback).
    root = logging.getLogger()
    root.handlers = [_console_handler() if settings.DEBUG else json_handler()]
    root.setLevel(logging.DEBUG if settings.DEBUG else logging.INFO)
    for name in _SERVER_LOGGERS:
        server = logging.getLogger(name)
        server.handlers = []
        server.propagate = True
    for name in _ACCESS_LOGGERS:
        access = logging.getLogger(name)
        access.handlers = []
        access.propagate = False
    # ``echo`` gives this logger a handler of its own, unless it has one: each statement
    # would be printed twice.
    logging.getLogger("sqlalchemy.engine.Engine").handlers = [logging.NullHandler()]
    # At DEBUG these SDKs log every request body: prompts and pasted text.
    for sdk in ("openai", "anthropic"):
        logging.getLogger(sdk).setLevel(logging.INFO)
    # Below WARNING they write each request's URL and headers.
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def get_logger(name: str | None = None) -> structlog.stdlib.BoundLogger:
    """
    Return a configured logger.

    Args:
        name: Module/component name.

    Returns:
        Structured logger.
    """
    return structlog.get_logger(name)


class LoggerMixin:
    """
    Mixin that adds a logger to classes.

    Example:
        class MyService(LoggerMixin):
            def do_something(self):
                self.logger.info("doing something", extra_data="value")
    """

    @property
    def logger(self) -> structlog.stdlib.BoundLogger:
        """Logger named after the class."""
        return get_logger(self.__class__.__name__)


def log_context(**kwargs: Any) -> None:
    """
    Add context to the logger for the current request.

    Args:
        **kwargs: Key-value pairs to add to the context.
    """
    structlog.contextvars.bind_contextvars(**kwargs)


def clear_log_context() -> None:
    """Clear the log context of the current request."""
    structlog.contextvars.clear_contextvars()
