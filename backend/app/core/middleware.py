"""
Application middlewares.

Includes:
- RequestIdMiddleware: adds a trace_id to every request
- LoggingMiddleware: logs requests/responses
- TimingMiddleware: measures request duration
- PathScopedCORSMiddleware: CORSMiddleware except for the OAuth paths
"""

import re
import time
import uuid
from typing import Any

from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.logging import clear_log_context, get_logger, log_context
from app.core.redaction import logged_path, logged_query

logger = get_logger(__name__)

#: A caller's own trace id is logged and exported, so only the shapes our clients send
#: are kept: a UUID, or lowercase words and numbers joined by dashes.
_TRACE_ID = re.compile(r"[a-z0-9-]{1,64}|[0-9A-Fa-f-]{36}")


class RequestIdMiddleware(BaseHTTPMiddleware):
    """
    Middleware that adds a trace_id to every request.

    The trace_id is:
    1. Read from the X-Trace-Id header (if present)
    2. Generated automatically (if not present)
    3. Added to the response header
    4. Available as request.state.trace_id
    """

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        # Take the trace_id from the header or generate a new one
        trace_id = request.headers.get("x-trace-id") or ""
        if not _TRACE_ID.fullmatch(trace_id):
            trace_id = str(uuid.uuid4())

        # Add to the request state
        request.state.trace_id = trace_id

        # Add to the logging context
        log_context(trace_id=trace_id)

        try:
            response = await call_next(request)

            # Add the trace_id to the response header
            response.headers["X-Trace-Id"] = trace_id

            return response
        finally:
            # Clear the logging context
            clear_log_context()


class LoggingMiddleware(BaseHTTPMiddleware):
    """
    Middleware for logging requests and responses.

    Logs:
    - Method, route path and declared query names (``app.core.redaction``)
    - Status code
    - Duration
    """

    # Paths that should not be logged
    EXCLUDED_PATHS = {"/health", "/api/v1/docs", "/api/v1/openapi.json", "/favicon.ico"}

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        # Skip excluded paths
        if request.url.path in self.EXCLUDED_PATHS:
            return await call_next(request)

        start_time = time.time()
        trace_id = getattr(request.state, "trace_id", None)
        path = logged_path(request)

        # Log the request
        logger.info(
            "request_started",
            trace_id=trace_id,
            method=request.method,
            path=path,
            query=logged_query(request),
        )

        try:
            response = await call_next(request)
            duration_ms = (time.time() - start_time) * 1000

            # Log the response
            log_level = "info" if response.status_code < 400 else "warning"
            getattr(logger, log_level)(
                "request_completed",
                trace_id=trace_id,
                method=request.method,
                path=path,
                status_code=response.status_code,
                duration_ms=round(duration_ms, 2),
            )

            return response

        except Exception as e:
            duration_ms = (time.time() - start_time) * 1000

            logger.error(
                "request_failed",
                trace_id=trace_id,
                method=request.method,
                path=path,
                duration_ms=round(duration_ms, 2),
                error=str(e),
            )
            raise


class TimingMiddleware(BaseHTTPMiddleware):
    """
    Middleware that adds the X-Response-Time header.

    Useful for debugging and performance monitoring.
    """

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        start_time = time.time()

        response = await call_next(request)

        duration_ms = (time.time() - start_time) * 1000
        response.headers["X-Response-Time"] = f"{duration_ms:.2f}ms"

        return response


class PathScopedCORSMiddleware:
    """CORSMiddleware for every path except ``bypass_paths``, which reach the app
    untouched so their own route-level CORS answers (ADR 0022). core/ cannot
    import api/, so main.py passes the paths in."""

    def __init__(self, app: ASGIApp, *, bypass_paths: frozenset[str], **cors_options: Any) -> None:
        self.app = app
        self.cors = CORSMiddleware(app, **cors_options)
        self.bypass_paths = bypass_paths

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"] in self.bypass_paths:
            await self.app(scope, receive, send)
            return
        await self.cors(scope, receive, send)


def register_middlewares(app: Any) -> None:
    """
    Register all middlewares on the application.

    Order matters! Middlewares run in reverse registration order
    (last registered = first executed).

    Args:
        app: FastAPI instance.
    """
    # Execution order: Timing -> Logging -> RequestId
    app.add_middleware(TimingMiddleware)
    app.add_middleware(LoggingMiddleware)
    app.add_middleware(RequestIdMiddleware)
