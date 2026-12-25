"""What a client to an outside service may leave in logs and traces: nothing it was sent."""

from __future__ import annotations

import logging
from collections.abc import MutableMapping, Sequence
from typing import Any

import pytest
from logfire.testing import TestExporter
from opentelemetry.sdk.trace.export import SimpleSpanProcessor

from app.llm import observability

#: The HTTP libraries, which write each request's URL below WARNING.
QUIET_LOGGERS = ("httpx", "httpcore")


def span_exporter() -> TestExporter:
    """The app's tracing set-up, exporting to memory."""
    exporter = TestExporter()
    observability.configure_observability(
        service_name="test", span_processors=[SimpleSpanProcessor(exporter)]
    )
    return exporter


def assert_sent_nowhere(
    marker: str,
    exporter: TestExporter,
    logs: Sequence[MutableMapping[str, Any]],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """``marker`` is in no span and no log, and the HTTP libraries stayed quiet."""
    spans = exporter.exported_spans_as_dict(_include_pending_spans=True)
    assert spans
    assert marker not in repr(spans)
    assert marker not in repr(logs)
    assert marker not in caplog.text + repr([record.__dict__ for record in caplog.records])
    chatty = [
        (record.name, record.getMessage())
        for record in caplog.records
        if record.name.split(".")[0] in QUIET_LOGGERS and record.levelno < logging.WARNING
    ]
    assert chatty == []
