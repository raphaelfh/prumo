"""The calibration report, computed on read from the blind prefix of the queue.

Manager-only figures: a member gets provenance only. The read is a report: it writes nothing,
and nothing in it ever becomes a decision (constitution IX)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import event, func, select, update
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.screening import ScreeningArbitration, ScreeningAssignment, ScreeningDecision
from app.schemas.external_selection import ExternalSelectionWrite
from app.services.external_selection_service import select_articles
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import (
    add_suggestion,
    make_run,
    request,
    run_prompt,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    queue_order,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import _wait

MANAGER = SEED.primary_profile
DAY_0 = datetime(2025, 1, 1, tzinfo=UTC)
FIGURES = (
    "prefix_size",
    "tp",
    "fn",
    "fp",
    "tn",
    "human_positive",
    "recall",
    "specificity",
    "not_run",
    "no_abstract",
    "failed",
    "disagreements",
)


def _path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/calibration"


async def _get(db: AsyncSession, user: UUID, project_id: UUID) -> dict[str, Any]:
    response = await request(db, user, "GET", _path(project_id))
    assert response.status_code == 200, response.text
    return response.json()["data"]


class World:
    def __init__(self, project_id: UUID, reviewer: UUID, assignments: list[UUID]) -> None:
        self.project_id, self.reviewer, self.assignments = project_id, reviewer, assignments


async def _queue(db: AsyncSession, project_id: UUID, count: int) -> list[UUID]:
    """``count`` records titled by their place in the queue; their assignments in its order."""
    articles = [await make_screening_article(db, project_id, abstract="A") for _ in range(count)]
    enrolled = await enroll_articles(db, project_id, articles, by=MANAGER)
    by_assignment = dict(zip(enrolled, articles, strict=True))
    order = queue_order(enrolled)
    for place, assignment in enumerate(order):
        await db.execute(
            update(Article)
            .where(Article.id == by_assignment[assignment])
            .values(title=f"Title {place}")
        )
    return order


async def _world(
    db: AsyncSession,
    human: list[str | None],
    ai: list[str | None],
    *,
    exposed: tuple[int, ...] = (),
    version: str = "v1",
    reviewer_count: int = 1,
    reviewer_role: str = "reviewer",
) -> World:
    """One enrolled record per ``human`` entry, in queue order. ``human[i]`` None = undecided;
    ``ai[i]`` None = no row, a verdict = an ``ok`` row, ``failed`` / ``no_abstract`` = that row.
    ``exposed`` records were decided with the AI visible."""
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, reviewer_role)
    assignments = await _queue(db, project_id, len(human))
    await set_policy(
        db, project_id, title_abstract={1: "one_person", 2: "two_people"}[reviewer_count]
    )
    run_id = await make_run(
        db, project_id, MANAGER, assignments, prompt=run_prompt(version=version)
    )
    for i, (assignment, verdict) in enumerate(zip(assignments, ai, strict=True)):
        suggestion_id = None
        if verdict in ("failed", "no_abstract"):
            await add_suggestion(db, run_id, assignment, outcome=verdict)
        elif verdict is not None:
            suggestion_id = await add_suggestion(db, run_id, assignment, suggestion=verdict)
        if human[i] is not None:
            await add_decision(
                db,
                assignment,
                reviewer,
                human[i],
                ai_suggestion_id=suggestion_id if i in exposed else None,
            )
    await db.commit()
    return World(project_id, reviewer, assignments)


async def _mark(
    db: AsyncSession, assignment: UUID, version: int, *, by: UUID | None = None
) -> None:
    """What a sorted list left on the record's answers, or on ``by``'s."""
    stmt = update(ScreeningDecision).where(ScreeningDecision.assignment_id == assignment)
    if by is not None:
        stmt = stmt.where(ScreeningDecision.reviewer_id == by)
    await db.execute(stmt.values(sorting_version=version))
    db.expire_all()


async def test_matches_the_hand_computed_two_by_two(db_session: AsyncSession) -> None:
    human = ["include"] * 5 + ["exclude"] * 5
    ai = ["include"] * 4 + ["exclude"] + ["exclude"] * 3 + ["include"] * 2
    world = await _world(db_session, human, ai)

    data = await _get(db_session, MANAGER, world.project_id)

    (key,) = data["keys"]
    assert data["prefix_size"] == 10
    assert (key["tp"], key["fn"], key["fp"], key["tn"]) == (4, 1, 2, 3)
    assert key["human_positive"] == 5
    assert key["recall"]["value"] == pytest.approx(0.8)
    assert key["recall"]["low"] == pytest.approx(0.376, abs=0.002)
    assert key["recall"]["high"] == pytest.approx(0.964, abs=0.002)
    assert key["recall"]["n"] == 5
    assert key["specificity"]["value"] == pytest.approx(0.6)
    assert key["specificity"]["low"] == pytest.approx(0.231, abs=0.002)
    assert key["specificity"]["high"] == pytest.approx(0.882, abs=0.002)
    assert key["engine"] == {"provider": "openai", "model": "gpt-4o-mini"}
    assert key["prompt"]["version"] == "v1" and key["prompt"]["protocol_revision"] == 1


async def test_the_prefix_stops_at_the_first_ai_exposed_outcome(db_session: AsyncSession) -> None:
    world = await _world(
        db_session,
        ["include", "exclude", "include", "include", "exclude", "include"],
        ["include", "exclude", "include", "include", "exclude", "include"],
        exposed=(3,),
    )
    data = await _get(db_session, MANAGER, world.project_id)
    (key,) = data["keys"]
    assert data["prefix_size"] == 3
    assert (key["tp"], key["fn"], key["fp"], key["tn"]) == (2, 0, 0, 1)


async def test_the_prefix_ends_at_the_first_record_a_sorted_list_brought(
    db_session: AsyncSession,
) -> None:
    """Though it is decided with the AI hidden. The answers before it, from the random order or
    of before that was recorded, count."""
    world = await _world(db_session, ["include", "exclude", None, "exclude"], ["include"] * 4)
    await _mark(db_session, world.assignments[1], 0)
    await add_decision(
        db_session, world.assignments[2], world.reviewer, "include", sorting_version=1
    )

    data = await _get(db_session, MANAGER, world.project_id)

    (key,) = data["keys"]
    assert data["prefix_size"] == 2
    assert (key["tp"], key["fn"], key["fp"], key["tn"]) == (1, 0, 1, 0)


@pytest.mark.parametrize("ruled", [False, True])
async def test_one_of_two_answers_from_a_sorted_list_ends_the_prefix(
    db_session: AsyncSession, ruled: bool
) -> None:
    world = await _dual_world(db_session, ["include"] * 3, ["include"] * 3)
    await _mark(db_session, world.assignments[1], 1, by=world.reviewer)
    if ruled:
        await add_ruling(db_session, world.assignments[1], MANAGER, "include")

    data = await _get(db_session, MANAGER, world.project_id)

    assert data["prefix_size"] == 1


async def test_the_prefix_stops_at_a_pending_record(db_session: AsyncSession) -> None:
    world = await _world(
        db_session,
        ["include", "exclude", None, "include"],
        ["include", "exclude", "include", "include"],
    )
    data = await _get(db_session, MANAGER, world.project_id)
    assert data["prefix_size"] == 2


async def test_the_prefix_stops_at_a_held_record(db_session: AsyncSession) -> None:
    world = await _world(db_session, ["include"] * 3, ["include"] * 3, reviewer_count=2)
    second = await add_member(db_session, world.project_id, "reviewer")
    for i, assignment in enumerate(world.assignments):
        fresh = {"created_at": func.clock_timestamp()} if i == 1 else {}
        await add_decision(db_session, assignment, second, "include", **fresh)

    data = await _get(db_session, MANAGER, world.project_id)

    assert data["prefix_size"] == 1


async def test_a_record_selected_elsewhere_does_not_stop_the_prefix(
    db_session: AsyncSession,
) -> None:
    world = await _world(db_session, ["include", None, "exclude"], ["include"] * 3)
    pending = await db_session.get(ScreeningAssignment, world.assignments[1])
    assert pending is not None
    body = ExternalSelectionWrite(article_ids=[pending.article_id], source="Hand search")
    await select_articles(db_session, world.project_id, MANAGER, body)

    data = await _get(db_session, MANAGER, world.project_id)

    assert data["prefix_size"] == 2


async def test_an_arbitrated_outcome_uses_the_ruling_flag(db_session: AsyncSession) -> None:
    """Dual review, a conflict ruled: the ruling's flag decides, whatever the decisions saw."""
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    arbitrator = await add_member(db_session, project_id, "consensus")
    assignments = await _queue(db_session, project_id, 3)
    await set_policy(db_session, project_id, title_abstract="two_people")
    run_id = await make_run(db_session, project_id, MANAGER, assignments)
    suggestions = [await add_suggestion(db_session, run_id, x) for x in assignments]
    past = DAY_0 + timedelta(days=100)
    for index, exposed_decisions, exposed_ruling in (
        (0, True, False),
        (1, False, False),
        (2, False, True),
    ):
        seen = suggestions[index] if exposed_decisions else None
        d_a = await add_decision(
            db_session, assignments[index], a, "include", ai_suggestion_id=seen, created_at=past
        )
        await add_decision(
            db_session, assignments[index], b, "exclude", ai_suggestion_id=seen, created_at=past
        )
        await add_ruling(
            db_session,
            assignments[index],
            arbitrator,
            "include",
            selected=d_a,
            created_at=past + timedelta(days=1),
            ai_suggestion_id=suggestions[index] if exposed_ruling else None,
        )
    await db_session.commit()
    data = await _get(db_session, MANAGER, project_id)
    # records 0 and 1 count (ruling hidden, whatever the decisions saw); record 2's ruling saw the AI
    assert data["prefix_size"] == 2


async def test_no_abstract_and_failed_are_counted_outside_the_two_by_two(
    db_session: AsyncSession,
) -> None:
    world = await _world(
        db_session,
        ["include", "exclude", "include", "exclude", "exclude"],
        ["include", "exclude", "no_abstract", "failed", None],
    )
    (key,) = (await _get(db_session, MANAGER, world.project_id))["keys"]
    assert (key["tp"], key["fn"], key["fp"], key["tn"]) == (1, 0, 0, 1)
    assert (key["no_abstract"], key["failed"], key["not_run"]) == (1, 1, 1)


async def test_each_run_key_is_reported_separately(db_session: AsyncSession) -> None:
    world = await _world(db_session, ["include", "exclude"], ["include", "exclude"], version="v1")
    second = await make_run(
        db_session,
        world.project_id,
        MANAGER,
        world.assignments,
        prompt=run_prompt(version="v2"),
        created_at=datetime.now(UTC) + timedelta(hours=1),
    )
    await add_suggestion(db_session, second, world.assignments[0], suggestion="exclude")
    await add_suggestion(db_session, second, world.assignments[1], suggestion="exclude")
    await db_session.commit()
    keys = (await _get(db_session, MANAGER, world.project_id))["keys"]
    by_version = {k["prompt"]["version"]: k for k in keys}
    assert set(by_version) == {"v1", "v2"}
    assert (by_version["v1"]["tp"], by_version["v1"]["tn"]) == (1, 1)
    assert (by_version["v2"]["fn"], by_version["v2"]["tn"]) == (1, 1)


async def _dual_world(db: AsyncSession, ai: list[str], human: list[str]) -> World:
    """Two reviewers who agree on every record (a final, consensus outcome), AI hidden."""
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    assignments = await _queue(db, project_id, len(human))
    await set_policy(db, project_id, title_abstract="two_people")
    run_id = await make_run(db, project_id, MANAGER, assignments)
    for assignment, verdict, decision in zip(assignments, ai, human, strict=True):
        await add_suggestion(db, run_id, assignment, suggestion=verdict)
        await add_decision(db, assignment, a, decision)
        await add_decision(db, assignment, b, decision)
    await db.commit()
    return World(project_id, a, assignments)


async def test_disagreements_are_manager_only(db_session: AsyncSession) -> None:
    world = await _dual_world(db_session, ["exclude", "exclude"], ["include", "exclude"])
    (key,) = (await _get(db_session, MANAGER, world.project_id))["keys"]
    (disagreement,) = key["disagreements"]
    assert key["disagreements_withheld"] == 0
    assert disagreement["title"] == "Title 0"
    assert (
        disagreement["human_decision"] == "include" and disagreement["ai_suggestion"] == "exclude"
    )
    assert disagreement["ai_reason"] == "because"
    assert set(disagreement) == {
        "assignment_id", "article_id", "title", "human_decision", "human_reasons",
        "ai_suggestion", "ai_reason",
    }  # fmt: skip


async def test_a_disagreement_on_a_possible_duplicate_is_withheld(db_session: AsyncSession) -> None:
    """A merge can reopen the record, so a manager must not have read the AI's verdict on it."""
    db = db_session
    world = await _dual_world(db, ["exclude", "include"], ["include", "include"])
    rows = await assignment_states(
        db,
        project_id=world.project_id,
        phase="title_abstract",
        policy=await load_policy(db, world.project_id),
    )
    article = rows[world.assignments[0]].article_id
    other = await make_screening_article(db, world.project_id, title="A copy")
    # Answered too: a copy still in the queue could end the blind prefix before the record.
    (copy,) = await enroll_articles(db, world.project_id, [other], by=MANAGER)
    for _ in range(2):
        reviewer = await add_member(db, world.project_id, "reviewer")
        await add_decision(db, copy, reviewer, "include")
    await _wait(db, world.project_id, (other, article))

    (key,) = (await _get(db, MANAGER, world.project_id))["keys"]

    assert (key["disagreements"], key["disagreements_withheld"]) == ([], 1)


async def test_a_solo_record_is_counted_but_never_listed(db_session: AsyncSession) -> None:
    """A solo reviewer can still re-decide: listing the AI's verdict would unblind that re-decision."""
    world = await _world(db_session, ["include", "exclude"], ["exclude", "exclude"])
    (key,) = (await _get(db_session, MANAGER, world.project_id))["keys"]
    assert (key["tp"], key["fn"], key["fp"], key["tn"]) == (0, 1, 0, 1)
    assert key["disagreements"] == [] and key["disagreements_withheld"] == 1
    assert "because" not in json.dumps(key)


async def test_a_re_rulable_arbitrated_record_is_counted_but_never_listed(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    arbitrator = await add_member(db_session, project_id, "consensus")
    article = await make_screening_article(db_session, project_id, title="T0", abstract="A")
    (assignment,) = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await set_policy(db_session, project_id, title_abstract="two_people")
    run_id = await make_run(db_session, project_id, MANAGER, [assignment])
    await add_suggestion(db_session, run_id, assignment, suggestion="exclude")
    d_a = await add_decision(db_session, assignment, a, "include")
    await add_decision(db_session, assignment, b, "exclude")
    await add_ruling(db_session, assignment, arbitrator, "include", selected=d_a)
    await db_session.commit()
    (key,) = (await _get(db_session, MANAGER, project_id))["keys"]
    assert key["fn"] == 1
    assert key["disagreements"] == [] and key["disagreements_withheld"] == 1


async def test_reading_the_calibration_gives_a_manager_nothing_to_unblind_a_solo_re_decision(
    db_session: AsyncSession,
) -> None:
    """The scenario: a manager-reviewer reads calibration, then re-decides a solo record with
    the AI hidden. The read carried no AI-derived record data, and the stored flag stays false."""
    world = await _world(db_session, ["include"], ["exclude"], reviewer_role="manager")
    manager_reviewer = world.reviewer
    data = await _get(db_session, manager_reviewer, world.project_id)
    (key,) = data["keys"]
    text = json.dumps(data)
    assert key["disagreements"] == [] and "because" not in text
    assert str(world.assignments[0]) not in text and "Title 0" not in text
    response = await request(
        db_session,
        manager_reviewer,
        "POST",
        f"/api/v1/screening/assignments/{world.assignments[0]}/decisions",
        {"decision": "exclude"},
    )
    assert response.status_code == 200, response.text
    flags = (
        await db_session.scalars(
            select(ScreeningDecision.ai_visible_at_decision).where(
                ScreeningDecision.assignment_id == world.assignments[0]
            )
        )
    ).all()
    assert flags and not any(flags)


async def test_prefix_fields_are_manager_only(db_session: AsyncSession) -> None:
    world = await _world(db_session, ["include", "exclude"], ["exclude", "exclude"])
    viewer = await add_member(db_session, world.project_id, "viewer")
    await db_session.commit()
    for user in (world.reviewer, viewer):
        data = await _get(db_session, user, world.project_id)
        assert data["prefix_size"] is None
        (key,) = data["keys"]
        assert all(key[name] is None for name in FIGURES if name in key)
        assert set(key) >= {"engine", "prompt", "first_run_at", "last_run_at"}
        assert key["engine"] == {"provider": "openai", "model": "gpt-4o-mini"}
        text = json.dumps(data)
        assert str(world.assignments[0]) not in text and "Title 0" not in text


async def test_an_outsider_is_refused_and_a_viewer_reads(db_session: AsyncSession) -> None:
    world = await _world(db_session, ["include"], ["include"])
    response = await request(db_session, SEED.outsider_profile, "GET", _path(world.project_id))
    assert response.status_code == 403


async def test_nothing_configured_returns_an_empty_report(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.commit()
    data = await _get(db_session, MANAGER, project_id)
    assert data["keys"] == [] and data["prefix_size"] == 0


async def test_the_calibration_read_writes_nothing(db_session: AsyncSession) -> None:
    """A report only: no INSERT/UPDATE/DELETE is issued and no decision or ruling appears."""
    world = await _world(db_session, ["include", "exclude"], ["exclude", "include"])
    statements: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        statements.append(statement.lstrip().split(None, 1)[0].upper())

    async def counts() -> tuple[int, int]:
        decisions = (
            await db_session.execute(select(func.count()).select_from(ScreeningDecision))
        ).scalar_one()
        rulings = (
            await db_session.execute(select(func.count()).select_from(ScreeningArbitration))
        ).scalar_one()
        return decisions, rulings

    before = await counts()
    event.listen(Engine, "before_cursor_execute", record)
    try:
        await _get(db_session, MANAGER, world.project_id)
    finally:
        event.remove(Engine, "before_cursor_execute", record)
    assert statements, "the listener saw no statement"
    assert not {"INSERT", "UPDATE", "DELETE"} & set(statements)
    assert await counts() == before
