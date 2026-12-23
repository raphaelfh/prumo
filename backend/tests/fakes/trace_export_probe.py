"""What really leaves the process: the production tracing set-up against a fake Logfire.

Run as a subprocess (the set-up is process-global) by ``test_request_trace_privacy``. It
configures observability and logging as the lifespan does, with a token and a local
collector, so pending spans and structlog records are exported too. Every case sends its
own marker; the last stdout line is JSON: what of each marker reached the collector, and
whether the process printed it.
"""

from __future__ import annotations

import asyncio
import contextlib
import gzip
import http.server
import io
import json
import logging
import os
import sys
import threading
import uuid
import zlib
from typing import Any
from unittest.mock import AsyncMock, MagicMock

from pydantic import BaseModel

_RECEIVED: list[tuple[str, bytes]] = []


class Body(BaseModel):
    text: str


class Number(BaseModel):
    number: int


class _Collector(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args: Any) -> None:
        pass

    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"project_name":"p","project_url":"http://localhost/p"}')

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        encoding = self.headers.get("content-encoding")
        if encoding == "gzip":
            body = gzip.decompress(body)
        elif encoding == "deflate":
            body = zlib.decompress(body)
        _RECEIVED.append((self.path, body))
        self.send_response(200)
        self.end_headers()


def _serve() -> str:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Collector)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}"


def _found(mark: str) -> tuple[list[dict[str, str]], int]:
    """Where ``mark`` is in what was exported, and how many spans were exported."""
    from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (
        ExportTraceServiceRequest,
    )

    found: list[dict[str, str]] = []
    count = 0
    for path, body in _RECEIVED:
        if not path.endswith("traces"):
            if mark.encode() in body:
                found.append({"type": path, "where": "other signal"})
            continue
        request = ExportTraceServiceRequest()
        request.ParseFromString(body)
        for resource in request.resource_spans:
            for scope in resource.scope_spans:
                for span in scope.spans:
                    count += 1
                    attributes = {a.key: str(a.value) for a in span.attributes}
                    kind = attributes.get("logfire.span_type", "").split('"')[1:2]
                    where = [f"attribute {k}" for k, v in attributes.items() if mark in k + v]
                    where += [f"event {e.name}" for e in span.events if mark in str(e)]
                    where += ["name"] if mark in span.name else []
                    where += ["status"] if mark in str(span.status) else []
                    found += [{"type": "".join(kind) or "span", "where": w} for w in where]
    return found, count


async def _main() -> dict[str, Any]:
    url = _serve()
    os.environ.update(LOGFIRE_TOKEN="fake", LOGFIRE_BASE_URL=url)
    os.environ.pop("OTEL_EXPORTER_OTLP_ENDPOINT", None)

    import logfire
    from fastapi import HTTPException
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.core.deps import get_db, get_supabase
    from app.core.logging import configure_logging
    from app.core.security import TokenPayload, get_current_user
    from app.llm.observability import configure_observability, instrument_api
    from app.main import create_app
    from app.worker.celery_app import LoggedTask, celery_app

    configure_observability(service_name="probe")
    configure_logging()
    # The probe's own client logs each URL it asks for.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    app = create_app()

    @app.post("/probe/quoting")
    async def quoting(body: Body) -> None:
        raise HTTPException(status_code=400, detail=f"cannot use {body.text}")

    @app.post("/probe/raising")
    async def raising(body: Body) -> None:
        raise ValueError(f"cannot use {body.text}")

    @app.post("/probe/validating")
    async def validating(body: Body) -> None:
        Number.model_validate({"number": body.text})

    db = AsyncMock(spec=AsyncSession)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_supabase] = lambda: MagicMock()
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(uuid.uuid4()), email="a@b.test", role="authenticated", aal="aal1"
    )
    instrument_api(app)

    @celery_app.task(base=LoggedTask, name="probe.fails")
    def fails(text: str) -> None:
        raise ValueError(f"cannot use {text}")

    project = str(uuid.uuid4())
    draft = f"/api/v1/projects/{project}/protocol/draft"
    requests: dict[str, tuple[str, str, dict[str, Any]]] = {
        "query": ("GET", "/?search=MARK", {}),
        "oauth_query": ("GET", "/authorize?code=MARK&state=MARK", {}),
        "unknown_path": ("GET", "/nope/MARK", {}),
        "bad_path_uuid": ("GET", "/api/v1/projects/MARK/protocol/draft", {}),
        "baggage_header": ("GET", "/", {"headers": {"baggage": "note=MARK"}}),
        "trace_id_header": ("GET", "/", {"headers": {"x-trace-id": "typed MARK"}}),
        "credential_headers": (
            "GET",
            "/",
            {"headers": {"authorization": "Bearer MARK", "cookie": "a=MARK"}},
        ),
        "extra_key_422": ("POST", draft, {"json": {"text": "x", "MARK": 1}}),
        "zotero_missing_field": (
            "POST",
            "/api/v1/zotero/save-credentials",
            {"json": {"apiKey": "MARK", "libraryType": "user"}},
        ),
        "http_exception_quoting": ("POST", "/probe/quoting", {"json": {"text": "MARK"}}),
        "raised_exception": ("POST", "/probe/raising", {"json": {"text": "MARK"}}),
        "validation_in_route": ("POST", "/probe/validating", {"json": {"text": "MARK"}}),
    }

    def mark() -> str:
        return "zq" + uuid.uuid4().hex[:10]

    async def flushed() -> None:
        await asyncio.to_thread(logfire.force_flush)

    results: dict[str, Any] = {}
    marks: dict[str, str] = {}

    async def case(name: str, run: Any) -> None:
        await flushed()
        _RECEIVED.clear()
        marks[name] = mark()
        status = await run(marks[name])
        await flushed()
        found, spans = _found(marks[name])
        results[name] = {"status": status, "found": found, "spans": spans}

    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        for name, (method, path, extra) in requests.items():

            async def send(value: str, m: str = method, p: str = path, e: Any = extra) -> int:
                kwargs = json.loads(json.dumps(e).replace("MARK", value))
                response = await client.request(m, p.replace("MARK", value), **kwargs)
                return response.status_code

            await case(name, send)

    async def tool_call(value: str) -> None:
        with contextlib.suppress(ValueError), logfire.span("mcp.tool_call", tool="probe"):
            raise ValueError(f"cannot use {value}")

    async def task(value: str) -> None:
        await asyncio.to_thread(fails.apply, args=[value])

    await case("mcp_tool_failure", tool_call)
    await case("task_failure", task)
    return {"results": results, "marks": marks}


if __name__ == "__main__":
    printed = io.StringIO()
    handler = logging.StreamHandler(printed)
    with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(printed):
        logging.getLogger().addHandler(handler)
        output = asyncio.run(_main())
    for name, value in output.pop("marks").items():
        output["results"][name]["printed"] = value in printed.getvalue()
    sys.stdout.write("\n" + json.dumps(output["results"]) + "\n")
