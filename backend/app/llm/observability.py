"""Logfire bootstrap — the single place that wires observability.

Inert without LOGFIRE_TOKEN: ``send_to_logfire="if-token-present"`` makes
every span a local no-op in dev, CI, and tests. The SDK emits pure OTel
(GenAI semconv); switching backends later means pointing
OTEL_EXPORTER_OTLP_ENDPOINT elsewhere, with no code change.

A request trace holds nothing the caller typed: no argument value but the UUIDs of the
path, no input or message of a refused request, no query string."""

from contextlib import AbstractContextManager
from typing import Any
from uuid import UUID

import logfire
from fastapi import FastAPI, Request, WebSocket
from opentelemetry.trace import Span
from starlette.types import Scope


def configure_observability(*, service_name: str) -> None:
    logfire.configure(
        service_name=service_name,
        send_to_logfire="if-token-present",
        console=False,
    )
    logfire.instrument_pydantic_ai()
    # Producer AND worker side: both processes call this so enqueue → task
    # execution stitches into one distributed trace.
    logfire.instrument_celery()


def _schema_names(node: Any) -> set[str]:
    """Every parameter and property name the API declares."""
    if isinstance(node, list):
        return set().union(*map(_schema_names, node))
    if not isinstance(node, dict):
        return set()
    names = set(node.get("properties", ()))
    if "in" in node and "name" in node:
        names.add(node["name"])
    return names.union(*map(_schema_names, node.values()))


def _traced_arguments(request: Request | WebSocket, attributes: dict[str, Any]) -> dict[str, Any]:
    """What a request span records of its arguments: their names, and where they were wrong."""
    path = request.path_params
    errors = attributes.get("errors", [])
    # A location can hold a key the caller made up: only declared names are kept.
    declared = _schema_names(request.app.openapi()) | {"body"} if errors else set()
    return {
        "values": {
            name: str(value) if isinstance(value, UUID) and name in path else None
            for name, value in attributes.get("values", {}).items()
        },
        "errors": [
            {
                "type": error.get("type"),
                "loc": [
                    part if isinstance(part, int) or part in declared else "*"
                    for part in error.get("loc", ())
                ],
            }
            for error in errors
        ],
    }


def _without_query(span: Span, scope: Scope) -> None:
    """A search box puts what was typed in the query string, and the span records the URL."""
    if not scope.get("query_string") or not span.is_recording():
        return
    recorded = getattr(span, "attributes", None) or {}
    for key in ("http.url", "url.full", "http.target"):
        if key in recorded:
            span.set_attribute(key, str(recorded[key]).partition("?")[0])
    if "url.query" in recorded:
        span.set_attribute("url.query", "")


def instrument_api(app: FastAPI) -> AbstractContextManager[None]:
    """Trace the API's requests. The returned context manager undoes it."""
    return logfire.instrument_fastapi(
        app,
        request_attributes_mapper=_traced_arguments,
        server_request_hook=_without_query,
    )
