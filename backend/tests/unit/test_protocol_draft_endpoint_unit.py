"""The draft endpoints: the handlers called directly, and what their request leaves behind.

httpx ASGITransport registers no coverage for handler lines. The second half goes through
the real app with its own request tracing, so that the pasted text is looked for where
production would put it: spans, events, logs and the answer.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from logfire.testing import CaptureLogfire
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.api.deps.security import require_project_manager
from app.api.v1.endpoints import protocol_draft as pd
from app.core.deps import get_db
from app.core.error_handler import AppError
from app.llm.observability import instrument_api
from app.main import create_app
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import (
    ProtocolDraftChoice,
    ProtocolDraftStart,
    ProtocolDraftState,
)
from app.services.llm_connection_service import MissingCredentialError
from app.services.protocol_draft_engine import DraftEngine
from app.utils.rate_limiter import limiter
from app.worker.queue_health import QueueUnavailableError

#: The handlers without ``@limiter.limit``'s wrapper, which refuses a non-starlette request.
_start = pd.start_protocol_draft.__wrapped__
_read = pd.read_protocol_draft.__wrapped__

_MARKER = "PASTED-MARKER-7f3a"
_ENGINE = DraftEngine(LlmTarget(provider="openai", model="gpt-test"), deployment_key=False)
_BODY = ProtocolDraftStart(text="Does X help?", request_id=uuid4())
_STATE = ProtocolDraftState(
    asks=True, engine_problem=None, engine=None, limit_until=None, draft=None, kept=None, again=None
)


@pytest.fixture
def collaborators(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """Everything the handlers call, recording the order it is called in."""
    ns = SimpleNamespace(
        order=[],
        gate=AsyncMock(return_value=_ENGINE),
        start=AsyncMock(return_value=uuid4()),
        close=AsyncMock(return_value=True),
        state=AsyncMock(return_value=_STATE),
        db=AsyncMock(spec=AsyncSession),
        kicks=[],
        queued=True,
    )

    async def kick(draft_id: UUID) -> bool:
        ns.order.append("kick")
        ns.kicks.append(draft_id)
        return ns.queued

    def noting(name: str, mock: AsyncMock) -> None:
        inner = mock.side_effect

        async def note(*_args: Any, **_kwargs: Any) -> Any:
            ns.order.append(name)
            if inner is not None:
                raise inner
            return mock.return_value

        mock.side_effect = note

    for name, mock in (("gate", ns.gate), ("start", ns.start), ("close", ns.close)):
        noting(name, mock)
    ns.db.commit.side_effect = lambda: ns.order.append("commit")
    monkeypatch.setattr(pd, "draft_engine", ns.gate)
    monkeypatch.setattr(pd, "start_draft", ns.start)
    monkeypatch.setattr(pd, "close_unqueued", ns.close)
    monkeypatch.setattr(pd, "draft_state", ns.state)
    monkeypatch.setattr(pd, "kick_protocol_draft", kick)
    return ns


def _request() -> Any:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


async def test_start_commits_then_kicks(collaborators: SimpleNamespace) -> None:
    project, manager, request_id = uuid4(), uuid4(), uuid4()
    body = ProtocolDraftStart(text="Does X help?", request_id=request_id)

    answer = await _start(project, body, _request(), collaborators.db, manager)

    assert collaborators.order == ["gate", "start", "commit", "kick"]
    assert collaborators.gate.await_args.kwargs == {
        "project_id": project,
        "user_id": manager,
    }
    assert collaborators.start.await_args.args == (collaborators.db, project)
    assert collaborators.start.await_args.kwargs == {
        "user_id": manager,
        "request_id": request_id,
        "text": "Does X help?",
        "engine": _ENGINE,
        "kind": "draft",
        "choice": None,
        "again": None,
    }
    assert collaborators.kicks == [collaborators.start.return_value]
    assert collaborators.state.await_args.kwargs == {"user_id": manager, "request_id": request_id}
    assert (answer.data, answer.trace_id) == (_STATE, "t-1")


@pytest.mark.parametrize(
    "sent",
    [
        {"choice": {"draft_id": str(uuid4()), "index": 2}},
        {"text": "Does X help?", "kind": "ask"},
    ],
    ids=["choice", "ask"],
)
async def test_a_start_passes_its_kind_and_choice_on(
    collaborators: SimpleNamespace, sent: dict[str, Any]
) -> None:
    manager, request_id = uuid4(), uuid4()
    body = ProtocolDraftStart.model_validate({**sent, "request_id": str(request_id)})

    await _start(uuid4(), body, _request(), collaborators.db, manager)

    assert collaborators.start.await_args.kwargs == {
        "user_id": manager,
        "request_id": request_id,
        "text": sent.get("text"),
        "engine": _ENGINE,
        "kind": sent.get("kind", "draft"),
        "choice": ProtocolDraftChoice(**sent["choice"]) if "choice" in sent else None,
        "again": None,
    }


async def test_a_start_passes_the_draft_it_reconsiders_on(
    collaborators: SimpleNamespace,
) -> None:
    before = uuid4()
    body = ProtocolDraftStart(text="Does X help?", request_id=uuid4(), again=before)

    await _start(uuid4(), body, _request(), collaborators.db, uuid4())

    assert collaborators.start.await_args.kwargs["again"] == before


async def test_a_repeated_start_commits_and_kicks_nothing(collaborators: SimpleNamespace) -> None:
    collaborators.start.return_value = None

    answer = await _start(uuid4(), _BODY, _request(), collaborators.db, uuid4())

    assert collaborators.order == ["gate", "start"]
    assert answer.data == _STATE


async def test_a_draft_a_worker_took_after_all_is_answered(collaborators: SimpleNamespace) -> None:
    """The message was given up, and it arrived: a 503 would deny a draft that runs."""
    collaborators.queued = False
    collaborators.close.return_value = False

    answer = await _start(uuid4(), _BODY, _request(), collaborators.db, uuid4())

    assert collaborators.order == ["gate", "start", "commit", "kick", "close", "commit"]
    assert answer.data == _STATE


async def test_a_failed_kick_closes_the_draft_and_answers_503(
    collaborators: SimpleNamespace,
) -> None:
    collaborators.queued = False
    project = uuid4()

    answer = await _start(project, _BODY, _request(), collaborators.db, uuid4())

    assert collaborators.order == ["gate", "start", "commit", "kick", "close", "commit"]
    assert collaborators.close.await_args.args == (
        collaborators.db,
        project,
        collaborators.start.return_value,
    )
    assert answer.status_code == 503
    assert json.loads(answer.body)["error"]["code"] == "SERVICE_UNAVAILABLE"


async def test_a_dead_queue_answers_503_without_commit(
    collaborators: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pd, "start_draft", AsyncMock(side_effect=QueueUnavailableError))

    answer = await _start(uuid4(), _BODY, _request(), collaborators.db, uuid4())

    assert answer.status_code == 503
    collaborators.db.commit.assert_not_awaited()
    assert collaborators.kicks == []


async def test_the_state_passes_the_caller(collaborators: SimpleNamespace) -> None:
    project, manager = uuid4(), uuid4()

    answer = await _read(project, _request(), collaborators.db, manager)

    collaborators.state.assert_awaited_once_with(collaborators.db, project, user_id=manager)
    assert (answer.data, answer.trace_id) == (_STATE, "t-1")


# =================== THE TEXT STAYS OUT OF TRACE, LOG AND ANSWER ===================


@pytest_asyncio.fixture
async def traced(
    collaborators: SimpleNamespace, capfire: CaptureLogfire
) -> AsyncIterator[AsyncClient]:
    """The real app with the request tracing its lifespan installs."""
    del capfire  # requested first: the tracing below must report to it
    limiter.reset()
    app = create_app()
    app.dependency_overrides[get_db] = lambda: collaborators.db
    app.dependency_overrides[require_project_manager] = lambda: uuid4()
    with instrument_api(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


_JSON = {"content-type": "application/json"}


def _body(**values: Any) -> dict[str, Any]:
    return {"content": json.dumps({"request_id": str(uuid4()), **values}), "headers": _JSON}


_ACTIVE = AppError(
    code=ApiErrorCode.PROTOCOL_DRAFT_ACTIVE,
    message="A draft is already running for this project.",
    status_code=409,
)


@pytest.mark.parametrize(
    ("sent", "refusal", "status"),
    [
        (_body(text=_MARKER), None, 202),
        (_body(text=_MARKER + "x" * 60_000), None, 422),
        (_body(text=[_MARKER]), None, 422),
        (_body(text=_MARKER, request_id=_MARKER), None, 422),
        (_body(text="x", note=_MARKER), None, 422),
        (_body(text=_MARKER + "\ud800"), None, 422),
        ({"content": f'{{"text": "{_MARKER}', "headers": _JSON}, None, 422),
        ({"content": f'"{_MARKER}"', "headers": _JSON}, None, 422),
        ({"content": _MARKER, "headers": {"content-type": "text/plain"}}, None, 422),
        (_body(text=_MARKER), ("start", _ACTIVE), 409),
        (_body(text=_MARKER), ("gate", MissingCredentialError("openai")), 409),
    ],
    ids=[
        "valid",
        "too_long",
        "not_a_string",
        "bad_request_id",
        "extra_field",
        "lone_surrogate",
        "broken_json",
        "bare_string",
        "not_json",
        "already_running",
        "no_engine",
    ],
)
async def test_the_text_of_a_start_is_nowhere_but_the_draft(
    traced: AsyncClient,
    collaborators: SimpleNamespace,
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
    sent: dict[str, Any],
    refusal: tuple[str, Exception] | None,
    status: int,
) -> None:
    caplog.set_level(logging.DEBUG)
    if refusal is not None:

        async def refuse(*_args: Any, **_kwargs: Any) -> None:
            raise refusal[1]

        getattr(collaborators, refusal[0]).side_effect = refuse

    with capture_logs() as logs:
        response = await traced.post(f"/api/v1/projects/{uuid4()}/protocol/draft", **sent)

    assert response.status_code == status, response.text
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and logs
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text + response.text


async def test_the_read_keeps_its_project_id_in_the_trace(
    traced: AsyncClient, capfire: CaptureLogfire
) -> None:
    project = uuid4()

    await traced.get(f"/api/v1/projects/{project}/protocol/draft")

    assert str(project) in repr(capfire.exporter.exported_spans_as_dict())


_CANDIDATE_MARKER = "CANDIDATE-MARKER-9b1c"


def _asked_state() -> ProtocolDraftState:
    """The author's own asked draft, as the service answers it."""
    candidate = {
        "question": f"{_CANDIDATE_MARKER} Does walking help?",
        "review_type": "interventional",
        "choose_if": "whether walking helps",
        "assumes": "That you want to test an action.",
        "condition": "Stroke",
        "keywords": ["walking"],
    }
    draft = {
        "id": uuid4(),
        "request_id": uuid4(),
        "status": "asked",
        "kind": "ask",
        "reading": False,
        "source": "idea",
        "mine": True,
        "author_name": None,
        "created_at": datetime.now(UTC),
        "error_code": None,
        "version": None,
        "filled": [],
        "skipped": [],
        "input_text": _MARKER,
        "ask": {"draft_id": uuid4(), "candidates": [candidate, candidate], "version": 0},
        "replaces": False,
        "kept_fields": [],
    }
    return ProtocolDraftState.model_validate({**_STATE.model_dump(), "draft": draft})


@pytest.mark.parametrize("method", ["GET", "POST"])
async def test_the_authors_questions_are_in_the_answer_and_nowhere_else(
    traced: AsyncClient,
    collaborators: SimpleNamespace,
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
    method: str,
) -> None:
    caplog.set_level(logging.DEBUG)
    collaborators.state.return_value = _asked_state()
    sent = _body(text="x") if method == "POST" else {}

    with capture_logs() as logs:
        response = await traced.request(
            method, f"/api/v1/projects/{uuid4()}/protocol/draft", **sent
        )

    assert response.status_code == (202 if method == "POST" else 200), response.text
    assert _CANDIDATE_MARKER in response.text
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and logs
    seen = repr(spans) + repr(logs) + caplog.text
    assert _CANDIDATE_MARKER not in seen and _MARKER not in seen
