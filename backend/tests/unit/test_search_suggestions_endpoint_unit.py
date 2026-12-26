"""The handler coroutines of the suggested terms, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import search_suggestions as ep
from app.schemas.search_suggestion import (
    SuggestionDecisions,
    SuggestionRunRead,
    SuggestionsRead,
    SuggestionStart,
)
from app.services.search.suggestions import Started
from app.worker.queue_health import QueueUnavailableError

_STATE = SuggestionsRead(
    model=None, engine=None, engine_problem=None, sends_question=False, runs=[]
)
_BODY = SuggestionStart(
    request_id=uuid4(), concept_id="c1", strategy_version=1, sends_question=True, engine="e"
)


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


async def test_the_state_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    service = AsyncMock(return_value=_STATE)
    monkeypatch.setattr(ep, "suggestions_state", service)

    response = await ep.read_search_suggestions.__wrapped__(
        project_id=project_id, request=_request(), db="db", user_sub=user_sub
    )

    assert (response.data, response.trace_id) == (_STATE, "t-1")
    service.assert_awaited_once_with("db", project_id=project_id, user_id=user_sub)


class _Start:
    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.project_id, self.user_sub, self.run_id = uuid4(), uuid4(), uuid4()
        self.order: list[str] = []
        self.db = AsyncMock()
        self.may = AsyncMock(side_effect=lambda *_a: self.order.append("role"))
        self.gate = AsyncMock(side_effect=self._gate)
        self.start = AsyncMock(return_value=Started(self.run_id, waiting=True, new=True))
        self.kick = MagicMock(return_value=True)
        self.close = AsyncMock(return_value=True)
        monkeypatch.setattr(ep, "ensure_can_search", self.may)
        monkeypatch.setattr(ep, "assert_ai_kickoff", self.gate)
        monkeypatch.setattr(ep, "start_suggestion", self.start)
        monkeypatch.setattr(ep, "kick_search_suggestion", self.kick)
        monkeypatch.setattr(ep, "close_unqueued", self.close)
        monkeypatch.setattr(ep, "suggestions_state", AsyncMock(return_value=_STATE))

    def _gate(self, *_args: Any, **_kwargs: Any) -> str:
        self.order.append("key")
        return "engine"

    async def call(self) -> Any:
        return await ep.start_search_suggestion.__wrapped__(
            project_id=self.project_id,
            body=_BODY,
            request=_request(),
            db=self.db,
            user_sub=self.user_sub,
        )


async def test_a_start_checks_role_then_key_and_kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    started = _Start(monkeypatch)

    response = await started.call()

    assert (response.data, response.trace_id) == (_STATE, "t-1")
    assert started.order == ["role", "key"]
    started.gate.assert_awaited_once_with(
        started.db,
        project_id=started.project_id,
        current_user_sub=started.user_sub,
        allow_global=False,
    )
    started.start.assert_awaited_once_with(
        started.db,
        project_id=started.project_id,
        user_id=started.user_sub,
        engine="engine",
        body=_BODY,
    )
    started.kick.assert_called_once_with(started.run_id)
    started.close.assert_not_awaited()


async def test_a_run_a_worker_has_is_not_kicked(monkeypatch: pytest.MonkeyPatch) -> None:
    started = _Start(monkeypatch)
    started.start.return_value = Started(started.run_id, waiting=False, new=False)

    assert (await started.call()).data == _STATE
    started.kick.assert_not_called()


async def test_no_worker_is_503(monkeypatch: pytest.MonkeyPatch) -> None:
    started = _Start(monkeypatch)
    started.start.side_effect = QueueUnavailableError

    assert (await started.call()).status_code == 503
    started.kick.assert_not_called()


@pytest.mark.parametrize("closed", [True, False])
async def test_a_refused_kick(monkeypatch: pytest.MonkeyPatch, closed: bool) -> None:
    started = _Start(monkeypatch)
    started.kick.return_value = False
    started.close.return_value = closed

    response = await started.call()

    started.close.assert_awaited_once_with(started.db, started.project_id, started.run_id)
    started.db.commit.assert_awaited_once_with()
    assert response.status_code == 503 if closed else response.data == _STATE


async def test_a_refused_kick_of_a_run_already_there_closes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = _Start(monkeypatch)
    started.start.return_value = Started(started.run_id, waiting=True, new=False)
    started.kick.return_value = False

    assert (await started.call()).data == _STATE
    started.kick.assert_called_once_with(started.run_id)
    started.close.assert_not_awaited()


async def test_decisions_are_recorded_for_a_reviewer(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub, run_id = uuid4(), uuid4(), uuid4()
    run = SuggestionRunRead(
        id=run_id,
        request_id=uuid4(),
        concept_id="c1",
        status="done",
        error_code=None,
        model=None,
        candidates=[],
        unknown_headings=0,
        unchecked_headings=0,
    )
    may, record = AsyncMock(), AsyncMock(return_value=run)
    monkeypatch.setattr(ep, "ensure_can_search", may)
    monkeypatch.setattr(ep, "record_decisions", record)
    body = SuggestionDecisions.model_validate(
        {"decisions": [{"candidate": 0, "verdict": "accepted"}]}
    )

    response = await ep.decide_search_suggestions.__wrapped__(
        project_id=project_id,
        run_id=run_id,
        body=body,
        request=_request(),
        db="db",
        user_sub=user_sub,
    )

    assert (response.data, response.trace_id) == (run, "t-1")
    may.assert_awaited_once_with("db", project_id, user_sub)
    record.assert_awaited_once_with(
        "db", project_id=project_id, run_id=run_id, user_id=user_sub, decisions=body.decisions
    )
