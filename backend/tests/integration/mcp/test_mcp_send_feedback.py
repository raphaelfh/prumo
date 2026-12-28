"""send_feedback: a problem report sent through the person's AI tool.

The queue is always stubbed: no test reaches a broker or Linear.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from typing import Any
from uuid import UUID, uuid4

import pytest
from mcp import Client
from mcp.types import CallToolResult
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool
from structlog.testing import capture_logs

from app.api.mcp.tools import feedback as feedback_tool
from app.core.config import settings
from app.models.feedback import FeedbackReport
from app.services.feedback_service import MCP_DAILY_LIMIT
from tests.fakes.queue import published
from tests.integration.conftest import SEED
from tests.integration.mcp.conftest import SeededPat, _seed_pat, seed_oauth_principal
from tests.integration.mcp.tool_calls import call_tool, error_payload, structured

pytestmark = pytest.mark.integration

McpClient = Callable[[SeededPat], AbstractAsyncContextManager[Client]]

_TOOL = "send_feedback"


class _Queue:
    """Stands in for the Celery task."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.threads: list[threading.Thread] = []

    def delay(self, report_id: str) -> None:
        self.calls.append(report_id)
        self.threads.append(threading.current_thread())


@pytest.fixture(autouse=True)
def queue(monkeypatch: pytest.MonkeyPatch) -> _Queue:
    stub = _Queue()
    monkeypatch.setattr(
        feedback_tool.forward_feedback_to_linear_task, "apply_async", published(stub.delay)
    )
    return stub


def _report(**kw: Any) -> dict[str, Any]:
    return {
        "type": "bug",
        "summary": "Export fails",
        "description": "The export stops at the last step.",
        **kw,
    }


async def _rows(db: AsyncSession) -> list[FeedbackReport]:
    return list(await db.scalars(select(FeedbackReport).where(FeedbackReport.source == "mcp")))


async def _count(db: AsyncSession) -> int:
    return await db.scalar(select(func.count()).select_from(FeedbackReport))


@pytest.mark.parametrize("kind", ["pat", "oauth"])
async def test_a_read_only_credential_can_send(
    mcp_client: McpClient,
    pat_primary_read: SeededPat,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    queue: _Queue,
    kind: str,
) -> None:
    pat = pat_primary_read
    if kind == "oauth":
        pat = await seed_oauth_principal(db_session, monkeypatch, SEED.primary_profile, "read")

    async with mcp_client(pat) as client:
        assert _TOOL in {t.name for t in (await client.list_tools()).tools}
        sent = structured(await client.call_tool(_TOOL, _report()))

    assert sent["status"] == "received"
    (row,) = await _rows(db_session)
    assert (str(row.id), row.source, row.user_id) == (
        sent["report_id"],
        "mcp",
        SEED.primary_profile,
    )
    assert queue.calls == [sent["report_id"]]
    assert queue.threads[0] is not threading.current_thread()  # off the event loop


async def test_a_viewer_can_send(mcp_client: McpClient, db_session: AsyncSession) -> None:
    await db_session.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(SEED.reviewer_profile)},
    )
    pat = await _seed_pat(db_session, SEED.reviewer_profile, "read")

    sent = structured(await call_tool(mcp_client, pat, _TOOL, _report()))

    assert sent["status"] == "received"


async def test_the_same_report_twice_is_queued_once(
    mcp_client: McpClient, pat_primary_read: SeededPat, queue: _Queue
) -> None:
    async with mcp_client(pat_primary_read) as client:
        first = structured(await client.call_tool(_TOOL, _report()))
        again = structured(await client.call_tool(_TOOL, _report()))

    assert again == {"status": "already_received", "report_id": first["report_id"]}
    assert queue.calls == [first["report_id"]]


async def test_the_schema_publishes_the_lengths(
    mcp_client: McpClient, pat_primary_read: SeededPat
) -> None:
    async with mcp_client(pat_primary_read) as client:
        (tool,) = [t for t in (await client.list_tools()).tools if t.name == _TOOL]

    fields = tool.input_schema["properties"]
    assert (fields["summary"]["minLength"], fields["summary"]["maxLength"]) == (5, 120)
    assert (fields["description"]["minLength"], fields["description"]["maxLength"]) == (10, 5000)


async def test_extra_arguments_are_never_stored(
    mcp_client: McpClient, pat_primary_read: SeededPat, db_session: AsyncSession
) -> None:
    extra = {"project_id": str(SEED.primary_project), "severity": "high", "url": "https://x"}

    structured(await call_tool(mcp_client, pat_primary_read, _TOOL, _report(**extra)))

    (row,) = await _rows(db_session)
    assert (row.project_id, row.severity, row.url) == (None, None, None)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("summary", "abcd"),
        ("summary", "x" * 121),
        ("description", " " * 40),
        ("description", "  123456789  "),
        ("description", "x" * 5001),
        # Blank to ``str.strip``, not to pydantic's own strip.
        ("summary", "\x1c" * 12),
        ("description", "\x1c" * 12),
        ("type", "question"),
    ],
)
async def test_bad_fields_are_refused(
    mcp_client: McpClient,
    pat_primary_read: SeededPat,
    db_session: AsyncSession,
    queue: _Queue,
    field: str,
    value: str,
) -> None:
    before = await _count(db_session)

    result = await call_tool(mcp_client, pat_primary_read, _TOOL, _report(**{field: value}))

    error = error_payload(result)
    assert (error["code"], error["field"]) == ("INVALID_ARGUMENT", field)
    assert await _count(db_session) == before
    assert queue.calls == []


@pytest.mark.parametrize("field", ["summary", "description"])
@pytest.mark.parametrize(
    "secret",
    ["prumo_pat_abc123", "prumo_oat_abc123", "prumo_ort_abc123", "sk-ant-api03-abcdefghijklmnop"],
)
async def test_a_credential_in_the_text_is_refused_without_echo(
    mcp_client: McpClient,
    pat_primary_read: SeededPat,
    db_session: AsyncSession,
    queue: _Queue,
    caplog: pytest.LogCaptureFixture,
    field: str,
    secret: str,
) -> None:
    before = await _count(db_session)
    arguments = _report(**{field: f"It failed with {secret} set."})

    with capture_logs() as logs:
        result: CallToolResult = await call_tool(mcp_client, pat_primary_read, _TOOL, arguments)

    error = error_payload(result)
    assert (error["code"], error["field"]) == ("INVALID_ARGUMENT", field)
    assert secret not in result.model_dump_json()
    assert secret not in repr(logs) + caplog.text
    assert await _count(db_session) == before
    assert queue.calls == []


async def test_a_nul_character_is_refused(
    mcp_client: McpClient, pat_primary_read: SeededPat, db_session: AsyncSession
) -> None:
    before = await _count(db_session)
    arguments = _report(description="The export\x00stops at the last step.")

    result = await call_tool(mcp_client, pat_primary_read, _TOOL, arguments)

    error = error_payload(result)
    assert (error["code"], error["field"]) == ("INVALID_ARGUMENT", "description")
    assert await _count(db_session) == before


async def test_sk_inside_a_word_is_not_a_key(
    mcp_client: McpClient, pat_primary_read: SeededPat
) -> None:
    arguments = _report(description="It hangs on task-management-of-a-long-list every time.")

    sent = structured(await call_tool(mcp_client, pat_primary_read, _TOOL, arguments))

    assert sent["status"] == "received"


async def test_the_daily_limit_spans_tokens(
    mcp_client: McpClient, db_session: AsyncSession, queue: _Queue
) -> None:
    first, second, third = [
        await _seed_pat(db_session, SEED.primary_profile, "read") for _ in range(3)
    ]
    half = MCP_DAILY_LIMIT // 2  # the minute tier allows five a token
    for n, pat in enumerate((first, second)):
        async with mcp_client(pat) as client:
            for i in range(half):
                arguments = _report(summary=f"Problem {n}-{i}")
                structured(await client.call_tool(_TOOL, arguments))

    result = await call_tool(mcp_client, third, _TOOL, _report(summary="One too many"))

    error = error_payload(result)
    assert (error["code"], error["retryable"]) == ("RATE_LIMITED", False)
    assert 86_000 <= error["retry_after_seconds"] <= 86_400
    assert error["next_step"] == "tell the user; do not retry in this conversation"
    assert len(await _rows(db_session)) == MCP_DAILY_LIMIT
    assert len(queue.calls) == MCP_DAILY_LIMIT


async def test_sixth_call_in_a_minute_is_rate_limited(
    mcp_client: McpClient, pat_primary_read: SeededPat
) -> None:
    async with mcp_client(pat_primary_read) as client:
        results = [await client.call_tool(_TOOL, _report()) for _ in range(6)]

    assert [r.is_error for r in results[:5]] == [False] * 5
    error = error_payload(results[5])
    assert (error["code"], error["retryable"]) == ("RATE_LIMITED", True)


async def test_a_dead_queue_still_answers_received(
    mcp_client: McpClient,
    pat_primary_read: SeededPat,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(report_id: str) -> None:
        raise ConnectionError(f"broker down for {report_id}: The export stops")

    monkeypatch.setattr(
        feedback_tool.forward_feedback_to_linear_task, "apply_async", published(refuse)
    )

    with capture_logs() as logs:
        sent = structured(await call_tool(mcp_client, pat_primary_read, _TOOL, _report()))

    assert sent["status"] == "received"
    (row,) = await _rows(db_session)
    assert str(row.id) == sent["report_id"]
    (event,) = [e for e in logs if e["event"] == "mcp_feedback_queue_failed"]
    assert event == {
        "event": "mcp_feedback_queue_failed",
        "log_level": "error",
        "report_id": sent["report_id"],
        "error": "ConnectionError",
    }


async def _delete_reports(engine: AsyncEngine, summary: str) -> None:
    async with async_sessionmaker(engine)() as db:
        await db.execute(
            text("DELETE FROM public.feedback_reports WHERE user_id = :u AND summary = :s"),
            {"u": str(SEED.primary_profile), "s": summary},
        )
        await db.commit()


@pytest.mark.mcp_real_sessions
async def test_two_identical_calls_at_once_make_one_row(
    mcp_client: McpClient, pat_primary_read: SeededPat, _engine: AsyncEngine, queue: _Queue
) -> None:
    summary = f"Concurrent report {uuid4()}"
    try:
        results = await asyncio.gather(
            *(
                call_tool(mcp_client, pat_primary_read, _TOOL, _report(summary=summary))
                for _ in range(2)
            )
        )
        sent = [structured(r) for r in results]
        async with async_sessionmaker(_engine)() as db:
            ids = list(
                await db.scalars(select(FeedbackReport.id).where(FeedbackReport.summary == summary))
            )
    finally:
        await _delete_reports(_engine, summary)

    assert sorted(s["status"] for s in sent) == ["already_received", "received"]
    assert [UUID(s["report_id"]) for s in sent] == ids * 2
    assert queue.calls == [str(ids[0])]


@pytest.mark.mcp_real_sessions
async def test_the_report_is_committed_before_it_is_queued(
    mcp_client: McpClient,
    pat_primary_read: SeededPat,
    _engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    summary = f"Committed report {uuid4()}"
    seen: list[str | None] = []

    async def read_back(report_id: str) -> str | None:
        engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                return await connection.scalar(
                    select(FeedbackReport.summary).where(FeedbackReport.id == UUID(report_id))
                )
        finally:
            await engine.dispose()

    def delay(report_id: str) -> None:  # runs in a worker thread: its own loop
        seen.append(asyncio.run(read_back(report_id)))

    monkeypatch.setattr(
        feedback_tool.forward_feedback_to_linear_task, "apply_async", published(delay)
    )
    try:
        arguments = _report(summary=summary)
        structured(await call_tool(mcp_client, pat_primary_read, _TOOL, arguments))
    finally:
        await _delete_reports(_engine, summary)

    assert seen == [summary]
