"""Logfire bootstrap — the single place that wires observability.

Inert without LOGFIRE_TOKEN: ``send_to_logfire="if-token-present"`` makes
every span a local no-op in dev, CI, and tests. The SDK emits pure OTel
(GenAI semconv); switching backends later means pointing
OTEL_EXPORTER_OTLP_ENDPOINT elsewhere, with no code change.

What a span leaves out, so that it does not hold what a caller typed:

- request arguments: names and path UUIDs only, and of a refused request the type and
  place of each error;
- the URL: the route's template (``/*`` for no route), no query string;
- exceptions, on any span or task: the type and the code locations, no message, no source;
- baggage.

What it does NOT cover: prompts and completions of the AI calls (the protocol draft's
are left out where it is made), the fields of a log line (``detail=`` and ``error=``
quote what they were raised with), and request headers such as the user agent and host.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import logfire
from fastapi import FastAPI, Request, WebSocket
from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.sdk.trace import Event, ReadableSpan, Span, SpanProcessor
from opentelemetry.trace import Status
from starlette.types import Scope

from app.core.redaction import cleaned_errors

_FRAME = re.compile(r'^ *File "(?P<file>[^"]+)", line \d+, in [\w<>]+$')
#: What an ``ExceptionGroup`` draws left of its lines, and the rule between its members.
_GROUP_MARGIN = re.compile(r"^ *[|+] ")
_GROUP_RULE = re.compile(r"^ *\+[-+]")
_TYPE_LINE = re.compile(r"([A-Za-z_][\w.<>]*)(?::|$)")
#: The lines of a traceback after which frames and a type line follow.
_BLOCK_STARTS = (
    "Traceback (most recent call last):",
    "Exception Group Traceback (most recent call last):",
    "The above exception was the direct cause of the following exception:",
    "During handling of the above exception, another exception occurred:",
)
#: Attributes that are a message: Celery's retry reason and Logfire's copy of the
#: errors of a ``ValidationError``, input included.
_MESSAGES = ("celery.reason", "exception.logfire.data")


def _code_locations(stacktrace: str) -> str:
    """The frames of a traceback and the type of each exception in it.

    Only the first unindented line after the frames is read as a type: what follows it is
    the message. A message cannot pass for a frame either, whose file would have to exist.
    """
    kept: list[str] = []
    in_block = True
    for line in stacktrace.splitlines():
        if _GROUP_RULE.match(line):
            in_block = True
            continue
        body = _GROUP_MARGIN.sub("", line)
        if body in _BLOCK_STARTS:
            in_block = True
        elif not in_block or not body:
            continue
        elif (frame := _FRAME.match(body)) and Path(frame["file"]).is_file():
            kept.append(body.strip())
        elif kind := _TYPE_LINE.match(body):
            kept.append(f"{kind[1]}:")
            in_block = False
    return "\n".join(kept)


def _without_message(event: Event) -> Event:
    if event.name != "exception":
        return event
    attributes = dict(event.attributes or {})
    for key in ("exception.message", *_MESSAGES):
        attributes.pop(key, None)
    stacktrace = attributes.get("exception.stacktrace")
    if stacktrace is not None:
        attributes["exception.stacktrace"] = _code_locations(str(stacktrace))
    return Event(event.name, attributes, event.timestamp)


def _route_url_only(span: trace.Span, _scope: Scope | None = None) -> None:
    """Put the route's template where the span has the URL.

    Run twice: when the span starts, for the pending span exported from that, and as the
    request hook, after the ASGI instrumentation has written the URL a second time.
    """
    recorded = getattr(span, "attributes", None) or {}
    path = recorded.get("http.route") or "/*"
    for key in ("http.url", "url.full"):
        if key in recorded:
            url = urlsplit(str(recorded[key]))
            span.set_attribute(key, f"{url.scheme}://{url.netloc}{path}")
    for key in ("http.target", "url.path"):
        if key in recorded:
            span.set_attribute(key, path)
    if "url.query" in recorded:
        span.set_attribute("url.query", "")


class _WithoutTypedText(SpanProcessor):
    """Cleans each span before any exporter has it.

    ``on_start`` covers the pending span, which is exported from what a span starts
    with; ``on_end`` covers what is recorded while it runs.
    """

    def on_start(self, span: Span, parent_context: Context | None = None) -> None:
        del parent_context  # the SDK passes it by name
        _route_url_only(span)

    def on_end(self, span: ReadableSpan) -> None:
        # The SDK has no public way to change an ended span; every exporter after this
        # processor is handed this same object.
        span._events = [_without_message(event) for event in span.events]
        span._attributes = {
            key: value for key, value in (span.attributes or {}).items() if key not in _MESSAGES
        }
        description = span.status.description
        if description:
            # "Type: message" from the recording of an exception; anything else is text.
            kind = description.partition(":")[0]
            raised = {
                str((event.attributes or {}).get("exception.type", "")).rsplit(".", 1)[-1]
                for event in span.events
                if event.name == "exception"
            }
            span._status = Status(span.status.status_code, kind if kind in raised else None)


def configure_observability(
    *, service_name: str, span_processors: Sequence[SpanProcessor] = ()
) -> None:
    logfire.configure(
        service_name=service_name,
        send_to_logfire="if-token-present",
        console=False,
        add_baggage_to_attributes=False,
        # First, so that it has run when an exporter reads the span.
        additional_span_processors=[_WithoutTypedText(), *span_processors],
    )
    logfire.instrument_pydantic_ai()
    # Producer AND worker side: both processes call this so enqueue → task
    # execution stitches into one distributed trace.
    logfire.instrument_celery()


def _traced_arguments(request: Request | WebSocket, attributes: dict[str, Any]) -> dict[str, Any]:
    """What a request span records of its arguments: their names, and where they were wrong."""
    path = request.path_params
    return {
        "values": {
            name: str(value) if isinstance(value, UUID) and name in path else None
            for name, value in attributes.get("values", {}).items()
        },
        "errors": cleaned_errors(request.app, attributes.get("errors", [])),
    }


def instrument_api(app: FastAPI) -> AbstractContextManager[None]:
    """Trace the API's requests. The returned context manager undoes it."""
    return logfire.instrument_fastapi(
        app,
        request_attributes_mapper=_traced_arguments,
        server_request_hook=_route_url_only,
    )
