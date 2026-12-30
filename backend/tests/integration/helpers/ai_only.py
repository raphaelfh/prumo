"""A project where the AI decides alone, rows as the batch and a take-back store them, and the
way there through the routes."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT, ScreeningPolicy
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiDecision,
)
from app.services.screening_ai_decisions import decide_batch
from app.services.screening_ai_reading import identity_now
from tests.integration.helpers.ai_check import (
    answer_all,
    check_project,
    check_read,
    finished,
    reading_of,
    start_in,
)
from tests.integration.helpers.ai_match import MANAGER, url
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_member

#: Of ``CRITERIA``, what speaks against a record of ``ai_check.AGAINST``, and its words.
CRITERION, QUOTE = "Adults", "Adults"


async def add_choice(db: AsyncSession, project_id: UUID, decides: str, **values: Any) -> None:
    """Who decides title and abstract from now on, stored as a save does."""
    db.add(ScreeningPolicy(project_id=project_id, phase=TITLE_ABSTRACT, decides=decides, **values))
    await db.flush()


async def accepted_check(
    db: AsyncSession, project_id: UUID, records: Sequence[UUID], *, number: int = 1
) -> UUID:
    """A finished and accepted check that drew ``records``."""
    check = ScreeningAiCheck(
        project_id=project_id,
        number=number,
        identity=await identity_now(db, project_id, TITLE_ABSTRACT),
        needed=1,
        drawn=len(records),
        started_by=MANAGER,
        ended_at=func.now(),
        ended_by=MANAGER,
        ended_how="finished",
        answered=10,
        kept=10,
        left_review=0,
        dropped=0,
        placed_before=0,
        seen_before=0,
        accepted_by=MANAGER,
        accepted_at=func.now(),
    )
    db.add(check)
    await db.flush()
    for place, record in enumerate(records, start=1):
        db.add(
            ScreeningAiCheckRecord(
                check_id=check.id,
                position=place,
                assignment_id=record,
                suggestion_id=await reading_of(db, project_id, record),
            )
        )
    await db.flush()
    return check.id


async def ai_only_project(
    db: AsyncSession, records: int = 3, *, against: Sequence[int] = (), decides: str = "one_person"
) -> tuple[UUID, list[UUID], UUID]:
    """(project, assignments, accepted check): the AI decides alone and has decided nothing."""
    project, assignments, _ = await check_project(db, records, against=against, decides=decides)
    check = await accepted_check(db, project, assignments)
    await add_choice(db, project, "ai_only", ai_match=True, set_by=MANAGER)
    await db.commit()
    return project, assignments, check


async def ai_decides(
    db: AsyncSession, check_id: UUID, record: UUID, decision: str, *, at: datetime | None = None
) -> UUID:
    """The row the batch stores for a record."""
    suggestion = await db.scalar(
        select(ScreeningAiCheckRecord.suggestion_id).where(
            ScreeningAiCheckRecord.check_id == check_id,
            ScreeningAiCheckRecord.assignment_id == record,
        )
    )
    assert suggestion is not None
    grounds = {"criterion": CRITERION, "quote": QUOTE} if decision == "exclude" else {}
    row = ScreeningAiDecision(
        check_id=check_id,
        assignment_id=record,
        suggestion_id=suggestion,
        decision=decision,
        **grounds,
        **({} if at is None else {"created_at": at}),
    )
    db.add(row)
    await db.commit()
    return row.id


async def ai_taken_back(db: AsyncSession, decision_id: UUID) -> None:
    """The row a take-back stores for one decision of the AI."""
    row = await db.get_one(ScreeningAiDecision, decision_id)
    db.add(
        ScreeningAiDecision(
            check_id=row.check_id,
            assignment_id=row.assignment_id,
            suggestion_id=row.suggestion_id,
            decision="withdrawn",
            withdraws_id=row.id,
            withdrawn_by=MANAGER,
        )
    )
    await db.commit()


# --- through the routes ------------------------------------------------------------------------


async def finished_check(
    db: AsyncSession,
    records: int = 16,
    *,
    against: Sequence[int] = (12, 13),
    decides: str = "one_person",
) -> tuple[UUID, list[UUID], str]:
    """(project, assignments, check) with a result: the first ten records are kept by people. The
    AI alone would exclude ``against``, and keep the others."""
    project, assignments, _ = await check_project(db, records, against=against, decides=decides)
    check = await start_in(db, project, assignments)
    await answer_all(db, MANAGER, assignments[:10])
    if decides == "two_people":
        other = await add_member(db, project, "reviewer")
        await answer_all(db, other, assignments[:10])
    result = await finished(db, project, check)
    assert result["state"] == "result", result
    return project, assignments, str(check)


async def ask_accept(
    db: AsyncSession,
    project_id: UUID,
    *,
    who: UUID = MANAGER,
    check_id: str | None = None,
    **changed: int,
) -> Response:
    """Accept the newest result with the figures it shows now, or with ``changed`` ones."""
    read = await check_read(db, project_id)
    shown = read["acceptance"] or {}
    expected = {k: shown.get(k) or 0 for k in ("exclude", "include", "person", "affected")}
    expected |= {"dropped": read["result"]["dropped"] if read["result"] else 0} | changed
    body = {"check_id": check_id or read["check_id"], "expected": expected}
    return await request(db, who, "POST", url(project_id, "ai/check/accept"), body)


async def accepted(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    response = await ask_accept(db, project_id)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def decide_all(db: AsyncSession, project_id: UUID) -> int:
    """Run the chained batches to their end; how many handled something."""
    batches = 0
    while await decide_batch(db, project_id):
        await db.commit()
        batches += 1
    await db.commit()
    return batches


async def deciding(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    response = await request(db, MANAGER, "GET", url(project_id, "ai/decisions"))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def ask_take_back(db: AsyncSession, project_id: UUID, **changed: int) -> Response:
    expected = (await deciding(db, project_id))["take_back"] | changed
    body = {"action": "take_back", "expected": expected}
    return await request(db, MANAGER, "POST", url(project_id, "ai/decisions"), body)


async def taken_back(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    response = await ask_take_back(db, project_id)
    assert response.status_code == 200, response.text
    return response.json()["data"]
