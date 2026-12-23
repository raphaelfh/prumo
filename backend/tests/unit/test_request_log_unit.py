"""The request log line and the trace id it carries."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from structlog.testing import capture_logs

from app.core.middleware import register_middlewares


def _app() -> FastAPI:
    app = FastAPI()
    register_middlewares(app)

    @app.get("/things/{thing_id}")
    async def things(
        thing_id: str, search: str = "", page: int = 1, of: UUID | None = None
    ) -> None:
        del thing_id, search, page, of

    return app


async def _get(path: str, **kwargs: object) -> tuple[dict[str, object], str]:
    transport = ASGITransport(app=_app())
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        with capture_logs() as logs:
            response = await client.get(path, **kwargs)  # type: ignore[arg-type]
    (started,) = [e for e in logs if e["event"] == "request_started"]
    return started, response.headers["x-trace-id"]


async def test_the_log_keeps_declared_names_and_the_values_that_cannot_be_prose() -> None:
    thing, of = str(uuid4()), str(uuid4())

    started, _ = await _get(
        f"/things/{thing}", params={"search": "typed", "page": "3", "of": of, "typed": "typed"}
    )

    assert started["path"] == f"/things/{thing}"
    assert started["query"] == {"search": None, "page": "3", "of": of}


@pytest.mark.parametrize(
    ("path", "logged"),
    [("/things/typed words", "/things/{thing_id}"), ("/typed/words", "*")],
)
async def test_a_path_that_holds_words_is_logged_by_its_route(path: str, logged: str) -> None:
    started, _ = await _get(path)

    assert started["path"] == logged


@pytest.mark.parametrize("sent", [str(uuid4()), "trace-1766000000000-1a2b3c4d", "e2e-cross-422"])
async def test_a_trace_id_of_a_known_shape_is_kept(sent: str) -> None:
    _, trace_id = await _get("/things/1", headers={"X-Trace-Id": sent})

    assert trace_id == sent


@pytest.mark.parametrize("sent", ["typed words", "Typed", "a" * 65, "x=y"])
async def test_any_other_trace_id_is_replaced(sent: str) -> None:
    _, trace_id = await _get("/things/1", headers={"X-Trace-Id": sent})

    assert UUID(trace_id)


async def test_a_mounted_app_is_logged_as_no_route_and_still_answers() -> None:
    app = _app()
    app.mount("/files", FastAPI())
    transport = ASGITransport(app=app)

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        with capture_logs() as logs:
            response = await client.get("/files/typed words")

    assert response.status_code == 404
    assert [e["path"] for e in logs if e["event"].startswith("request_")] == ["*", "*"]
