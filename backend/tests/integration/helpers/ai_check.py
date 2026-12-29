"""A project ready for a random check, and what its people do in one."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, ScreeningPolicy
from app.models.screening_ai import ScreeningAiCheck, ScreeningAiCheckRecord
from app.services.screening_ai_only import start_check
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    reading_project,
    readings,
    store_reading,
    url,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_decision

#: What ``store_reading`` stores for a record the AI alone would exclude.
AGAINST: dict[str, Any] = {
    "match": 12,
    "side": "exclude",
    "verdicts": ("not_met", "not_mentioned"),
    "quotes": ([{"source": "abstract", "start": 0, "end": 6, "text": "Adults"}], ()),
}


async def add_full_text_step(db: AsyncSession, project_id: UUID) -> None:
    db.add(
        ScreeningPolicy(
            project_id=project_id,
            phase=FULL_TEXT,
            decides="one_person",
            created_at=func.clock_timestamp() - timedelta(hours=2),
        )
    )
    await db.flush()


async def check_project(
    db: AsyncSession,
    records: int = 12,
    *,
    against: Sequence[int] = (),
    decides: str = "one_person",
    read: bool = True,
) -> tuple[UUID, list[UUID], UUID]:
    """(project, assignments, run) with a full-text step and every record read. The AI alone
    would exclude those of ``against``, by place in the list."""
    project, assignments, run = await reading_project(db, [ABSTRACT] * records, decides=decides)
    await add_full_text_step(db, project)
    if read:
        for i, assignment in enumerate(assignments):
            await store_reading(db, run, assignment, **(AGAINST if i in against else {}))
    await db.commit()
    return project, assignments, run


async def reading_of(db: AsyncSession, project_id: UUID, assignment_id: UUID) -> UUID:
    """The newest reading of the record."""
    return [r.id for r in await readings(db, project_id) if r.assignment_id == assignment_id][-1]


async def start_in(
    db: AsyncSession, project_id: UUID, order: Sequence[UUID], *, by: UUID = MANAGER
) -> UUID:
    """A committed check whose draw came out as ``order``; its id."""

    def deal(pool: list[UUID]) -> None:
        assert set(pool) == set(order)
        pool[:] = order

    check = await start_check(db, project_id=project_id, person_id=by, shuffle=deal)
    await db.commit()
    return check


async def ask_check(
    db: AsyncSession, project_id: UUID, action: str, check_id: Any = None, *, who: UUID = MANAGER
) -> Response:
    body = {"action": action} | ({} if check_id is None else {"check_id": str(check_id)})
    return await request(db, who, "POST", url(project_id, "ai/check"), body)


async def started(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    response = await ask_check(db, project_id, "start")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def finished(db: AsyncSession, project_id: UUID, check_id: Any) -> dict[str, Any]:
    response = await ask_check(db, project_id, "finish", check_id)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def check_read(db: AsyncSession, project_id: UUID, *, who: UUID = MANAGER) -> dict[str, Any]:
    response = await request(db, who, "GET", url(project_id, "ai/check"))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def missed(
    db: AsyncSession, project_id: UUID, check_id: Any, *, who: UUID = MANAGER
) -> Response:
    body = {"check_id": str(check_id)}
    return await request(db, who, "POST", url(project_id, "ai/check/missed"), body)


async def drawn(db: AsyncSession, project_id: UUID) -> list[ScreeningAiCheckRecord]:
    """The records of the newest check, in their order."""
    newest = (
        select(ScreeningAiCheck.id)
        .where(ScreeningAiCheck.project_id == project_id)
        .order_by(ScreeningAiCheck.number.desc())
        .limit(1)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(ScreeningAiCheckRecord)
        .where(ScreeningAiCheckRecord.check_id == newest)
        .order_by(ScreeningAiCheckRecord.position)
        .execution_options(populate_existing=True)
    )
    return list(rows.scalars())


async def answer_all(
    db: AsyncSession, who: UUID, records: Sequence[UUID], decision: str = "include"
) -> None:
    for record in records:
        await add_decision(db, record, who, decision)
    await db.commit()
