"""Logfire bootstrap — the single place that wires LLM observability.

Inert without LOGFIRE_TOKEN: ``send_to_logfire="if-token-present"`` makes
every span a local no-op in dev, CI, and tests. The SDK emits pure OTel
(GenAI semconv); switching backends later means pointing
OTEL_EXPORTER_OTLP_ENDPOINT elsewhere, with no code change."""

from contextlib import AbstractContextManager
from typing import Any

import logfire
from fastapi import FastAPI, Request, WebSocket

#: Routes whose arguments hold private text: none of them goes into the request trace.
_PRIVATE_ROUTES = ("/projects/{project_id}/protocol/draft",)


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


def _traced_arguments(
    request: Request | WebSocket, attributes: dict[str, Any]
) -> dict[str, Any] | None:
    """A request's arguments as its span records them; ``None`` records nothing.

    By route, not by value: a refused body reaches the trace as the ``input`` of its errors.
    """
    route = getattr(request.scope.get("route"), "path", "")
    return None if route.endswith(_PRIVATE_ROUTES) else attributes


def instrument_api(app: FastAPI) -> AbstractContextManager[None]:
    """Trace the API's requests. The returned context manager undoes it."""
    return logfire.instrument_fastapi(app, request_attributes_mapper=_traced_arguments)
