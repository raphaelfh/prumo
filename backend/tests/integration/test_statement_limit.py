"""The limit that tells a bad plan from a machine that stood still."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.duplicates import DuplicateStatusRead
from app.services.duplicate_read_service import DuplicateReadService
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.statement_limit import read_within

AT_ONCE = (0.0, 0.0)


class _Read:
    """Counts its tries; the first ``stalled`` of them stand still for longer than the limit."""

    def __init__(self, db: AsyncSession, *, stalled: int = 0, sql: str = "SELECT 7") -> None:
        self.db, self.stalled, self.sql, self.tries = db, stalled, sql, 0

    async def __call__(self) -> int:
        self.tries += 1
        if self.tries <= self.stalled:
            await self.db.execute(text("SELECT pg_sleep(5)"))
        return int((await self.db.execute(text(self.sql))).scalar_one())


async def test_one_stall_passes(db_session: AsyncSession) -> None:
    await db_session.execute(text("CREATE TEMP TABLE kept ON COMMIT DROP AS SELECT 7 AS n"))
    read = _Read(db_session, stalled=1, sql="SELECT n FROM kept")
    assert await read_within(db_session, "200ms", read, pauses=AT_ONCE) == 7
    assert read.tries == 2
    # Only the read has the limit: a longer statement may follow it.
    await db_session.execute(text("SELECT pg_sleep(0.4)"))


async def test_one_stall_inside_a_request_passes(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await make_project(db_session)
    status, tries = DuplicateReadService.status, 0

    async def stalls_once(service: DuplicateReadService, project: UUID) -> DuplicateStatusRead:
        nonlocal tries
        tries += 1
        if tries == 1:
            await db_session.execute(text("SELECT pg_sleep(5)"))
        return await status(service, project)

    monkeypatch.setattr(DuplicateReadService, "status", stalls_once)
    path = f"/api/v1/projects/{project_id}/duplicates/check"
    response = await read_within(
        db_session,
        "500ms",
        lambda: request(db_session, SEED.primary_profile, "GET", path),
        pauses=AT_ONCE,
    )
    assert (response.status_code, tries) == (200, 2)


async def test_a_bad_plan_fails_each_time(db_session: AsyncSession) -> None:
    """Each row compared with every other, as a join of two sets that the planner takes for
    empty: 400 million pairs."""
    for better in ("hashjoin", "mergejoin"):
        await db_session.execute(text(f"SET LOCAL enable_{better} = off"))
    pairs = "SELECT count(*) FROM generate_series(1, 20000) a JOIN generate_series(1, 20000) b"
    read = _Read(db_session, sql=f"{pairs} ON a = b")
    with pytest.raises(DBAPIError, match="statement timeout"):
        await read_within(db_session, "1s", read, pauses=AT_ONCE)
    assert read.tries == 3


async def test_another_error_is_not_tried_again(db_session: AsyncSession) -> None:
    read = _Read(db_session, sql="SELECT 1 / 0")
    with pytest.raises(DBAPIError, match="division by zero"):
        await read_within(db_session, "1s", read, pauses=AT_ONCE)
    assert read.tries == 1
