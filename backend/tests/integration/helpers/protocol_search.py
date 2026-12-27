"""The protocol's search text and the strategies saved to it, for the suites that read both."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text as sql
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.protocol import ProtocolFieldsWrite
from app.services.protocol_page_service import live_state, save_protocol
from app.services.search.render.pubmed import render_query
from tests.integration.conftest import SEED
from tests.integration.helpers.search_strategy import document


async def set_fields(db: AsyncSession, pid: UUID, fields: dict[str, Any]) -> None:
    """One save of the protocol page over what is stored now; flush only."""
    state = await live_state(db, pid)
    await save_protocol(
        db,
        pid,
        user_id=SEED.primary_profile,
        base_version=state.base_version,
        fields=ProtocolFieldsWrite.model_validate(fields),
        note=None,
        keep=[],
    )


async def set_text(db: AsyncSession, pid: UUID, text: str) -> None:
    """Save ``text`` as the protocol's search strategy."""
    await set_fields(db, pid, {"search_strategy": text})


async def freeze(
    db: AsyncSession,
    pid: UUID,
    raw: dict[str, Any],
    version: int,
    query: str | None = None,
    *,
    saver: UUID = SEED.primary_profile,
) -> UUID:
    """One strategy saved to the protocol; ``query`` replaces the text its document prints."""
    row_id = uuid4()
    await db.execute(
        sql(
            "INSERT INTO public.search_strategy_versions "
            "(id, project_id, strategy_version, document, query_text, created_by) "
            "VALUES (:id, :pid, :version, CAST(:document AS jsonb), :query, :saver)"
        ),
        {
            "id": str(row_id),
            "pid": str(pid),
            "version": version,
            "document": json.dumps(raw),
            "query": render_query(document(raw)) if query is None else query,
            "saver": str(saver),
        },
    )
    return row_id
