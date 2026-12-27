"""What the console prints for an error in DEBUG."""

import sys

import pytest
import structlog

from app.core import logging as app_logging


def test_a_debug_traceback_is_plain_and_holds_no_local_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The default draws each frame with its locals: seconds of work on the event loop, for
    one error, in which no request is answered."""
    configured: dict = {}
    monkeypatch.setattr(app_logging.settings, "DEBUG", True)
    monkeypatch.setattr(structlog, "configure", lambda **kwargs: configured.update(kwargs))
    app_logging.configure_logging()

    def fails() -> None:
        in_the_frame = "a local " + "value"
        raise RuntimeError("boom " + str(len(in_the_frame)))

    try:
        fails()
    except RuntimeError:
        line = configured["processors"][-1](
            None, "error", {"event": "unhandled_exception", "exc_info": sys.exc_info()}
        )
    assert "RuntimeError: boom 13" in line
    assert "a local value" not in line
