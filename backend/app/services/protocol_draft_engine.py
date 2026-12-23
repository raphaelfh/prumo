"""The engine and the key a protocol draft runs on (ADR 0028).

Only drafts ask here, and only this module reads the key the deployment keeps for them.
``ANTHROPIC_API_KEY``, which the rest of the app may spend without a limit, plays no part.

``draft_engine`` answers the start and the state read, so the page never offers a draft
the start would refuse; it decrypts nothing. ``draft_model_for`` is the worker's side.
Neither calls a provider.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm.catalog import find_entry
from app.llm.provider import build_model
from app.schemas.llm_target import LlmTarget
from app.services.engine_credentials import assert_engine_ready, resolve_engine_credentials
from app.services.llm_connection_service import (
    KeyScope,
    MissingCredentialError,
    availability_map,
)
from app.services.screening_ai_runner import ModelFor

_PROVIDER = "anthropic"

# At import, so a mistyped model stops the boot of the web service and of the worker
# (whose draft task imports this module) instead of failing every draft.
if find_entry(_PROVIDER, settings.PROTOCOL_DRAFT_MODEL) is None:
    raise ValueError("PROTOCOL_DRAFT_MODEL is not in app/llm/models/anthropic.yaml")


@dataclass(frozen=True, slots=True)
class DraftEngine:
    target: LlmTarget
    deployment_key: bool  # True: the run may use the deployment's key, and it counts


def has_deployment_key(provider: str) -> bool:
    """Whether the deployment pays for drafts on this provider."""
    return provider == _PROVIDER and _deployment_key() is not None


def _deployment_key() -> str | None:
    """The deployment's key for drafts; ``None`` when it has none or the limit is 0."""
    if settings.PROTOCOL_DRAFT_DAILY_LIMIT < 1:
        return None
    return settings.PROTOCOL_DRAFT_ANTHROPIC_API_KEY


async def draft_engine(db: AsyncSession, *, project_id: UUID, user_id: UUID) -> DraftEngine:
    """The person's engine on an own key; else Claude, on an own key or the deployment's.

    No other key of the deployment is ever used. Raises what the engine precheck raises: a
    retired engine and a lost connection are for the person to repair, not to replace.
    """
    try:
        own = await assert_engine_ready(
            db, project_id=project_id, user_id=user_id, allow_global=False
        )
    except MissingCredentialError:
        pass
    else:
        return DraftEngine(own, deployment_key=False)
    available = await availability_map(
        db, project_id=project_id, user_id=user_id, providers=[_PROVIDER]
    )
    own_claude_key = available[_PROVIDER] in ("user", "project")
    if not own_claude_key and _deployment_key() is None:
        raise MissingCredentialError(_PROVIDER)
    return DraftEngine(
        LlmTarget(provider=_PROVIDER, model=settings.PROTOCOL_DRAFT_MODEL),
        deployment_key=not own_claude_key,
    )


def draft_model_for(db: AsyncSession) -> ModelFor:
    """The runner's model seam: the key is resolved when the draft runs, own keys first.

    ``deployment_key`` is what the start promised, and counted. Without it, or once the
    owner took the key or the limit away, a draft with no own key ends as a missing key.
    """

    async def build(
        target: LlmTarget, *, user_id: UUID, project_id: UUID, deployment_key: bool
    ) -> tuple[Model, str | None]:
        own = await resolve_engine_credentials(
            db, user_id=user_id, project_id=project_id, engine=target, allow_global_key=False
        )
        key, scope = own.api_key, own.key_scope
        if scope is None and deployment_key and target.provider == _PROVIDER:
            key = _deployment_key()
            scope = KeyScope.GLOBAL_SERVICE
        model = build_model(
            target.provider,
            target.model,
            api_key=key,
            base_url=own.base_url,
            output_mode=own.output_mode,
            allow_global_key=False,
        )
        return model, scope.value if scope else None

    return build
