"""While a random check is open nothing of the app tells what the AI found, to nobody."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.services import screening_ai_only
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_check import (
    add_full_text_step,
    answer_all,
    ask_check,
    check_read,
    finished,
    start_in,
)
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    TITLE_ABSTRACT,
    answer,
    ask_findings,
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
    url,
    views,
)
from tests.integration.helpers.ai_only import accepted, decide_all, finished_check
from tests.integration.helpers.ai_walk import walk
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
)

OPEN = "SCREENING_AI_CHECK_OPEN"
LONG_AGO = datetime.now(UTC) - timedelta(days=2)
CHOICES = ("tick", "two people", "ai first", "paused")


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    for kick in ("kick_ai_reading", "kick_ai_decisions"):
        monkeypatch.setattr(screening_ai_tasks, kick, AsyncMock())


async def _project(
    db: AsyncSession, choice: str = "tick", *, before: int = 3
) -> tuple[UUID, list[UUID], list[UUID]]:
    """(project, records a check cannot draw, 12 that it draws). Every record is read, with
    nothing that speaks against it."""
    decides = "two_people" if choice == "two people" else "one_person"
    project, records, run = await reading_project(db, [ABSTRACT] * (before + 12), decides=decides)
    await add_full_text_step(db, project)
    for record in records:
        await store_reading(db, run, record, at=LONG_AGO)
    await db.commit()
    if choice == "ai first":
        saved = await save_choice(db, project, {"match": True, "shows": "before"})
        assert saved.status_code == 200, saved.text
    return project, records[:before], records[before:]


async def _get(db: AsyncSession, who: UUID, project: UUID, rest: str) -> dict[str, Any]:
    response = await request(db, who, "GET", url(project, rest))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _methods(db: AsyncSession, project: UUID) -> dict[str, Any]:
    response = await request(db, MANAGER, "GET", f"/api/v1/projects/{project}/reporting/methods")
    assert response.status_code == 200, response.text
    return response.json()["data"]["screening_ai"]["title_abstract"]


async def _differences(db: AsyncSession, who: UUID, project: UUID) -> list[dict[str, Any]]:
    body = {"phase": TITLE_ABSTRACT}
    response = await request(db, who, "POST", url(project, "ai/differences"), body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _ask_order(db: AsyncSession, project: UUID) -> Any:
    return await request(db, MANAGER, "POST", url(project, "ai/order"), {"phase": TITLE_ABSTRACT})


async def _end(db: AsyncSession, project: UUID, check: UUID, drawn: list[UUID], how: str) -> None:
    if how == "finish":
        await answer_all(db, MANAGER, drawn[:10])
        await finished(db, project, check)
        return
    response = await ask_check(db, project, how, check)
    assert response.status_code == 200, response.text


# --- every reply -------------------------------------------------------------------------------


async def _the_ai_says_the_opposite(db: AsyncSession, project: UUID) -> None:
    """Every stored reading of the project, over the triggers that keep them."""
    await db.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    await db.execute(text("SET LOCAL session_replication_role = replica"))
    await db.execute(
        text(
            "UPDATE screening_ai_suggestions s SET match = 3, side = 'exclude', "
            "reason = 'Zanzibar', criteria = jsonb_set(jsonb_set(s.criteria, "
            "'{0,verdict}', '\"not_met\"'), '{0,quotes}', "
            '\'[{"source": "abstract", "start": 0, "end": 6, "text": "Zanzibar"}]\') '
            "FROM screening_ai_runs r WHERE r.id = s.run_id AND r.project_id = :p"
        ),
        {"p": project},
    )
    await db.execute(
        text(
            "UPDATE screening_ai_decisions d SET criterion = 'Zanzibar', quote = 'Zanzibar' "
            "FROM screening_ai_checks c WHERE c.id = d.check_id AND c.project_id = :p "
            "AND d.decision = 'exclude'"
        ),
        {"p": project},
    )
    await db.execute(text("SET LOCAL session_replication_role = origin"))
    await db.commit()


async def _nothing_tells(
    db: AsyncSession, project: UUID, people: dict[str, UUID], records: list[UUID]
) -> None:
    """Every reply about these records is the same when every reading says the opposite."""
    places = []
    for record in records:
        article = await db.scalar(
            select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
        )
        places.append({"project_id": project, "assignment_id": record, "article_id": article})

    async def replies() -> dict[tuple[str, int, str], tuple[int, str]]:
        return {
            (role, i, route): reply
            for role, who in people.items()
            for i, place in enumerate(places)
            for route, reply in (await walk(db, who, **place)).items()
        }

    await replies()  # what a first call stores (a key term of one's own) is there from now on
    was = await replies()
    await _the_ai_says_the_opposite(db, project)
    now = await replies()

    assert {k: (was[k], now[k]) for k in was if was[k] != now[k]} == {}
    assert not [k for k, (_, body) in now.items() if "Zanzibar" in body]


@pytest.mark.parametrize("choice", CHOICES)
async def test_no_reply_holds_an_ai_result_while_a_check_is_open(
    db_session: AsyncSession, choice: str
) -> None:
    """Of a record answered before the check, during it and never, for each role: every reply
    of the app is the same when every reading says the opposite, the ones of the AI too."""
    db = db_session
    project, (before, *_), drawn = await _project(db, choice, before=1)
    people = {role: await add_member(db, project, role) for role in ("reviewer", "viewer")}
    people["manager"] = MANAGER
    colleague = await add_member(db, project, "reviewer")
    answered = [colleague, people["reviewer"]] if choice == "two people" else [people["reviewer"]]
    for who in answered:
        await add_decision(db, before, who, "exclude")
    await db.commit()
    await start_in(db, project, drawn)
    for who in answered:
        await add_decision(db, drawn[0], who, "include")
    if choice == "paused":
        await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    marks = len(await views(db, project))
    await _nothing_tells(db, project, people, [before, drawn[0], drawn[1]])
    assert len(await views(db, project)) == marks
    state = "paused" if choice == "paused" else "open"
    assert (await check_read(db, project))["state"] == state


async def test_the_setup_says_that_a_check_is_open_to_everybody(db_session: AsyncSession) -> None:
    db = db_session
    project, _, drawn = await _project(db, before=0)
    viewer = await add_member(db, project, "viewer")

    async def says() -> list[tuple[bool, bool]]:
        found = [
            (await _get(db, who, project, "config"))["ai"]["title_abstract"]
            for who in (MANAGER, viewer)
        ]
        return [(of["match"], of["checking"]) for of in found]

    assert await says() == [(True, False)] * 2
    check = await start_in(db, project, drawn)
    assert await says() == [(True, True)] * 2
    await _end(db, project, check, drawn, "give_up")
    assert await says() == [(True, False)] * 2


async def test_no_reply_holds_an_ai_finding_while_a_later_check_is_open(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With decisions of the first check standing. That the AI decided a record, and on which
    side, stays in its outcome."""
    db = db_session
    monkeypatch.setattr(screening_ai_only, "LEFT", 1)
    project, records, _ = await finished_check(db)
    await accepted(db, project)
    await decide_all(db, project)
    now = datetime.now(UTC)  # of the import: the whole test is one transaction
    articles = [await make_screening_article(db, project, abstract=ABSTRACT) for _ in range(10)]
    later = await enroll_articles(db, project, articles, by=MANAGER, enrolled_at=now)
    run = await new_run(db, project)
    for record in later:
        await store_reading(db, run, record)
    await db.commit()
    await start_in(db, project, later)
    people = {role: await add_member(db, project, role) for role in ("reviewer", "viewer")}
    people["manager"] = MANAGER
    await _nothing_tells(db, project, people, [records[12], records[10], later[0]])
    rows = (await _get(db, MANAGER, project, f"records?phase={TITLE_ABSTRACT}"))["rows"]
    told = {row["assignment_id"]: row["ai_decision"] for row in rows}
    assert told[str(records[12])] == {"decision": "exclude", "criterion": None}


# --- each place, during and after ----------------------------------------------------------------


@pytest.mark.parametrize("ends", ["finish", "give_up"])
async def test_everything_is_back_after_the_finish_and_after_giving_up(
    db_session: AsyncSession, ends: str
) -> None:
    db = db_session
    project, earlier, drawn = await _project(db, "ai first")
    await answer(db, MANAGER, earlier[0], "exclude")
    await answer(db, MANAGER, earlier[1], "include")

    async def seen() -> dict[str, Any]:
        (listed,) = await results(db, MANAGER, project, earlier[0])
        order = await _ask_order(db, project)
        return {
            "result": listed["state"],
            "findings": (await findings(db, MANAGER, earlier[0]))["state"],
            "second look": len(await _differences(db, MANAGER, project)),
            "order": 200 if order.status_code == 200 else code(order),
            "line": (await progress(db, project))["line"] is not None,
        }

    shown = {"result": "shown", "findings": "shown", "second look": 1, "order": 200, "line": True}
    assert await seen() == shown
    check = await start_in(db, project, [*drawn, earlier[2]])
    hidden = {
        "result": "hidden",
        "findings": "hidden",
        "second look": 0,
        "order": OPEN,
        "line": False,
    }
    assert await seen() == hidden
    await _end(db, project, check, [*drawn, earlier[2]], ends)
    assert await seen() == shown


async def test_show_now_and_the_order_are_refused(db_session: AsyncSession) -> None:
    db = db_session
    project, _, drawn = await _project(db, "ai first", before=0)
    await start_in(db, project, drawn)
    for refused in (
        await ask_findings(db, MANAGER, drawn[0], show_now=True),
        await _ask_order(db, project),
    ):
        assert (refused.status_code, code(refused)) == (409, OPEN)
        assert refused.json()["error"]["message"] == (
            "The AI match is hidden during the random check."
        )
    assert await views(db, project) == []


async def test_second_look_keeps_people_differ_and_loses_only_the_ai_reason(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (excluded, differ, _), drawn = await _project(db, "two people")
    one, two = [await add_member(db, project, "reviewer") for _ in range(2)]
    for who, decision in ((one, "include"), (two, "exclude")):
        await add_decision(db, excluded, who, "exclude")
        await add_decision(db, differ, who, decision)
    await db.commit()
    assert len(await _differences(db, one, project)) == 1
    await _differences(db, MANAGER, project)
    check = await start_in(db, project, [*drawn, _])

    assert await _differences(db, one, project) == []
    rows = (await _get(db, one, project, f"records?phase={TITLE_ABSTRACT}"))["rows"]
    status = {row["assignment_id"]: row["status"] for row in rows}
    assert (status[str(differ)], status[str(excluded)]) == ("conflict", "excluded")

    # The door that the second look opened is closed, in the words of any other record.
    path = f"/api/v1/screening/assignments/{excluded}"
    read = (await request(db, one, "GET", path)).json()["data"]
    ruling = {
        "ruled_on_decision_ids": [d["id"] for d in (read["my_decision"], *read["peer_decisions"])],
        "decision": "exclude",
        "seen_ruling_id": None,
    }
    refused = await request(db, one, "POST", f"{path}/arbitration", ruling)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_NOT_IN_CONFLICT")
    assert refused.json()["error"]["message"] == "This article is not in conflict."

    await ask_check(db, project, "give_up", check)
    assert (await request(db, one, "POST", f"{path}/arbitration", ruling)).status_code == 200


async def test_the_same_answer_again_confirms_nothing_while_open(db_session: AsyncSession) -> None:
    """Under one person the door is the same answer again: it stores no row meanwhile."""
    db = db_session
    project, (excluded, *rest), drawn = await _project(db)
    await answer(db, MANAGER, excluded, "exclude")
    (listed,) = await _differences(db, MANAGER, project)
    await start_in(db, project, [*drawn, *rest])
    mine = listed["settle"]["confirms_decision_id"]
    read = await answer(db, MANAGER, excluded, "exclude", confirms_decision_id=mine)
    assert read["my_decision"]["id"] == mine


async def test_methods_tell_nothing_the_ai_found_while_a_check_is_open(
    db_session: AsyncSession,
) -> None:
    """No record waits, so only the check holds the figures back."""
    db = db_session
    project, earlier, drawn = await _project(db, "ai first")
    await answer_all(db, MANAGER, earlier, "exclude")
    check = await start_in(db, project, drawn)
    await answer_all(db, MANAGER, drawn)
    during = await _methods(db, project)
    assert (during["second_look"], during["agreement"], during["line"]["value"]) == (
        None,
        None,
        None,
    )
    assert during["line"]["kept"] == 0
    assert during["ai_first"]["followed"] is None
    await finished(db, project, check)
    after = await _methods(db, project)
    assert None not in (after["second_look"], after["agreement"], after["line"]["value"])
    assert after["ai_first"]["followed"] == 0


@pytest.mark.parametrize("ends", ["finish", "give_up"])
async def test_answers_of_the_check_are_in_none_of_the_three_ai_first_counts(
    db_session: AsyncSession, ends: str
) -> None:
    db = db_session
    project, earlier, drawn = await _project(db, "ai first")
    await findings(db, MANAGER, earlier[0])
    await answer(db, MANAGER, earlier[0], "include")
    check = await start_in(db, project, [*drawn, *earlier[1:]])

    async def counts() -> tuple[int, int, int]:
        told = (await _methods(db, project))["ai_first"]
        return told["findings_shown"], told["placed"], told["neither"]

    for record in drawn[:10]:
        await answer(db, MANAGER, record, "include")
    assert await counts() == (1, 0, 0)
    assert (await ask_check(db, project, ends, check)).status_code == 200
    assert await counts() == (1, 0, 0)
    await answer(db, MANAGER, drawn[10], "include")
    assert await counts() == (1, 0, 1)


async def test_the_stored_sorting_is_untouched(db_session: AsyncSession) -> None:
    """Nobody has an order of their own during the check, and an answer says no list sorted it."""
    db = db_session
    project, earlier, drawn = await _project(db)
    listed = [str(i) for i in reversed([*earlier, *drawn])]
    await db.execute(
        text(
            "INSERT INTO screening_orders (project_id, person_id, is_on, assignment_ids, "
            "learned_at, learned_through, learned_from, version) VALUES ("
            ":p, :u, true, CAST(:ids AS uuid[]), now(), now(), 20, 1)"
        ),
        {"p": project, "u": MANAGER, "ids": listed},
    )
    await db.commit()
    rows = text("SELECT to_jsonb(o)::text FROM screening_orders o WHERE project_id = :p")

    async def stored() -> list[str]:
        return list((await db.execute(rows, {"p": project})).scalars())

    async def ordered() -> bool:
        read = await _get(db, MANAGER, project, f"records?phase={TITLE_ABSTRACT}")
        placed = [row["my_place"] is not None for row in read["rows"]]
        assert len(set(placed)) == 1 and placed[0] == (read["my_order_at"] is not None)
        return placed[0]

    async def version(record: UUID) -> int | None:
        return await db.scalar(
            select(ScreeningDecision.sorting_version).where(
                ScreeningDecision.assignment_id == record
            )
        )

    was = await stored()
    assert await ordered() is True
    check = await start_in(db, project, [*drawn, *earlier])
    assert await ordered() is False
    await answer(db, MANAGER, drawn[0], "include", from_sorted_list=True)
    assert await version(drawn[0]) == 0
    assert await stored() == was
    await ask_check(db, project, "give_up", check)
    assert await ordered() is True
    await answer(db, MANAGER, drawn[1], "include", from_sorted_list=True)
    assert await version(drawn[1]) == 1
