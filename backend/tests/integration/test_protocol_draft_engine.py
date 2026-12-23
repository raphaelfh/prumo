"""Which engine and whose key a protocol draft runs on (ADR 0028)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.scope import assert_ai_kickoff
from app.core.config import settings
from app.llm.catalog import find_entry
from app.llm.provider import MissingLLMKeyError
from app.schemas.llm_connection import ProjectConnectionCreateRequest, UserConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials, protocol_draft_service
from app.services.llm_connection_service import (
    ConnectionUnavailableError,
    LlmConnectionService,
    MissingCredentialError,
    availability_map,
)
from app.services.llm_engine_service import EngineRetiredError, LlmEngineService
from app.services.protocol_draft_engine import DraftEngine, draft_engine
from app.worker._model import model_for
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import make_host_connection
from tests.integration.helpers.shared_fixtures import make_project

_USER = SEED.primary_profile
_OPENAI = LlmTarget(provider="openai", model=settings.LLM_DEFAULT_MODEL)
_CLAUDE = LlmTarget(provider="anthropic", model=settings.PROTOCOL_DRAFT_MODEL)
_DEPLOYMENT_KEYS = (
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_API_KEY",
    "OLLAMA_API_KEY",
    "PROTOCOL_DRAFT_ANTHROPIC_API_KEY",
)


@pytest_asyncio.fixture
async def pid(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> UUID:
    """A project on the OpenAI default, in a deployment that has no key at all."""
    monkeypatch.setattr(settings, "LLM_PROVIDER", "openai")
    for name in _DEPLOYMENT_KEYS:
        monkeypatch.setattr(settings, name, None)
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 10)
    return await make_project(db_session)


async def _own_key(db: AsyncSession, pid: UUID, scope: str, provider: str) -> None:
    connections = LlmConnectionService(db)
    named = {"provider": provider, "label": "k", "api_key": SecretStr("sk-test")}
    if scope == "user":
        await connections.create_user(user_id=_USER, payload=UserConnectionCreateRequest(**named))
    else:
        await connections.create_project(
            project_id=pid, created_by=_USER, payload=ProjectConnectionCreateRequest(**named)
        )


async def _engine(db: AsyncSession, pid: UUID) -> DraftEngine:
    return await draft_engine(db, project_id=pid, user_id=_USER)


def test_the_model_of_the_deployment_key_is_in_the_catalogue() -> None:
    assert find_entry("anthropic", type(settings).model_fields["PROTOCOL_DRAFT_MODEL"].default)


@pytest.mark.parametrize("scope", ["user", "project"])
async def test_an_own_key_for_the_engine_runs_the_engine(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch, scope: str
) -> None:
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    await _own_key(db_session, pid, scope, "openai")

    assert await _engine(db_session, pid) == DraftEngine(_OPENAI, deployment_key=False)


async def test_an_own_connection_runs_the_engine(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    connection = await make_host_connection(db_session)
    host = LlmTarget(
        provider="openai_compatible", model="endpoint-model-x", connection_id=str(connection)
    )

    async def chosen(*_args: object) -> LlmTarget:
        return host

    monkeypatch.setattr(engine_credentials, "resolve_engine", chosen)

    assert await _engine(db_session, pid) == DraftEngine(host, deployment_key=False)


@pytest.mark.parametrize("limit", [10, 0])
@pytest.mark.parametrize("scope", ["user", "project"])
async def test_an_own_claude_key_comes_before_the_deployment_key(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch, scope: str, limit: int
) -> None:
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", limit)
    await _own_key(db_session, pid, scope, "anthropic")

    assert await _engine(db_session, pid) == DraftEngine(_CLAUDE, deployment_key=False)


@pytest.mark.parametrize("model", [None, "claude-sonnet-5"], ids=["openai_engine", "claude_engine"])
async def test_with_no_own_key_the_draft_runs_on_the_deployments_claude_key(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch, model: str | None
) -> None:
    """Also when the deployment has a key for the project's engine: only drafts change."""
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment-openai")
    if model is not None:
        await LlmEngineService(db_session).set_for_project(
            project_id=pid, provider="anthropic", model=model, mode="fast", updated_by=_USER
        )

    assert await _engine(db_session, pid) == DraftEngine(_CLAUDE, deployment_key=True)


@pytest.mark.parametrize(
    ("keys", "limit"),
    [
        ({}, 10),
        ({"OPENAI_API_KEY": "sk-openai"}, 10),
        ({"ANTHROPIC_API_KEY": "sk-everybody"}, 10),
        ({"PROTOCOL_DRAFT_ANTHROPIC_API_KEY": "sk-deployment"}, 0),
    ],
    ids=["no_key", "an_openai_key", "the_claude_key_of_the_rest", "switched_off"],
)
async def test_without_a_claude_key_it_may_use_a_draft_is_refused(
    db_session: AsyncSession,
    pid: UUID,
    monkeypatch: pytest.MonkeyPatch,
    keys: dict[str, str],
    limit: int,
) -> None:
    for name, key in keys.items():
        monkeypatch.setattr(settings, name, key)
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", limit)

    with pytest.raises(MissingCredentialError) as refused:
        await _engine(db_session, pid)

    assert (refused.value.code, refused.value.status_code) == ("MISSING_API_KEY", 409)
    assert "gent-started" not in refused.value.message
    state = await protocol_draft_service.draft_state(db_session, pid, user_id=_USER)
    assert (state.engine_problem, state.limit_until) == ("MISSING_API_KEY", None)


@pytest.mark.parametrize("error", [EngineRetiredError, ConnectionUnavailableError])
async def test_an_engine_that_cannot_run_is_still_said(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch, error: type[Exception]
) -> None:
    """It is the person's own choice to repair: no other key steps in."""
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")

    async def broken(*_args: object) -> LlmTarget:
        raise error("gone")

    monkeypatch.setattr(engine_credentials, "resolve_engine", broken)

    with pytest.raises(error):
        await _engine(db_session, pid)


@pytest.mark.parametrize("role", ["reviewer", "manager"], ids=["extraction", "screening"])
async def test_the_key_of_the_drafts_opens_nothing_else(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch, role: Any
) -> None:
    """On a Claude engine: the kickoff refuses, and so does the worker."""
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    await LlmEngineService(db_session).set_for_project(
        project_id=pid, provider="anthropic", model=_CLAUDE.model, mode="fast", updated_by=_USER
    )

    with pytest.raises(MissingCredentialError) as refused:
        await assert_ai_kickoff(db_session, project_id=pid, current_user_sub=_USER, role=role)

    assert refused.value.code == "MISSING_API_KEY"
    with pytest.raises(MissingLLMKeyError):
        await model_for(db_session)(_CLAUDE, user_id=_USER, project_id=pid)
    assert await availability_map(
        db_session, project_id=pid, user_id=_USER, providers=["anthropic"]
    ) == {"anthropic": None}
    assert await _engine(db_session, pid) == DraftEngine(_CLAUDE, deployment_key=True)


async def test_the_state_says_what_the_next_draft_runs_on(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 5)
    label = getattr(find_entry("anthropic", _CLAUDE.model), "label", None)

    async def shown() -> Any:
        return (await protocol_draft_service.draft_state(db_session, pid, user_id=_USER)).engine

    engine = await shown()
    assert (engine.model, engine.daily_limit) == (label, 5)
    await _own_key(db_session, pid, "user", "anthropic")
    engine = await shown()
    assert (engine.model, engine.daily_limit) == (label, None)
