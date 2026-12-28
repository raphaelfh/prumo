"""What the page must know, and name back, before a person starts an AI job on their own or
the project's key."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.llm.catalog import find_entry
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials
from app.services.ai_job import EngineFailure, engine_problem
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError


class EngineChangedError(AppError):
    """The engine is not the one the page named beside the button."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.ENGINE_CHANGED.value,
            message="The AI model was changed since this page was read.",
            status_code=status.HTTP_409_CONFLICT,
        )


def engine_token(engine: LlmTarget) -> str:
    """Names who gets the text, without telling the connection."""
    identity = json.dumps([engine.provider, engine.model, engine.connection_id])
    return hashlib.sha256(identity.encode()).hexdigest()


def model_label(provider: str, model: str) -> str:
    entry = find_entry(provider, model)
    return entry.label if entry else model


@dataclass(frozen=True, slots=True)
class NextEngine:
    """What the person's next start would use: a model and its token, or the problem."""

    model: str | None = None
    token: str | None = None
    problem: EngineFailure | Literal["OWN_ENGINE_RETIRED"] | None = None


async def next_engine(db: AsyncSession, *, project_id: UUID, user_id: UUID) -> NextEngine:
    """The deployment's key does not count: these jobs never run on it."""
    try:
        engine = await engine_credentials.assert_engine_ready(
            db, project_id=project_id, user_id=user_id, allow_global=False
        )
    except (MissingCredentialError, EngineRetiredError, ConnectionUnavailableError) as error:
        return NextEngine(problem=engine_problem(error))
    return NextEngine(model_label(engine.provider, engine.model), engine_token(engine))
