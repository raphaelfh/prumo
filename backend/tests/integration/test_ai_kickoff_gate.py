"""The AI kickoff gate when the deployment's key may not pay."""

from __future__ import annotations

from uuid import UUID

import pytest
import pytest_asyncio
from fastapi import HTTPException
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.scope import assert_ai_kickoff
from app.core.config import settings
from app.schemas.llm_connection import ProjectConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.services.llm_connection_service import LlmConnectionService, MissingCredentialError
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import make_project

_USER = SEED.primary_profile
_ENGINE = LlmTarget(provider="openai", model=settings.LLM_DEFAULT_MODEL)


@pytest_asyncio.fixture
async def pid(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> UUID:
    """A project on the OpenAI default, in a deployment that has no key."""
    monkeypatch.setattr(settings, "LLM_PROVIDER", "openai")
    monkeypatch.setattr(settings, "OPENAI_API_KEY", None)
    return await make_project(db_session)


async def test_the_role_comes_before_the_key(db_session: AsyncSession, pid: UUID) -> None:
    viewer = SEED.reviewer_profile
    await db_session.execute(
        text(
            "INSERT INTO public.project_members (id, project_id, user_id, role) "
            "VALUES (gen_random_uuid(), :pid, :uid, 'viewer')"
        ),
        {"pid": str(pid), "uid": str(viewer)},
    )

    with pytest.raises(HTTPException) as refused:
        await assert_ai_kickoff(
            db_session, project_id=pid, current_user_sub=viewer, allow_global=False
        )

    assert refused.value.status_code == 403


async def test_the_deployment_key_is_refused_when_asked(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")

    with pytest.raises(MissingCredentialError) as refused:
        await assert_ai_kickoff(
            db_session, project_id=pid, current_user_sub=_USER, allow_global=False
        )

    error = refused.value
    assert (error.code, error.status_code, error.details) == (
        "MISSING_API_KEY",
        409,
        {"reason": "DEPLOYMENT_KEY_NOT_ALLOWED"},
    )
    # A person asked, not an agent.
    assert error.message == (
        "This needs your own or the project's own key for openai; "
        "the deployment key is not used. Add one in Settings."
    )


async def test_the_deployment_key_still_serves_the_other_kickoffs(
    db_session: AsyncSession, pid: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")

    engine = await assert_ai_kickoff(db_session, project_id=pid, current_user_sub=_USER)

    assert engine == _ENGINE


async def test_a_project_key_is_enough(db_session: AsyncSession, pid: UUID) -> None:
    await LlmConnectionService(db_session).create_project(
        project_id=pid,
        created_by=_USER,
        payload=ProjectConnectionCreateRequest(
            provider="openai", label="k", api_key=SecretStr("sk-project")
        ),
    )

    engine = await assert_ai_kickoff(
        db_session, project_id=pid, current_user_sub=_USER, allow_global=False
    )

    assert engine == _ENGINE
