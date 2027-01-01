"""``ExtractionReviewService.keep_published`` keeps a whole form in a fixed number of statements.

It holds the run lock against a remote database, so its cost may not grow with the questions kept.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionEntityType, ExtractionField
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionReviewerDecision,
    ExtractionReviewerDecisionType,
)
from app.repositories.extraction_reviewer_state_repository import (
    ExtractionReviewerStateRepository,
)
from app.schemas.extraction_run import KeepPublishedRequest
from app.services.extraction_review_service import ExtractionReviewService
from app.services.extraction_run_write import RunWriteError
from app.services.run_lifecycle_service import RunLifecycleService
from tests.integration.conftest import SEED

Coord = tuple[UUID, UUID]


@contextmanager
def _statements(db: AsyncSession) -> Iterator[list[str]]:
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        seen.append(statement)

    engine = db.bind.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


async def _published_before(db: AsyncSession, count: int) -> tuple[UUID, list[Coord]]:
    """A run in extract with ``count`` values published before the article was reopened."""
    instance = (
        await db.scalars(
            select(ExtractionInstance)
            .where(
                ExtractionInstance.project_id == SEED.primary_project,
                ExtractionInstance.article_id.is_not(None),
            )
            .limit(1)
        )
    ).one()
    lifecycle = RunLifecycleService(db)
    run = await lifecycle.create_run(
        project_id=instance.project_id,
        article_id=instance.article_id,
        project_template_id=instance.template_id,
        user_id=SEED.primary_profile,
    )
    await lifecycle.advance_stage(
        run_id=run.id, target_stage="extract", user_id=SEED.primary_profile
    )
    fields = [
        ExtractionField(
            entity_type_id=instance.entity_type_id,
            name=f"kept_{uuid4().hex}",
            label=f"Kept {n}",
            field_type="text",
            sort_order=1000 + n,
        )
        for n in range(count)
    ]
    db.add_all(fields)
    await db.flush()
    db.add_all(
        ExtractionProposalRecord(
            run_id=run.id,
            instance_id=instance.id,
            field_id=field.id,
            source="system",
            proposed_value={"value": f"answer {n}"},
        )
        for n, field in enumerate(fields)
    )
    await db.flush()
    return run.id, [(instance.id, field.id) for field in fields]


async def _keep(
    db: AsyncSession, run_id: UUID, coordinates: list[Coord]
) -> list[ExtractionReviewerDecision]:
    return await ExtractionReviewService(db).keep_published(
        run_id=run_id, reviewer_id=SEED.primary_profile, coordinates=coordinates
    )


async def _edit(db: AsyncSession, run_id: UUID, coordinate: Coord, value: Any) -> UUID:
    decision = await ExtractionReviewService(db).record_decision(
        run_id=run_id,
        instance_id=coordinate[0],
        field_id=coordinate[1],
        reviewer_id=SEED.primary_profile,
        decision=ExtractionReviewerDecisionType.EDIT,
        value={"value": value},
        enforce_contract=False,
    )
    return decision.id


@pytest.mark.asyncio
async def test_forty_questions_cost_the_statements_of_two(db_session: AsyncSession) -> None:
    run_id, coordinates = await _published_before(db_session, 42)
    costs = []
    for first, last in ((0, 2), (2, 42)):
        db_session.expunge_all()
        with _statements(db_session) as seen:
            kept = await _keep(db_session, run_id, coordinates[first:last])
            # What the response reads costs nothing more.
            assert [d.value for d in kept] == [{"value": f"answer {n}"} for n in range(first, last)]
            assert all(d.id and d.created_at and d.rationale for d in kept)
        costs.append(len(seen))
    assert costs[0] == costs[1], costs
    assert costs[0] <= 10


@pytest.mark.asyncio
async def test_each_kept_answer_is_the_current_one(db_session: AsyncSession) -> None:
    run_id, coordinates = await _published_before(db_session, 3)
    kept = await _keep(db_session, run_id, [*coordinates, coordinates[0]])
    assert [(d.instance_id, d.field_id) for d in kept] == coordinates
    current = await ExtractionReviewerStateRepository(db_session).current_decisions(
        run_id, SEED.primary_profile
    )
    assert {d.id for d in current} == {d.id for d in kept}


@pytest.mark.asyncio
async def test_an_answer_stays_and_a_cleared_one_is_replaced(db_session: AsyncSession) -> None:
    run_id, [answered, cleared, untouched] = await _published_before(db_session, 3)
    mine = await _edit(db_session, run_id, answered, "mine")
    await _edit(db_session, run_id, cleared, None)
    kept = await _keep(db_session, run_id, [answered, cleared, untouched])
    assert [(d.instance_id, d.field_id) for d in kept] == [cleared, untouched]
    current = {
        (d.instance_id, d.field_id): d
        for d in await ExtractionReviewerStateRepository(db_session).current_decisions(
            run_id, SEED.primary_profile
        )
    }
    assert current[answered].id == mine
    assert current[cleared].value == {"value": "answer 1"}


@pytest.mark.asyncio
async def test_a_second_request_writes_nothing(db_session: AsyncSession) -> None:
    run_id, coordinates = await _published_before(db_session, 2)
    # One of them was published empty: it stays no answer, so it is asked for again.
    await db_session.execute(
        update(ExtractionProposalRecord)
        .where(
            ExtractionProposalRecord.run_id == run_id,
            ExtractionProposalRecord.field_id == coordinates[0][1],
        )
        .values(proposed_value={"value": None})
    )
    first = await _keep(db_session, run_id, coordinates)
    again = await _keep(db_session, run_id, coordinates)
    assert [d.id for d in again] == [first[0].id]
    rows = await db_session.scalar(
        select(func.count()).where(ExtractionReviewerDecision.run_id == run_id)
    )
    assert rows == 2


@pytest.mark.asyncio
async def test_a_question_that_left_the_entry_refuses_the_request(
    db_session: AsyncSession,
) -> None:
    run_id, coordinates = await _published_before(db_session, 2)
    moved = await db_session.get_one(ExtractionField, coordinates[1][1])
    other = await db_session.scalar(
        select(ExtractionEntityType.id)
        .where(ExtractionEntityType.id != moved.entity_type_id)
        .limit(1)
    )
    moved.entity_type_id = other
    await db_session.flush()
    with pytest.raises(RunWriteError, match="not on the article's form"):
        await _keep(db_session, run_id, coordinates)


def test_a_request_holds_no_more_than_a_very_large_form() -> None:
    coordinate = {"instance_id": uuid4(), "field_id": uuid4()}
    assert KeepPublishedRequest(coordinates=[coordinate] * 2000)
    with pytest.raises(ValidationError):
        KeepPublishedRequest(coordinates=[coordinate] * 2001)
