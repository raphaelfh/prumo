"""
Logging Configuration.

Configures structured logging with structlog for:
- JSON logs in production
- Colored logs in development
- Automatic context (trace_id, user_id, etc.)
"""

import logging
import os
import sys
from typing import Any

import structlog
from structlog.types import Processor

from app.core.config import settings


def configure_logging() -> None:
    """
    Configure structured logging for the application.

    In DEBUG: colored logs formatted for the console.
    In production: JSON logs for automated parsing.
    """
    # Shared processors
    shared_processors: list[Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.PositionalArgumentsFormatter(),
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.StackInfoRenderer(),
        structlog.processors.UnicodeDecoder(),
    ]

    if os.getenv("LOGFIRE_TOKEN"):
        # Mirrors every structlog event into the active Logfire trace so
        # extraction logs and LLM spans correlate. Gated on the token so
        # local/CI logging behavior is byte-identical to before.
        import logfire

        shared_processors.append(logfire.StructlogProcessor())

    if settings.DEBUG:
        # Development: colored logs
        processors: list[Processor] = [
            *shared_processors,
            # The default traceback draws every frame with its local values. That takes
            # seconds, on the event loop: one error, and no request is answered meanwhile.
            structlog.dev.ConsoleRenderer(
                colors=True, exception_formatter=structlog.dev.plain_traceback
            ),
        ]
    else:
        # Production: JSON logs
        processors = [
            *shared_processors,
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(),
        ]

    structlog.configure(
        processors=processors,
        wrapper_class=structlog.stdlib.BoundLogger,
        context_class=dict,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )

    # Configure stdlib logging
    logging.basicConfig(
        format="%(message)s",
        stream=sys.stdout,
        level=logging.DEBUG if settings.DEBUG else logging.INFO,
    )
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
