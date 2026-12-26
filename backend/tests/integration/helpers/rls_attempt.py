"""One statement under a client role, rolled back: what the grants and the policies let it do."""

from __future__ import annotations

import json
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession


class Outcome(NamedTuple):
    rows: int
    error: str | None


async def attempt(
    db: AsyncSession,
    *,
    user_id: UUID,
    sql: str,
    params: dict[str, Any] | None = None,
    role: str = "authenticated",
    regrant: str | None = None,
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back.

    ``regrant`` (``"<privilege> ON <table>"``) restores one grant inside the rolled-back
    transaction so the statement reaches the POLICY floor instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant is not None:
            await db.execute(text(f"GRANT {regrant} TO {role}"))
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": role})},
        )
        await db.execute(text(f"SET LOCAL ROLE {role}"))
        result = await db.execute(text(sql), params or {})
        rows = result.scalar_one() if result.returns_rows else result.rowcount
        return Outcome(rows=int(rows), error=None)
    except DBAPIError as exc:
        return Outcome(rows=0, error=str(exc.orig))
    finally:
        await db.rollback()
