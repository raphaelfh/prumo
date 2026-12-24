"""Reading a request body under a size cap, before anything parses it.

``read_body`` and ``replay`` are the ASGI halves; ``capped_route`` puts them in
front of a FastAPI route. A dependency would be too late (FastAPI reads the
body first), and an error raised inside ``receive`` comes out as a 400.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import TYPE_CHECKING, Any

from fastapi import Request, Response, status
from fastapi.routing import APIRoute
from mcp.server.transport_security import DEFAULT_MAX_REQUEST_BODY_SIZE

from app.core.error_handler import AppError
from app.schemas.common import ApiErrorCode

if TYPE_CHECKING:
    from starlette.types import Message, Receive


async def read_body(
    receive: Receive, max_size: int = DEFAULT_MAX_REQUEST_BODY_SIZE
) -> bytes | None:
    """The whole request body, or ``None`` once it exceeds ``max_size``."""
    chunks: list[bytes] = []
    size = 0
    while True:
        message = await receive()
        if message["type"] != "http.request":
            break
        chunk = message.get("body", b"")
        size += len(chunk)
        if size > max_size:
            return None
        chunks.append(chunk)
        if not message.get("more_body", False):
            break
    return b"".join(chunks)


def replay(body: bytes, receive: Receive) -> Receive:
    """A ``receive`` that yields ``body`` once, then delegates to ``receive``."""
    sent = False

    async def replayed() -> Message:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replayed


def _too_large(max_bytes: int) -> AppError:
    return AppError(
        code=ApiErrorCode.PAYLOAD_TOO_LARGE.value,
        message=f"The request body is over {max_bytes} bytes.",
        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
    )


def capped_route(max_bytes: int) -> type[APIRoute]:
    """A route class that answers 413 for a body over ``max_bytes``, declared or streamed."""

    class CappedRoute(APIRoute):
        def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
            handler = super().get_route_handler()

            async def capped(request: Request) -> Response:
                declared = request.headers.get("content-length", "")
                if declared.isdigit() and int(declared) > max_bytes:
                    raise _too_large(max_bytes)
                body = await read_body(request.receive, max_bytes)
                if body is None:
                    raise _too_large(max_bytes)
                return await handler(Request(request.scope, replay(body, request.receive)))

            return capped

    return CappedRoute
