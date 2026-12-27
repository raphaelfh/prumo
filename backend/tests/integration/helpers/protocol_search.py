"""The protocol's search text and the strategies saved to it, for the suites that read both."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text as sql
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.protocol import ProtocolFieldsWrite, ProtocolSearchSave
from app.services.protocol_page_service import live_state, save_protocol
from app.services.search.protocol_query import read_protocol_query
from app.services.search.protocol_save import save_to_protocol
from app.services.search.render.pubmed import render_query
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import Factory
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


async def commit_to_protocol(factory: Factory, pid: UUID, user: UUID, version: int) -> int:
    """Save the strategy at ``version`` to the protocol, committed; the protocol version."""
    async with factory() as db:
        base = (await live_state(db, pid)).base_version
        body = ProtocolSearchSave.model_validate(
            {"base_version": base, "fields": {}, "strategy_version": version}
        )
        await save_to_protocol(db, pid, user_id=user, body=body)
        await db.commit()
        number = (await read_protocol_query(db, pid)).protocol_version
    assert number is not None
    return number


async def commit_frozen(
    factory: Factory, pid: UUID, raw: dict[str, Any], version: int, query: str, *, saver: UUID
) -> None:
    """``freeze``, committed."""
    async with factory() as db:
        await freeze(db, pid, raw, version, query, saver=saver)
        await db.commit()


async def commit_text(factory: Factory, pid: UUID, text: str) -> int:
    """``set_text``, committed; the protocol version that wrote it."""
    async with factory() as db:
        await set_text(db, pid, text)
        await db.commit()
        number = (await read_protocol_query(db, pid)).protocol_version
    assert number is not None
    return number
