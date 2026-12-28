"""The log lines of production: one JSON object per line, on stdout.

Apart from ``app.core.logging`` because gunicorn's master uses it too, and must not load
the app for it (``app.utils.gunicorn_logger``).
"""

from __future__ import annotations

import logging
import sys
import traceback
from types import TracebackType

import structlog
from structlog.types import EventDict, Processor, WrappedLogger

#: The most of one text in a line. Docker cuts a line at 16 KB, and a cut line is no JSON.
MAX_TEXT = 7_000
_HEAD = 2_000
#: A statement or a document in an error's message is one very long line of the traceback.
_MAX_TRACEBACK_LINE = 500
#: The innermost ones of each exception: what formatting them costs is spent on the event loop.
_MAX_FRAMES = 50


def _plain_traceback(
    exc_info: tuple[type[BaseException], BaseException, TracebackType | None],
) -> str:
    """The traceback as Python writes it, without local values."""
    lines = "".join(traceback.format_exception(*exc_info, limit=-_MAX_FRAMES)).splitlines()
    return "\n".join(
        line if len(line) <= _MAX_TRACEBACK_LINE else f"{line[:_MAX_TRACEBACK_LINE]}..."
        for line in lines
    )


#: Before the record leaves the logger, so that no handler formats an exception by itself.
render_traceback = structlog.processors.ExceptionRenderer(_plain_traceback)

#: What a record of the standard library gets before it is rendered. Its ``extra`` is left
#: out on purpose: Celery puts the arguments of a task there.
FOREIGN_PRE_CHAIN: tuple[Processor, ...] = (
    structlog.contextvars.merge_contextvars,
    structlog.stdlib.add_log_level,
    structlog.stdlib.add_logger_name,
    structlog.processors.TimeStamper(fmt="iso"),
    render_traceback,
)


def _bounded(text: str) -> str:
    left_out = len(text) - MAX_TEXT
    if left_out <= 0:
        return text
    return f"{text[:_HEAD]}\n... {left_out} characters left out ...\n{text[_HEAD + left_out :]}"


def _bound_texts(_logger: WrappedLogger, _name: str, event_dict: EventDict) -> EventDict:
    """Keep the start and the end of a long text: an error's, or a traceback in a message."""
    return {
        key: _bounded(value) if isinstance(value, str) else value
        for key, value in event_dict.items()
    }


def json_handler() -> logging.Handler:
    """A handler that prints each record, of structlog or not, as one JSON object."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        structlog.stdlib.ProcessorFormatter(
            foreign_pre_chain=FOREIGN_PRE_CHAIN,
            processors=[
                structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                _bound_texts,
                structlog.processors.JSONRenderer(),
            ],
        )
    )
    return handler
