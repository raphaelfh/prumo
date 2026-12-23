"""No route's request trace holds what a caller sent: not in a body, not in a query string.

The real app with the tracing its lifespan installs, walked route by route. Endpoint bodies
are stubbed and the database is a mock: what is under test is what the tracing records of a
request, which happens before the endpoint runs.
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient
from logfire.testing import CaptureLogfire
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request
from structlog.testing import capture_logs

from app.core.deps import get_db, get_supabase
from app.core.security import TokenPayload, get_current_user
from app.llm import observability
from app.main import create_app
from app.utils.rate_limiter import limiter

_MARKER = "PRIVATE-MARKER-9c1d"


def _value(schema: dict[str, Any], defs: dict[str, Any], depth: int = 0) -> Any:
    """A value of ``schema`` with the marker in every string that can carry it."""
    if "$ref" in schema:
        return _value(defs[schema["$ref"].rsplit("/", 1)[-1]], defs, depth + 1)
    for key in ("anyOf", "oneOf", "allOf"):
        if key in schema:
            options = [s for s in schema[key] if s.get("type") != "null"]
            return _value(options[0], defs, depth + 1) if options else None
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    kind = schema.get("type")
    if kind == "object" or "properties" in schema:
        if "properties" in schema and depth < 7:
            return {k: _value(v, defs, depth + 1) for k, v in schema["properties"].items()}
        extra = schema.get("additionalProperties")
        nested = _value(extra, defs, depth + 1) if isinstance(extra, dict) and extra else _MARKER
        return {_MARKER: nested}
    if kind == "array":
        return [_value(schema.get("items") or {"type": "string"}, defs, depth + 1)]
    if kind in ("integer", "number"):
        return schema.get("minimum", 1)
    if kind == "boolean":
        return True
    formats = {"uuid": str(uuid4()), "date": "2026-01-01", "date-time": "2026-01-01T00:00:00Z"}
    if schema.get("format") in formats:
        return formats[schema["format"]]
    text = _MARKER.ljust(schema.get("minLength", 0), "x")
    return text[: schema.get("maxLength", len(text))] if "maxLength" in schema else text


def _bodies(content: dict[str, Any], defs: dict[str, Any]) -> list[dict[str, Any]]:
    """One body shaped as the route asks, and the ways of getting it wrong."""
    as_json = {"content-type": "application/json"}
    if "application/json" not in content:
        form = {"data": {"field": _MARKER}, "files": {"file": (f"{_MARKER}.pdf", b"x")}}
        return [form]
    valid = _value(content["application/json"]["schema"], defs)
    wrong = (
        {**{k: [{_MARKER: _MARKER}] for k in valid}, _MARKER: _MARKER}
        if isinstance(valid, dict)
        else {_MARKER: _MARKER}
    )
    return [
        {"content": json.dumps(valid), "headers": as_json},
        {"content": json.dumps(wrong), "headers": as_json},
        {"content": json.dumps(_MARKER), "headers": as_json},
        {"content": f'{{"a": "{_MARKER}', "headers": as_json},
        {"content": _MARKER, "headers": {"content-type": "text/plain"}},
    ]


@pytest_asyncio.fixture
async def traced(capfire: CaptureLogfire) -> AsyncIterator[tuple[FastAPI, AsyncClient]]:
    del capfire  # requested first: the tracing below must report to it
    app = create_app()

    async def stub(**_values: Any) -> None:
        raise HTTPException(status_code=418)  # answers at once, whatever the response model

    for route in app.routes:
        if isinstance(route, APIRoute):
            route.dependant.call = stub
    db = AsyncMock(spec=AsyncSession)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_supabase] = lambda: MagicMock()
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(uuid4()), email="a@b.test", role="authenticated", aal="aal1"
    )
    with observability.instrument_api(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield app, client


async def test_no_route_records_what_was_sent(
    traced: tuple[FastAPI, AsyncClient], capfire: CaptureLogfire
) -> None:
    app, client = traced
    spec = app.openapi()
    defs = spec["components"]["schemas"]
    leaks: list[str] = []
    silent: list[str] = []
    bodies_walked = 0
    for path, operations in spec["paths"].items():
        for method, operation in operations.items():
            parameters = operation.get("parameters", [])
            content = operation.get("requestBody", {}).get("content")
            query = {p["name"]: _MARKER for p in parameters if p["in"] == "query"}
            query["search"] = _MARKER
            url = re.sub(r"\{\w+\}", lambda _: str(uuid4()), path)
            bodies = _bodies(content, defs) if content else [{}]
            bodies_walked += bool(content)
            recorded = False
            for body in bodies:
                capfire.exporter.clear()
                limiter.reset()
                await client.request(method.upper(), url, params=query, **body)
                spans = capfire.exporter.exported_spans_as_dict()
                recorded |= "fastapi.arguments." in repr(spans)
                if _MARKER in repr(spans):
                    leaks.append(f"{method.upper()} {path}")
            if content and not recorded:
                silent.append(f"{method.upper()} {path}")

    assert bodies_walked > 30
    assert not silent, f"nothing recorded, so nothing was tested: {silent}"
    assert not leaks, sorted(set(leaks))


async def test_the_trace_keeps_names_path_ids_and_where_a_body_was_wrong(
    traced: tuple[FastAPI, AsyncClient], capfire: CaptureLogfire
) -> None:
    _app, client = traced
    project = str(uuid4())

    await client.post(
        f"/api/v1/projects/{project}/protocol/draft", json={"text": 1, _MARKER: _MARKER}
    )

    (root,) = [s for s in capfire.exporter.exported_spans_as_dict() if s["parent"] is None]
    attributes = root["attributes"]
    values = json.loads(attributes["fastapi.arguments.values"])
    assert values["project_id"] == project
    assert set(values) >= {"project_id", "db", "manager"}
    assert all(v is None for k, v in values.items() if k != "project_id")
    errors = json.loads(attributes["fastapi.arguments.errors"])
    assert {"type": "string_type", "loc": ["body", "text"]} in errors
    assert {"type": "extra_forbidden", "loc": ["body", "*"]} in errors


@pytest.mark.parametrize("path", ["/", "/mcp", "/no-such-route"])
async def test_a_query_string_is_in_neither_the_trace_nor_the_request_log(
    traced: tuple[FastAPI, AsyncClient], capfire: CaptureLogfire, path: str
) -> None:
    """The routes the walk above does not reach."""
    _app, client = traced

    with capture_logs() as logs:
        await client.get(path, params={"q": _MARKER})

    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and logs
    assert _MARKER not in repr(spans) + repr(logs)


_APP = create_app()
_API_ROUTES = [r for r in _APP.routes if isinstance(r, APIRoute)]


@pytest.mark.parametrize("route", _API_ROUTES, ids=lambda r: f"{sorted(r.methods)[0]} {r.path}")
def test_no_route_is_given_its_values_back(route: APIRoute) -> None:
    """A route excepted from the rule fails here by its own name."""
    request = Request(
        {"type": "http", "app": _APP, "route": route, "path_params": {}, "headers": []}
    )
    other_id: UUID = uuid4()

    traced_as = observability._traced_arguments(
        request,
        {
            "values": {"body": _MARKER, "user": other_id},
            "errors": [
                {"type": "x", "loc": ("body", _MARKER), "msg": _MARKER, "input": _MARKER},
            ],
        },
    )

    assert _MARKER not in repr(traced_as)
    assert str(other_id) not in repr(traced_as)
