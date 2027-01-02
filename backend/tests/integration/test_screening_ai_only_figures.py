"""What PRISMA, Methods and the Overview count of the records that the AI alone decided."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import MANAGER, answer, ready_to_read, url
from tests.integration.helpers.ai_only import (
    add_choice,
    ai_decides,
    ai_only_project,
    ai_taken_back,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import remove_duplicate


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _get(db: AsyncSession, project: UUID, rest: str) -> Any:
    response = await request(db, MANAGER, "GET", f"/api/v1/projects/{project}/{rest}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _prisma(db: AsyncSession, project: UUID) -> dict[str, Any]:
    counts = await _get(db, project, "prisma")
    assert counts["invariant_violations"] == []
    return counts


async def _article(db: AsyncSession, record: UUID) -> UUID:
    return (
        await db.scalars(
            select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
        )
    ).one()


async def _select(db: AsyncSession, project: UUID, records: list[UUID]) -> None:
    body = ExternalSelectionWrite(
        article_ids=[await _article(db, record) for record in records], source="Expert"
    )
    await external_selection_service.select_articles(db, project, MANAGER, body)
    await db.commit()


async def test_prisma_splits_person_and_automation(db_session: AsyncSession) -> None:
    db = db_session
    project, records, check = await ai_only_project(db, 6, against=[0, 1])
    await ai_decides(db, check, records[0], "exclude")
    await ai_decides(db, check, records[1], "exclude")
    await ai_decides(db, check, records[2], "include")
    await answer(db, MANAGER, records[3], "exclude")
    await answer(db, MANAGER, records[4], "maybe")
    counts = await _prisma(db, project)
    assert (counts["screened"], counts["not_yet_screened"], counts["screened_decided"]) == (5, 1, 5)
    assert (counts["excluded"], counts["excluded_by_automation"]) == (3, 2)
    assert (counts["sought_for_retrieval"], counts["kept_by_automation"]) == (2, 1)
    assert counts["excluded_without_reason"] == 1  # the person's
    assert (counts["ta_included"], counts["ta_maybe"]) == (1, 1)


async def test_an_answer_moves_a_record_from_automation_to_person(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record, *_), check = await ai_only_project(db, against=[0])
    made = await ai_decides(db, check, record, "exclude")
    before = await _prisma(db, project)
    assert (before["excluded"], before["excluded_by_automation"]) == (1, 1)
    read = await answer(db, MANAGER, record, "exclude")
    after = await _prisma(db, project)
    assert (after["excluded"], after["excluded_by_automation"]) == (1, 0)
    assert after["screened"] == before["screened"] == 1
    body = {"phase": TITLE_ABSTRACT, "decision_id": read["my_decision"]["id"]}
    assert (await request(db, MANAGER, "POST", url(project, "undo"), body)).status_code == 200
    assert await _prisma(db, project) == before
    await ai_taken_back(db, made)
    waits = await _prisma(db, project)
    assert (waits["screened"], waits["excluded"], waits["not_yet_screened"]) == (0, 0, 3)


async def test_the_invariants_hold(db_session: AsyncSession) -> None:
    """With selections made elsewhere and merged copies, each record is counted once."""
    db = db_session
    project, records, check = await ai_only_project(db, 6, against=[0, 1])
    out, out_selected, kept_selected, copy, kept_copy, waiting = records
    for record in (out, out_selected):
        await ai_decides(db, check, record, "exclude")
    for record in (kept_selected, kept_copy):
        await ai_decides(db, check, record, "include")
    await _select(db, project, [out_selected, kept_selected, waiting])
    counts = await _prisma(db, project)
    assert counts["externally_selected"] == 2  # the AI's exclusion gives way, its include counts
    # Nobody has read one in full, so all three are in the review by their selection alone.
    assert counts["selected_outside"] == 3
    assert sum(g["count"] for g in counts["selected_outside_groups"]) == 3
    assert (counts["screened"], counts["not_yet_screened"], counts["other_removed"]) == (3, 1, 0)
    assert (counts["excluded_by_automation"], counts["kept_by_automation"]) == (1, 2)

    await answer(db, MANAGER, copy, "exclude")
    await remove_duplicate(db, project, await _article(db, copy), await _article(db, kept_copy))
    await db.commit()
    counts = await _prisma(db, project)
    assert counts["duplicates_removed"] == 1
    assert counts["kept_by_automation"] == 1  # a person answered the copy: the AI is silent
    assert (counts["screened"], counts["not_yet_screened"], counts["other_removed"]) == (2, 1, 0)


async def test_an_outcome_without_answers_is_not_two_people(db_session: AsyncSession) -> None:
    db = db_session
    project, records, check = await ai_only_project(db, against=[0])
    await ai_decides(db, check, records[0], "exclude")
    await answer(db, MANAGER, records[1], "include")
    phase = (await _get(db, project, "reporting/methods"))["title_abstract"]
    assert (phase["decided_by_one"], phase["decided_by_two"], phase["waiting"]) == (1, 0, 1)


async def test_agreement_is_unchanged_by_ai_decisions(db_session: AsyncSession) -> None:
    db = db_session
    project, records, check = await ai_only_project(db, against=[0, 1])
    await answer(db, MANAGER, records[0], "exclude")
    await ai_decides(db, check, records[1], "exclude")
    await ai_decides(db, check, records[2], "include")
    ai = (await _get(db, project, "reporting/methods"))["screening_ai"]["title_abstract"]
    assert ai["agreement"] == {"fitted": 1, "not_fitted": 0, "lost_finding": 0}
    assert ai["second_look"] == {"kept": 0, "changed": 0, "waiting": 0}
    assert ai["answers"] == {"before": 1, "after": 0, "changed_after": 0}


async def test_the_overview_says_how_many_are_the_ais(db_session: AsyncSession) -> None:
    db = db_session
    project, records, check = await ai_only_project(db, 4, against=[0])
    await ai_decides(db, check, records[0], "exclude")
    await ai_decides(db, check, records[1], "include")
    await answer(db, MANAGER, records[2], "include")
    card = (await _get(db, project, "overview"))["screening"]["title_abstract"]
    assert card["team"] == {"enrolled": 4, "decided": 3, "decided_by_ai": 2}
    assert card["personal"]["to_screen"] == 1


async def test_everything_is_equal_when_no_ai_decision_exists(db_session: AsyncSession) -> None:
    """The replies of one person deciding, and the same once every decision was taken back."""
    db = db_session
    project, records, check = await ai_only_project(db, 4, against=[0])
    await answer(db, MANAGER, records[3], "include")
    await add_choice(db, project, "one_person", ai_match=True, set_by=MANAGER)
    await db.commit()

    async def replies() -> list[Any]:
        methods = await _get(db, project, "reporting/methods")
        return [
            await _get(db, project, "prisma"),
            {k: v for k, v in methods.items() if k not in ("screening_ai", "ai_decisions")},
            methods["screening_ai"]["title_abstract"],
            await _get(db, project, "overview"),
            await _get(db, project, f"screening/records?phase={TITLE_ABSTRACT}"),
            await _get(db, project, "articles/scope"),
        ]

    before = await replies()
    made = [
        await ai_decides(db, check, record, decision)
        for record, decision in zip(records, ["exclude", "include"], strict=False)
    ]
    assert await replies() != before
    for decision in made:
        await ai_taken_back(db, decision)
    after = await replies()
    # The kept record is at full text now, where it waits: a take-back deletes no assignment.
    assert after == before
    told = (await _get(db, project, "reporting/methods"))["ai_decisions"]
    assert (told["excluded"], told["kept"], told["taken_back"]) == (0, 0, 2)
