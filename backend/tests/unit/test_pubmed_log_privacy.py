"""What the E-utilities client leaves in logs and traces: nothing it was asked to send.

The app's own logging set-up, at INFO and at DEBUG, with the tracing set-up and an
in-memory exporter. A query and the contact address travel in a POST body; ``httpx``
and ``httpcore`` write nothing below WARNING.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from pathlib import Path

import httpx
import logfire
import pytest
import structlog
from logfire.testing import TestExporter
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.logging import configure_logging
from app.llm import observability
from app.services.pubmed_client import PubMedClient, PubMedFetchError

_MARKER = "zz-marker-query"
_FIXTURES = Path(__file__).parents[1] / "fixtures/pubmed"
_QUIET = ("httpx", "httpcore")


@pytest.fixture(params=[False, True], ids=["info", "debug"])
def logging_set_up(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> Iterator[None]:
    """``configure_logging`` as the app runs it, undone afterwards."""
    levels = {name: logging.getLogger(name).level for name in (*_QUIET, "openai", "anthropic")}
    structlog_config = structlog.get_config()
    monkeypatch.delenv("LOGFIRE_TOKEN", raising=False)
    monkeypatch.setattr(settings, "DEBUG", request.param)
    for name in _QUIET:
        logging.getLogger(name).setLevel(logging.NOTSET)
    configure_logging()
    # The root may already have pytest's handlers, so basicConfig set no level.
    caplog.set_level(logging.DEBUG if request.param else logging.INFO)
    yield
    structlog.configure(**structlog_config)
    for name, level in levels.items():
        logging.getLogger(name).setLevel(level)


def _answering(case: str) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if case == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if case == "error":
            return httpx.Response(200, content=(_FIXTURES / "esearch_error.json").read_bytes())
        if case == "429":
            return httpx.Response(429, content=(_FIXTURES / "rate_limited.json").read_bytes())
        if request.url.path.endswith("efetch.fcgi"):
            return httpx.Response(200, content=(_FIXTURES / "efetch_batch.xml").read_bytes())
        return httpx.Response(200, content=(_FIXTURES / "esearch_ok.json").read_bytes())

    return httpx.MockTransport(handler)


async def _no_sleep(_seconds: float) -> None:
    return None


@pytest.mark.usefixtures("logging_set_up")
@pytest.mark.parametrize("call", ["esearch", "efetch"])
async def test_what_is_sent_is_in_no_log_and_no_span(
    caplog: pytest.LogCaptureFixture, call: str
) -> None:
    exporter = TestExporter()
    observability.configure_observability(
        service_name="test", span_processors=[SimpleSpanProcessor(exporter)]
    )
    cases = ["200", "429", "timeout", "error"] if call == "esearch" else ["200", "429", "timeout"]
    outcomes: list[str] = []

    with capture_logs() as logs:
        for case in cases:
            client = PubMedClient(
                email=_MARKER if call == "efetch" else "dev@prumo.test",
                transport=_answering(case),
                sleep=_no_sleep,
                max_attempts=2,
            )
            try:
                with logfire.span("probe"):
                    if call == "esearch":
                        await client.esearch(_MARKER, limit=10)
                    else:
                        await client.efetch(["42908551"])
                outcomes.append("answered")
            except PubMedFetchError:
                outcomes.append("failed")

    assert outcomes == ["answered"] + ["failed"] * (len(cases) - 1)
    spans = exporter.exported_spans_as_dict(_include_pending_spans=True)
    assert spans
    assert _MARKER not in repr(spans)
    assert _MARKER not in repr(logs)
    assert _MARKER not in caplog.text + repr([record.__dict__ for record in caplog.records])
    chatty = [
        (record.name, record.getMessage())
        for record in caplog.records
        if record.name.split(".")[0] in _QUIET and record.levelno < logging.WARNING
    ]
    assert chatty == []
