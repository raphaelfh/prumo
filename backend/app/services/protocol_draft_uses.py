"""How many times in 24 hours a person may use the deployment's key, per kind of use.

The only place that takes the person's lock. The locks are always the project row, then the
person: nothing that holds the person's lock asks for a project row.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.protocol_draft import UseKind
from app.services.advisory_locks import take_advisory_xact_lock

QUESTION_DAILY_LIMIT = 20
#: With a person's id, the key of the lock their counted uses take turns on.
_USES_LOCK = UUID("7d3f0c52-6a0e-4d0b-9a55-0c1d6f2b8e41")


def limit_of(kind: UseKind) -> int:
    return settings.PROTOCOL_DRAFT_DAILY_LIMIT if kind == "draft" else QUESTION_DAILY_LIMIT


async def locked_full_until(db: AsyncSession, user_id: UUID, *, kind: UseKind) -> datetime | None:
    """Take the person's lock, then say when they may use another; ``None``: now."""
    await take_advisory_xact_lock(db, _USES_LOCK, user_id)
    return await ProtocolDraftUseRepository(db).full_until(user_id, limit_of(kind), kind=kind)
