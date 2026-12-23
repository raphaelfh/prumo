"""The engine and the key a protocol draft runs on (ADR 0028).

Only drafts ask here. The start and the state read share the one answer, so the page never
offers a draft the start would refuse. Read-only: no decryption, no provider call.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm.catalog import find_entry
from app.schemas.llm_target import LlmTarget
from app.services.engine_credentials import assert_engine_ready
from app.services.llm_connection_service import MissingCredentialError, availability_map

_PROVIDER = "anthropic"

# At import, so a mistyped model stops the boot instead of failing every draft.
if find_entry(_PROVIDER, settings.PROTOCOL_DRAFT_MODEL) is None:
    raise ValueError("PROTOCOL_DRAFT_MODEL is not in app/llm/models/anthropic.yaml")


@dataclass(frozen=True, slots=True)
class DraftEngine:
    target: LlmTarget
    deployment_key: bool  # True: the run may use the deployment's key, and it counts


def deployment_key_allowed() -> bool:
    """Whether the owner lets drafts use the deployment's key at all."""
    return settings.PROTOCOL_DRAFT_DAILY_LIMIT > 0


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
    rung = available[_PROVIDER]
    if rung is None or (rung == "global" and not deployment_key_allowed()):
        raise MissingCredentialError(_PROVIDER)
    return DraftEngine(
        LlmTarget(provider=_PROVIDER, model=settings.PROTOCOL_DRAFT_MODEL),
        deployment_key=rung == "global",
    )
