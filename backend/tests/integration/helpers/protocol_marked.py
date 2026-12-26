"""A mark made as the page makes it."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.protocol_mark import ProtocolMarkKind, ProtocolMarkRequest
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_page_service import read_protocol
from tests.integration.conftest import SEED


async def marked(db: AsyncSession, project_id: UUID, kind: ProtocolMarkKind = "final") -> None:
    """The manager's mark of ``kind`` on the protocol as it reads now (flush only)."""
    page = await read_protocol(db, project_id, can_edit=True)
    assert page.marks is not None
    body = ProtocolMarkRequest.model_validate(
        {
            "kind": kind,
            "base_version": page.base_version,
            "last_mark": page.marks.last,
            "reason": "A reason." if kind == "amendment" else None,
        }
    )
    await mark_protocol(db, project_id, author_id=SEED.primary_profile, body=body)
