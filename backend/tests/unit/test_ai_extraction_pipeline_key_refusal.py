"""``Pipeline.record_engine`` fails an agent batch's keyless request up front,
and leaves human runs' lazy model build untouched.

With no key at all, a human run (``allow_global_key=True``) records its engine
without building a model — the section loops build it later. An agent batch
(``allow_global_key=False``) builds eagerly so the refused deployment key
raises ``MissingLLMKeyError`` for the whole request.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.llm import provider
from app.llm.provider import MissingLLMKeyError
from app.schemas.llm_target import LlmTarget
from app.services.ai_extraction import _pipeline
from app.services.ai_extraction._pipeline import Pipeline
from app.services.engine_credentials import EngineCredentials
from app.services.llm_connection_service import KeyScope
from tests.fakes.usage_sink import RecordingUsageSink

_ENGINE = LlmTarget(provider="openai", model="gpt-x")


def _make(
    *,
    allow_global_key: bool = True,
    credentials: EngineCredentials = EngineCredentials(None, None, None, None, None),
) -> Pipeline:
    pipeline = Pipeline(
        MagicMock(),
        user_id=str(uuid4()),
        storage=MagicMock(),
        trace_id="key-refusal",
        engine=_ENGINE,
        credentials=credentials,
        attempt_id=uuid4(),
        owns_transactions=False,
        llm=MagicMock(),
        usage_sink=RecordingUsageSink(),
        allow_global_key=allow_global_key,
    )
    pipeline.runs = AsyncMock()
    return pipeline


@pytest.fixture
def keyless(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(provider, "global_key_for", lambda _p: None)


@pytest.mark.asyncio
@pytest.mark.usefixtures("keyless")
async def test_human_run_records_its_engine_without_building_the_model() -> None:
    pipeline, run_id = _make(), uuid4()
    await pipeline.record_engine(run_id)
    pipeline.runs.record_engine.assert_awaited_once_with(run_id, _ENGINE.model_dump())


@pytest.mark.asyncio
@pytest.mark.usefixtures("keyless")
async def test_agent_batch_without_a_key_fails_before_any_work() -> None:
    with pytest.raises(MissingLLMKeyError, match="deployment's key"):
        await _make(allow_global_key=False).record_engine(uuid4())


def test_the_model_gets_key_host_and_output_mode_together(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A key alone goes to the wrong host; a dropped mode sends the host a
    response format its probe showed it ignores."""
    build = MagicMock()
    monkeypatch.setattr(_pipeline, "build_model", build)
    host = EngineCredentials(
        "sk-host", KeyScope.USER_BYOK, "https://8.8.4.4/v1", str(uuid4()), "prompted"
    )
    _make(credentials=host).wire_model()
    build.assert_called_once_with(
        "openai",
        "gpt-x",
        api_key="sk-host",
        base_url="https://8.8.4.4/v1",
        output_mode="prompted",
        allow_global_key=True,
    )
