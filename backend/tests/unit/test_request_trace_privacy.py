"""Traces hold nothing a caller typed: what ``app.llm.observability`` states, tested.

Two views. The real app with the production set-up, walked route by route, endpoint bodies
stubbed and the database a mock: what is recorded of a request before the endpoint runs.
And the leaking shapes one by one, in a subprocess that exports to a fake Logfire
(``tests/fakes/trace_export_probe``).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import traceback
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import logfire
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient
from logfire.testing import TestExporter
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.trace import Status, StatusCode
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


@pytest.fixture
def exporter() -> TestExporter:
    """The production set-up, with an exporter that also receives pending spans."""
    captured = TestExporter()
    observability.configure_observability(
        service_name="test", span_processors=[SimpleSpanProcessor(captured)]
    )
    return captured


def _spans(exporter: TestExporter) -> list[dict[str, Any]]:
    return exporter.exported_spans_as_dict(_include_pending_spans=True)


@pytest_asyncio.fixture
async def traced(exporter: TestExporter) -> AsyncIterator[tuple[FastAPI, AsyncClient]]:
    del exporter  # configured first: the instrumentation below must report to it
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
    traced: tuple[FastAPI, AsyncClient], exporter: TestExporter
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
                exporter.clear()
                limiter.reset()
                with capture_logs() as logs:
                    await client.request(method.upper(), url, params=query, **body)
                spans = _spans(exporter)
                recorded |= "fastapi.arguments." in repr(spans)
                if _MARKER in repr(spans):
                    leaks.append(f"{method.upper()} {path}: span")
                if _MARKER in repr(logs):
                    leaks.append(f"{method.upper()} {path}: log")
            if content and not recorded:
                silent.append(f"{method.upper()} {path}")

    assert bodies_walked > 30
    assert not silent, f"nothing recorded, so nothing was tested: {silent}"
    assert not leaks, sorted(set(leaks))


async def test_the_trace_keeps_names_path_ids_and_where_a_body_was_wrong(
    traced: tuple[FastAPI, AsyncClient], exporter: TestExporter
) -> None:
    _app, client = traced
    project = str(uuid4())

    await client.post(
        f"/api/v1/projects/{project}/protocol/draft", json={"text": 1, _MARKER: _MARKER}
    )

    (root,) = [s for s in exporter.exported_spans_as_dict() if s["parent"] is None]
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
    traced: tuple[FastAPI, AsyncClient], exporter: TestExporter, path: str
) -> None:
    """The routes the walk above does not reach."""
    _app, client = traced

    with capture_logs() as logs:
        await client.get(path, params={"q": _MARKER})

    spans = _spans(exporter)
    assert spans and logs
    assert _MARKER not in repr(spans) + repr(logs)


#: A path parameter that is free text ends up in a span's URL and in the log line. Each one
#: allowed here says why it holds nothing private.
_JOB_ID = "a task id the server minted; the log keeps it only when it is a UUID"
_FREE_PATH_PARAMETERS: dict[tuple[str, str], str] = {
    (f"/api/v1/{route}", "job_id"): _JOB_ID
    for route in (
        "articles-export/status/{job_id}",
        "articles-export/status/{job_id}/cancel",
        "extraction/sections/status/{job_id}",
        "projects/{project_id}/extraction-export/status/{job_id}",
        "projects/{project_id}/extraction-export/status/{job_id}/cancel",
    )
}


def test_no_path_parameter_is_free_text() -> None:
    spec = create_app().openapi()
    free = set()
    for path, operations in spec["paths"].items():
        for operation in operations.values():
            for parameter in operation.get("parameters", []):
                schema = parameter["schema"]
                if "$ref" in schema:
                    schema = spec["components"]["schemas"][schema["$ref"].rsplit("/", 1)[-1]]
                closed = (
                    schema.get("format") == "uuid"
                    or schema.get("type") == "integer"
                    or "enum" in schema
                )
                if parameter["in"] == "path" and not closed:
                    free.add((path, parameter["name"]))

    assert free == set(_FREE_PATH_PARAMETERS)


#: Cases where the route itself quotes the body: the span is clean, but the answer and the
#: log line are the route's own duty (``detail=`` and ``error=str(e)`` still do it in places).
_ROUTE_QUOTES = {"http_exception_quoting", "raised_exception", "validation_in_route"}
_CASES = [
    "query",
    "oauth_query",
    "unknown_path",
    "bad_path_uuid",
    "baggage_header",
    "trace_id_header",
    "credential_headers",
    "extra_key_422",
    "zotero_missing_field",
    *sorted(_ROUTE_QUOTES),
    "mcp_tool_failure",
    "task_failure",
]


#: What the probe's own routes answer when their code really ran.
_STATUS = {"http_exception_quoting": 400, "raised_exception": 500, "validation_in_route": 500}


@pytest.fixture(scope="module")
def exported() -> dict[str, Any]:
    backend = Path(__file__).resolve().parents[2]
    done = subprocess.run(
        [sys.executable, "-m", "tests.fakes.trace_export_probe"],
        cwd=backend,
        env={**os.environ, "PYTHONPATH": str(backend)},
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert done.returncode == 0, done.stderr[-4000:]
    return json.loads(done.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize("name", _CASES)
def test_what_is_exported_has_no_marker(exported: dict[str, Any], name: str) -> None:
    case = exported[name]
    assert case["spans"] > 0, case
    assert case["status"] == _STATUS.get(name, case["status"]), "the case did not reach the code"
    quoted_by_the_route = name in _ROUTE_QUOTES | {"mcp_tool_failure", "task_failure"}
    found = [
        hit
        for hit in case["found"]
        # The two fields the app's own log lines fill with what they were raised with.
        if not (
            quoted_by_the_route
            and hit["type"] == "log"
            and hit["where"] in ("attribute detail", "attribute error")
        )
    ]
    assert found == []
    if not quoted_by_the_route:
        assert not case["printed"]


def _fail(message: str) -> None:
    raise KeyError(message)


def test_a_traceback_keeps_the_frames_and_types_of_a_group_and_of_each_cause() -> None:
    try:
        try:
            try:
                _fail(_MARKER)
            except KeyError as inner:
                raise ExceptionGroup(_MARKER, [inner, OSError(_MARKER)]) from None
        except ExceptionGroup as group:
            raise RuntimeError(f"{_MARKER}\nSecondLine: {_MARKER}\n{_MARKER}") from group
    except RuntimeError as error:
        stacktrace = "".join(traceback.format_exception(error))

    kept = observability._code_locations(stacktrace).splitlines()

    assert [line for line in kept if not line.startswith("File ")] == [
        "ExceptionGroup:",
        "KeyError:",
        "OSError:",
        "RuntimeError:",
    ]
    assert any(line.endswith("in _fail") for line in kept)
    assert _MARKER not in repr(kept)


@pytest.mark.parametrize(
    ("description", "raised", "kept"),
    [
        ("ValueError: typed", ValueError("typed"), "ValueError"),
        ("typed", ValueError("typed"), None),
        ("typed", None, None),
        ("typed: words", None, None),
    ],
)
def test_a_status_keeps_only_the_type_of_the_exception_on_its_span(
    exporter: TestExporter, description: str, raised: Exception | None, kept: str | None
) -> None:
    with logfire.span("probe"):
        span = trace.get_current_span()
        if raised is not None:
            span.record_exception(raised)
        span.set_status(Status(StatusCode.ERROR, description))

    (ended,) = [
        s
        for s in exporter.exported_spans
        if (s.attributes or {}).get("logfire.span_type") == "span"
    ]
    assert ended.status.description == kept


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
