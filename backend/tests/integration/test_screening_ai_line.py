"""The line of the AI match over the stored records, and the one a manager sets."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    code,
    findings,
    new_run,
    progress,
    reading_project,
    ready_to_read,
    results,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_decision, add_member, add_ruling
from tests.integration.test_identified_by_source import _statements


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _policy_id(db: AsyncSession, project: UUID) -> str:
    response = await request(db, MANAGER, "GET", url(project, "policy"))
    return response.json()["data"]["title_abstract"]["id"]


async def _set(
    db: AsyncSession, project: UUID, value: int | None, *, who: UUID = MANAGER, seen: str = ""
) -> Response:
    body = {
        "phase": "title_abstract",
        "value": value,
        "expected_policy_id": seen or await _policy_id(db, project),
    }
    return await request(db, who, "PUT", url(project, "ai/line"), body)


async def _kept_project(db: AsyncSession) -> tuple[UUID, list[UUID], UUID]:
    """Twelve records with matches 10, 15 ... 65: the first ten kept, one excluded, one open."""
    project, records, run = await reading_project(db, [ABSTRACT] * 12)
    for i, record in enumerate(records):
        await store_reading(db, run, record, match=10 + 5 * i)
    for record in records[:10]:
        await add_decision(db, record, MANAGER, "include")
    await add_decision(db, records[10], MANAGER, "exclude")
    await db.commit()
    return project, records, run


async def _line(db: AsyncSession, project: UUID, who: UUID = MANAGER) -> dict[str, Any] | None:
    return (await progress(db, project, who=who))["line"]


async def test_the_line_comes_from_what_the_team_kept(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _run = await _kept_project(db)
    line = {"value": 10, "by_hand": False, "suggested": 10, "kept": 10, "kept_above": 10}
    assert await _line(db, project) == line
    assert await _line(db, project, await add_member(db, project, "reviewer")) == line
    # A ruling decides: the first is kept no more.
    await add_ruling(db, records[0], MANAGER, "exclude")
    await db.commit()
    assert await _line(db, project) == {
        "value": None,
        "by_hand": False,
        "suggested": None,
        "kept": 9,
        "kept_above": None,
    }


async def test_results_say_which_side_of_the_line(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _run = await _kept_project(db)
    assert (await _set(db, project, 20)).status_code == 200
    shown = await results(db, MANAGER, project, *records)
    assert [r["above_line"] for r in shown] == [False] * 2 + [True] * 9 + [None]
    assert shown[-1]["state"] == "hidden"
    assert (await _line(db, project))["kept_above"] == 8


async def test_results_of_an_earlier_identity_do_not_count(db_session: AsyncSession) -> None:
    db = db_session
    project, _records, _run = await _kept_project(db)
    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    assert (await _line(db, project))["kept"] == 0


async def test_a_line_by_hand_is_history_and_drops_with_new_criteria(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, _records, _run = await _kept_project(db)
    before = len(await ScreeningPolicyRepository(db).rows(project_id=project))
    for value in (40, 40, 35):  # the same one again adds nothing
        response = await _set(db, project, value)
        assert response.status_code == 200, response.text
        line = response.json()["data"]["line"]
        assert (line["value"], line["by_hand"], line["suggested"]) == (value, True, 10)
    rows = await ScreeningPolicyRepository(db).rows(project_id=project)
    assert [(r.line, r.decides, r.ai_match, r.set_by) for r in rows[before:]] == [
        (40, "one_person", True, MANAGER),
        (35, "one_person", True, MANAGER),
    ]

    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": ["Animal study"]})
    await db.commit()
    assert (await _line(db, project))["by_hand"] is False
    refused = await _set(db, project, 50)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_OFFER_CHANGED")
    await turn_on(db, project)
    await new_run(db, project)
    assert (await _line(db, project))["by_hand"] is False
    assert (await _set(db, project, 50)).status_code == 200
    assert (await _line(db, project))["value"] == 50
    back = await _set(db, project, None)
    assert back.json()["data"]["line"]["by_hand"] is False


async def test_no_line_with_two_people(db_session: AsyncSession) -> None:
    db = db_session
    project, _records, _run = await _kept_project(db)
    reviewer = await add_member(db, project, "reviewer")
    assert (await _set(db, project, 40, who=reviewer)).status_code == 403
    assert (await _set(db, project, 40)).status_code == 200
    assert (await save_choice(db, project, decides="two_people")).status_code == 200
    assert await _line(db, project) is None
    refused = await _set(db, project, 40)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")
    # Back to one person, the line of before does not come back by itself.
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert (await _line(db, project))["by_hand"] is False
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    assert await _line(db, project) is None


async def test_a_line_over_another_choice_is_refused(db_session: AsyncSession) -> None:
    db = db_session
    project, _records, _run = await _kept_project(db)
    seen = await _policy_id(db, project)
    assert (await _set(db, project, 40, seen=seen)).status_code == 200
    refused = await _set(db, project, 41, seen=seen)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_POLICY_CHANGED")
    for value in (-1, 101):
        assert (await _set(db, project, value)).status_code == 422


async def test_line_and_place_read_no_article_text(db_session: AsyncSession) -> None:
    db = db_session
    project, records, _run = await _kept_project(db)
    with _statements(db) as sent:
        await _line(db, project)
    assert not [s for s, _ in sent if "sha256" in s]
    with _statements(db) as sent:
        await findings(db, MANAGER, records[0])
    assert len([s for s, _ in sent if "sha256" in s]) == 1  # the text of the one record
