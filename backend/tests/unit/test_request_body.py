"""``capped_route``: a body over the cap is refused before the handler parses it."""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
from fastapi import APIRouter, FastAPI, Request
from httpx import ASGITransport, AsyncClient, Response

from app.core.error_handler import register_exception_handlers
from app.utils.request_body import capped_route


async def _post(content: bytes | AsyncIterator[bytes]) -> Response:
    router = APIRouter(route_class=capped_route(30))

    @router.post("/echo")
    async def echo(request: Request) -> dict[str, str]:
        return {"body": (await request.body()).decode()}

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.post("/echo", content=content)


async def _chunks(*chunks: bytes) -> AsyncIterator[bytes]:
    for chunk in chunks:
        yield chunk


@pytest.mark.parametrize("streamed", [False, True])
async def test_a_body_over_the_cap_is_413(streamed: bool) -> None:
    content = _chunks(b"x" * 20, b"y" * 20) if streamed else b"x" * 31

    response = await _post(content)

    assert ("content-length" in response.request.headers) is not streamed
    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


async def test_a_declared_length_over_the_cap_is_refused_unread() -> None:
    read: list[bytes] = []

    async def body() -> AsyncIterator[bytes]:
        read.append(b"x")
        yield b"x"

    router = APIRouter(route_class=capped_route(30))

    @router.post("/echo")
    async def echo() -> None: ...

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/echo", content=body(), headers={"content-length": "31"})

    assert response.status_code == 413, response.text
    assert read == []


async def test_a_small_body_reaches_the_handler_whole() -> None:
    response = await _post(_chunks(b"a" * 15, b"b" * 15))

    assert response.json() == {"body": "a" * 15 + "b" * 15}
