"""Screening conflicts (as the records read shows them) and arbitration over HTTP, on real Postgres.

Timestamp trap: ``db_session`` is one outer transaction, so a default
``enrolled_at`` (``now()``) ties. A test that needs "latest" still seeds the
earlier rows with explicit past timestamps; rows written afterwards through the
API are strictly later (``created_at`` is ``clock_timestamp()``).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
)
from app.models.user import Profile
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
REASONS = ["Wrong population", "Not ML"]
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
JAN_2 = datetime(2026, 1, 2, tzinfo=UTC)
JAN_3 = datetime(2026, 1, 3, tzinfo=UTC)


def _records_path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/records?phase=title_abstract"


def _arbitration_path(assignment_id: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment_id}/arbitration"


async def _request(
    db: AsyncSession, user: UUID, method: str, path: str, body: dict[str, Any] | None = None
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()


async def _records(db: AsyncSession, user: UUID, project_id: UUID) -> Response:
    return await _request(db, user, "GET", _records_path(project_id))


async def _statuses(db: AsyncSession, user: UUID, project_id: UUID) -> dict[str, str]:
    """``user``'s records-read status of every enrolled row, by assignment id."""
    rows = (await _records(db, user, project_id)).json()["data"]["rows"]
    return {row["assignment_id"]: row["status"] for row in rows if row["assignment_id"]}


async def _rule(
    db: AsyncSession, user: UUID, assignment_id: UUID, ruled_on: list[UUID], **fields: Any
) -> Response:
    body = {"ruled_on_decision_ids": [str(i) for i in ruled_on]}
    body.update({k: str(v) if isinstance(v, UUID) else v for k, v in fields.items()})
    return await _request(db, user, "POST", _arbitration_path(assignment_id), body)


def _assignment_path(assignment_id: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment_id}"


def _error_code(response: Response) -> str:
    return response.json()["error"]["code"]


async def _named(db: AsyncSession, user: UUID, name: str) -> None:
    await db.execute(
        text("UPDATE public.profiles SET full_name = :n WHERE id = :id"),
        {"n": name, "id": str(user)},
    )


async def _project(db: AsyncSession, *, articles: int = 1) -> tuple[UUID, UUID, UUID, list[UUID]]:
    """rc 2, the protocol's reasons, reviewers A and B, ``articles`` enrolled at JAN_1 + i.

    Returns (project, A, B, assignment ids).
    """
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Wrong population", "Not ML"]}', "p": str(project_id)},
    )
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await _named(db, a, "Reviewer A")
    await _named(db, b, "Reviewer B")
    ids = [await make_screening_article(db, project_id) for _ in range(articles)]
    assignments = await enroll_articles(db, project_id, ids, by=MANAGER)
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    return project_id, a, b, assignments


async def _conflict(db: AsyncSession, assignment: UUID, a: UUID, b: UUID) -> tuple[UUID, UUID]:
    """A include at JAN_1, B exclude "Not ML" at JAN_2: a conflict. Returns (dA, dB)."""
    d_a = await add_decision(db, assignment, a, "include", created_at=JAN_1)
    d_b = await add_decision(db, assignment, b, "exclude", reason="Not ML", created_at=JAN_2)
    return d_a, d_b


async def _rulings(db: AsyncSession, assignment: UUID) -> int:
    stmt = (
        select(func.count())
        .select_from(ScreeningArbitration)
        .where(ScreeningArbitration.assignment_id == assignment)
    )
    return int((await db.execute(stmt)).scalar_one())


async def test_conflicts_show_to_arbitrators_and_the_pair(db_session: AsyncSession) -> None:
    project_id, a, b, (a1, a2, a3, a4) = await _project(db_session, articles=4)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    await add_decision(db_session, a2, a, "include", created_at=JAN_1)
    await add_decision(db_session, a2, b, "include", created_at=JAN_1)
    await add_decision(db_session, a3, a, "include", created_at=JAN_1)
    await _conflict(db_session, a4, a, b)
    a4_article = (
        await db_session.execute(
            text("SELECT article_id FROM public.screening_assignments WHERE id = :id"),
            {"id": str(a4)},
        )
    ).scalar_one()
    await move_article(db_session, a4_article, await make_project(db_session))
    consensus = await add_member(db_session, project_id, "consensus")
    viewer = await add_member(db_session, project_id, "viewer")

    for arbitrator in (MANAGER, consensus):
        response = await _records(db_session, arbitrator, project_id)
        assert response.status_code == 200
        data = response.json()["data"]
        statuses = {r["assignment_id"]: r["status"] for r in data["rows"] if r["assignment_id"]}
        assert str(a4) not in statuses
        assert [i for i, status in statuses.items() if status == "conflict"] == [str(a1)]
        assert statuses[str(a2)] == "included"
        assert data["exclusion_reasons"] == REASONS
        view = (await _request(db_session, arbitrator, "GET", _assignment_path(a1))).json()["data"]
        decisions = view["peer_decisions"]
        assert [
            (d["id"], d["reviewer_id"], d["reviewer_name"], d["decision"]) for d in decisions
        ] == [
            (str(d_a), str(a), "Reviewer A", "include"),
            (str(d_b), str(b), "Reviewer B", "exclude"),
        ]
        assert decisions[1]["exclusion_reason"] == "Not ML"

    for reviewer in (a, b):
        statuses = await _statuses(db_session, reviewer, project_id)
        assert statuses[str(a1)] == "conflict"
        view = (await _request(db_session, reviewer, "GET", _assignment_path(a1))).json()["data"]
        assert view["status"] == "conflict"
        assert [p["id"] for p in view["peer_decisions"]] == [str(d_b if reviewer == a else d_a)]
    third = await add_member(db_session, project_id, "reviewer")
    for outsider in (third, viewer):
        assert "conflict" not in (await _statuses(db_session, outsider, project_id)).values()
        view = (await _request(db_session, outsider, "GET", _assignment_path(a1))).json()["data"]
        assert (view["status"], view["peer_decisions"]) == ("awaiting_others", [])


async def test_unconfigured_project_shows_no_conflict(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    (assignment,) = await enroll_articles(
        db_session, project_id, [await make_screening_article(db_session, project_id)], by=MANAGER
    )
    await _conflict(db_session, assignment, a, b)

    response = await _records(db_session, MANAGER, project_id)
    view = (await _request(db_session, MANAGER, "GET", _assignment_path(assignment))).json()

    assert response.status_code == 200, response.text
    (row,) = response.json()["data"]["rows"]
    assert (row["status"], row["second_look"]) == ("to_screen", None)
    assert view["data"]["status"] == "awaiting_me"


async def test_rule_by_selecting_a_decision(db_session: AsyncSession) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)

    response = await _rule(db_session, MANAGER, a1, [d_a, d_b], selected_decision_id=d_b)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["outcome"] == {
        "kind": "arbitrated",
        "decision": "exclude",
        "exclusion_reason": "Not ML",
        "reasons_differ": False,
        "settled_by_me": True,
        "settled_by_name": await _name(db_session, MANAGER),
    }
    ruling = (
        await db_session.execute(
            select(ScreeningArbitration).where(ScreeningArbitration.assignment_id == a1)
        )
    ).scalar_one()
    assert (ruling.selected_decision_id, ruling.decided_by) == (d_b, MANAGER)
    assert await _statuses(db_session, MANAGER, project_id) == {str(a1): "excluded"}
    a_view = (await _request(db_session, a, "GET", f"/api/v1/screening/assignments/{a1}")).json()[
        "data"
    ]
    assert [p["id"] for p in a_view["peer_decisions"]] == [str(d_b)]


async def test_settled_by_me_is_the_author_of_the_ruling_that_stands(
    db_session: AsyncSession,
) -> None:
    _, a, b, (a1,) = await _project(db_session)
    ids = list(await _conflict(db_session, a1, a, b))

    async def settled_by_me(caller: UUID) -> bool:
        read = await _request(db_session, caller, "GET", _assignment_path(a1))
        return read.json()["data"]["outcome"]["settled_by_me"]

    assert (await _rule(db_session, a, a1, ids, decision="include")).status_code == 200
    assert [await settled_by_me(who) for who in (a, b, MANAGER)] == [True, False, False]
    assert (await _rule(db_session, b, a1, ids, decision="include")).status_code == 200
    assert [await settled_by_me(who) for who in (a, b, MANAGER)] == [False, True, False]


async def _name(db: AsyncSession, profile_id: UUID) -> str | None:
    return await db.scalar(select(Profile.full_name).where(Profile.id == profile_id))


async def test_who_settled_is_named_only_to_who_sees_the_answers(db_session: AsyncSession) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    waiting = await add_member(db_session, project_id, "reviewer")
    viewer = await add_member(db_session, project_id, "viewer")
    for who, name in ((a, "Ana Lima"), (b, "Bruno Reis")):
        await db_session.execute(update(Profile).where(Profile.id == who).values(full_name=name))
    ids = list(await _conflict(db_session, a1, a, b))

    async def read(caller: UUID) -> dict[str, Any]:
        return (await _request(db_session, caller, "GET", _assignment_path(a1))).json()["data"]

    assert (await _rule(db_session, b, a1, ids, decision="include")).status_code == 200
    for who in (a, b, MANAGER, waiting, viewer):
        seen = await read(who)
        # The rule is the one of the answers: where they show, so does the name.
        assert seen["peer_decisions"]
        assert seen["outcome"]["settled_by_name"] == "Bruno Reis"
    assert (await _rule(db_session, a, a1, ids, decision="exclude")).status_code == 200
    assert (await read(b))["outcome"]["settled_by_name"] == "Ana Lima"

    # Ruled Maybe with no full-text step it is open again, and nobody is told who ruled.
    ruling = await _seen(db_session, a, a1)
    maybe = await _rule(db_session, a, a1, ids, decision="maybe", seen_ruling_id=ruling)
    assert maybe.status_code == 200, maybe.text
    await set_policy(db_session, project_id, title_abstract="two_people", full_text="none")
    for who in (waiting, viewer):
        hidden = await read(who)
        assert (hidden["outcome"], hidden["peer_decisions"]) == (None, [])
        assert "Ana Lima" not in json.dumps(hidden)


async def _seen(db: AsyncSession, caller: UUID, assignment: UUID) -> str | None:
    """The ruling ``caller`` reads as the one that stands."""
    read = await _request(db, caller, "GET", _assignment_path(assignment))
    return read.json()["data"]["ruling_id"]


async def test_a_ruling_never_overrides_one_its_author_had_not_seen(
    db_session: AsyncSession,
) -> None:
    _, a, b, (a1,) = await _project(db_session)
    ids = list(await _conflict(db_session, a1, a, b))
    assert await _seen(db_session, a, a1) is None
    theirs = await _rule(db_session, b, a1, ids, decision="exclude", seen_ruling_id=None)
    assert theirs.status_code == 200, theirs.text

    unseen = await _rule(db_session, a, a1, ids, decision="include", seen_ruling_id=None)

    assert (unseen.status_code, _error_code(unseen)) == (409, "SCREENING_STALE_DECISIONS")
    assert await _rulings(db_session, a1) == 1

    seen = await _seen(db_session, a, a1)
    assert seen is not None
    again = await _rule(db_session, a, a1, ids, decision="include", seen_ruling_id=seen)
    assert again.status_code == 200, again.text
    assert again.json()["data"]["outcome"]["decision"] == "include"
    # B's view is now the old one.
    old = await _rule(db_session, b, a1, ids, decision="maybe", seen_ruling_id=seen)
    assert (old.status_code, _error_code(old)) == (409, "SCREENING_STALE_DECISIONS")
    assert await _rulings(db_session, a1) == 2


async def test_the_same_ruling_sent_twice_is_one_row(db_session: AsyncSession) -> None:
    """A first try whose response was lost: the second knows no ruling."""
    _, a, b, (a1,) = await _project(db_session)
    ids = list(await _conflict(db_session, a1, a, b))
    same = {"decision": "include", "rationale": "We talked", "seen_ruling_id": None}

    for _ in range(2):
        ruled = await _rule(db_session, a, a1, ids, **same)
        assert ruled.status_code == 200, ruled.text
    other_note = await _rule(db_session, a, a1, ids, **{**same, "rationale": "Twice"})
    by_b = await _rule(db_session, b, a1, ids, **same)

    assert [_error_code(r) for r in (other_note, by_b)] == ["SCREENING_STALE_DECISIONS"] * 2
    assert await _rulings(db_session, a1) == 1


async def test_a_ruling_that_settles_nothing_is_still_named(db_session: AsyncSession) -> None:
    """A ruled Maybe with no full-text step leaves the record in conflict, with no outcome."""
    project_id, a, b, (a1,) = await _project(db_session)
    ids = list(await _conflict(db_session, a1, a, b))
    ruling = await add_ruling(db_session, a1, MANAGER, "maybe", created_at=JAN_3)
    await set_policy(db_session, project_id, title_abstract="two_people", full_text="none")

    assert await _seen(db_session, a, a1) == str(ruling)
    ruled = await _rule(db_session, a, a1, ids, decision="include", seen_ruling_id=ruling)
    assert ruled.status_code == 200, ruled.text


async def test_who_may_not_rule_reads_no_ruling(db_session: AsyncSession) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    await _conflict(db_session, a1, a, b)
    await add_ruling(db_session, a1, MANAGER, "include", created_at=JAN_3)
    others = [await add_member(db_session, project_id, role) for role in ("reviewer", "viewer")]

    assert [await _seen(db_session, who, a1) for who in others] == [None, None]


async def test_rule_by_override(db_session: AsyncSession) -> None:
    _, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)

    response = await _rule(db_session, MANAGER, a1, [d_a, d_b], decision="maybe", rationale="R")

    assert response.status_code == 200, response.text
    outcome = response.json()["data"]["outcome"]
    assert (outcome["kind"], outcome["decision"], outcome["exclusion_reason"]) == (
        "arbitrated",
        "maybe",
        None,
    )
    ruling = (
        await db_session.execute(
            select(ScreeningArbitration).where(ScreeningArbitration.assignment_id == a1)
        )
    ).scalar_one()
    assert (ruling.selected_decision_id, ruling.decision, ruling.rationale) == (None, "maybe", "R")


async def test_ruling_on_part_of_the_decisions_is_409(db_session: AsyncSession) -> None:
    _, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)

    stale = await _rule(db_session, MANAGER, a1, [d_b], selected_decision_id=d_b)
    assert stale.status_code == 409
    assert _error_code(stale) == "SCREENING_STALE_DECISIONS"
    assert await _rulings(db_session, a1) == 0

    fresh = await _rule(db_session, MANAGER, a1, [d_a, d_b], selected_decision_id=d_b)
    assert fresh.status_code == 200, fresh.text


async def test_not_in_conflict_is_409(db_session: AsyncSession) -> None:
    _, a, b, (consensus, pending) = await _project(db_session, articles=2)
    c_a = await add_decision(db_session, consensus, a, "include", created_at=JAN_1)
    c_b = await add_decision(db_session, consensus, b, "include", created_at=JAN_1)
    p_a = await add_decision(db_session, pending, a, "include", created_at=JAN_1)

    for assignment, ids in ((consensus, [c_a, c_b]), (pending, [p_a])):
        response = await _rule(db_session, MANAGER, assignment, ids, decision="exclude")
        assert response.status_code == 409
        assert _error_code(response) == "SCREENING_NOT_IN_CONFLICT"
        assert await _rulings(db_session, assignment) == 0


async def test_forged_selected_decision_is_refused(db_session: AsyncSession) -> None:
    _, a, b, (a1, a5) = await _project(db_session, articles=2)
    d_a, _ = await _conflict(db_session, a1, a, b)
    _, other_b = await _conflict(db_session, a5, a, b)
    _, fa, fb, (foreign,) = await _project(db_session)
    _, foreign_b = await _conflict(db_session, foreign, fa, fb)

    for forged in (other_b, foreign_b, uuid4()):
        response = await _rule(db_session, MANAGER, a1, [d_a, forged], selected_decision_id=forged)
        assert response.status_code == 404
        assert str(forged) not in response.text
    assert await _rulings(db_session, a1) == 0


async def test_re_ruling_an_arbitrated_record(db_session: AsyncSession) -> None:
    _, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    first = await add_ruling(
        db_session, a1, MANAGER, "exclude", reason="Not ML", selected=d_b, created_at=JAN_3
    )
    snapshot = (
        (
            await db_session.execute(
                text("SELECT * FROM public.screening_arbitrations WHERE id = :id"),
                {"id": str(first)},
            )
        )
        .mappings()
        .one()
    )

    response = await _rule(db_session, MANAGER, a1, [d_a, d_b], decision="include")

    assert response.status_code == 200, response.text
    outcome = response.json()["data"]["outcome"]
    assert (outcome["kind"], outcome["decision"]) == ("arbitrated", "include")
    rows = (
        (
            await db_session.execute(
                text(
                    "SELECT * FROM public.screening_arbitrations WHERE assignment_id = :a "
                    "ORDER BY created_at, id"
                ),
                {"a": str(a1)},
            )
        )
        .mappings()
        .all()
    )
    assert len(rows) == 2
    assert dict(rows[0]) == dict(snapshot)
    assert rows[1]["decision"] == "include"


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_someone_outside_the_pair_cannot_resolve(db_session: AsyncSession, role: str) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    outsider = await add_member(db_session, project_id, role)

    response = await _rule(db_session, outsider, a1, [d_a, d_b], selected_decision_id=d_a)

    assert response.status_code == 403
    assert await _rulings(db_session, a1) == 0


@pytest.mark.parametrize("by", [0, 1], ids=["first", "second"])
@pytest.mark.parametrize("answer", ["own", "colleague", "another"])
async def test_either_of_the_pair_records_what_they_agreed(
    db_session: AsyncSession, by: int, answer: str
) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    pair, ids = (a, b), await _conflict(db_session, a1, a, b)
    me = pair[by]
    fields: dict[str, Any] = (
        {"decision": "maybe"}
        if answer == "another"
        else {"selected_decision_id": ids[by if answer == "own" else 1 - by]}
    )

    response = await _rule(db_session, me, a1, list(ids), **fields)

    assert response.status_code == 200, response.text
    expected = (
        "maybe"
        if answer == "another"
        else ("include", "exclude")[ids.index(fields["selected_decision_id"])]
    )
    data = response.json()["data"]
    assert (data["outcome"]["kind"], data["outcome"]["decision"]) == ("arbitrated", expected)
    assert data["my_decision"]["id"] == str(ids[by])
    snapshots = await assignment_states(
        db_session,
        project_id=project_id,
        phase=TITLE_ABSTRACT,
        policy=await load_policy(db_session, project_id),
    )
    ruling = snapshots[a1].ruling
    assert ruling is not None and ruling.decided_by == me


@pytest.mark.parametrize("seat_role", ["manager", "consensus", "reviewer"])
async def test_a_seated_member_sees_and_resolves_their_own_conflict(
    db_session: AsyncSession, seat_role: str
) -> None:
    project_id, _, b, (a1,) = await _project(db_session)
    seated = (
        MANAGER if seat_role == "manager" else await add_member(db_session, project_id, seat_role)
    )
    d_s, d_b = await _conflict(db_session, a1, seated, b)

    view = (await _request(db_session, seated, "GET", _assignment_path(a1))).json()["data"]
    assert (view["status"], view["outcome"]) == ("conflict", None)
    assert [p["id"] for p in view["peer_decisions"]] == [str(d_b)]
    assert await _statuses(db_session, seated, project_id) == {str(a1): "conflict"}

    ruled = await _rule(db_session, seated, a1, [d_s, d_b], selected_decision_id=d_s)

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["decision"] == "include"


@pytest.mark.parametrize("role", ["manager", "consensus"])
async def test_an_arbitrator_who_did_not_screen_resolves(
    db_session: AsyncSession, role: str
) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    who = MANAGER if role == "manager" else await add_member(db_session, project_id, role)

    ruled = await _rule(db_session, who, a1, [d_a, d_b], selected_decision_id=d_b)

    assert ruled.status_code == 200, ruled.text


async def test_a_later_final_answer_stands(db_session: AsyncSession) -> None:
    """The pair answers again over an arbitrator's ruling; every ruling is kept."""
    project_id, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    await add_ruling(db_session, a1, MANAGER, "exclude", reason="Not ML", created_at=JAN_3)

    for who, decision in ((a, "include"), (b, "maybe")):
        ruled = await _rule(db_session, who, a1, [d_a, d_b], decision=decision)
        assert ruled.status_code == 200, ruled.text
        assert ruled.json()["data"]["outcome"]["decision"] == decision

    assert await _rulings(db_session, a1) == 3


async def test_an_answer_that_moved_is_stale_for_the_pair(db_session: AsyncSession) -> None:
    _, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)

    stale = await _rule(db_session, a, a1, [d_a], decision="include")

    assert stale.status_code == 409
    assert _error_code(stale) == "SCREENING_STALE_DECISIONS"
    assert await _rulings(db_session, a1) == 0


async def test_a_held_record_is_not_in_conflict_for_the_pair(db_session: AsyncSession) -> None:
    """Held shows to nobody: no peer, name or note, and no ruling; the release shows all."""
    project_id, a, b, (a1,) = await _project(db_session)
    d_a = await add_decision(db_session, a1, a, "include")
    fresh = func.clock_timestamp() - timedelta(seconds=1)
    d_b = await add_decision(
        db_session, a1, b, "exclude", reason="Not ML", rationale="Animals", created_at=fresh
    )

    for who in (a, b, MANAGER):
        view = (await _request(db_session, who, "GET", _assignment_path(a1))).json()
        assert view["data"]["peer_decisions"] == []
        assert ("Animals" in str(view)) == (who == b)
    assert "Reviewer B" not in (await _request(db_session, a, "GET", _assignment_path(a1))).text
    refused = await _rule(db_session, a, a1, [d_a], decision="include")
    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_NOT_IN_CONFLICT"

    await withdraw_decision(db_session, a1, b, d_b)
    await add_decision(db_session, a1, b, "exclude", reason="Not ML", rationale="Animals")

    view = (await _request(db_session, a, "GET", _assignment_path(a1))).json()["data"]
    assert [(p["reviewer_name"], p["rationale"]) for p in view["peer_decisions"]] == [
        ("Reviewer B", "Animals")
    ]


async def _flags(db: AsyncSession, user: UUID, assignment: UUID) -> tuple[bool, bool]:
    data = (await _request(db, user, "GET", _assignment_path(assignment))).json()["data"]
    return data["can_change"], data["can_resolve"]


async def test_what_the_pair_and_others_may_do_with_a_record(db_session: AsyncSession) -> None:
    project_id, a, b, (pending, conflict) = await _project(db_session, articles=2)
    third = await add_member(db_session, project_id, "reviewer")
    await add_decision(db_session, pending, a, "include")
    d_a, d_b = await _conflict(db_session, conflict, a, b)

    assert await _flags(db_session, a, pending) == (False, False)
    assert await _flags(db_session, a, conflict) == (False, True)
    assert await _flags(db_session, MANAGER, conflict) == (False, True)
    assert await _flags(db_session, third, conflict) == (False, False)

    await add_ruling(db_session, conflict, MANAGER, "include", created_at=JAN_3)
    assert await _flags(db_session, a, conflict) == (False, True)
    await db_session.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(a)},
    )
    assert await _flags(db_session, a, conflict) == (False, False)


@pytest.mark.parametrize(
    ("answer", "full_text", "flags"),
    [("include", "none", (True, False)), ("maybe", "none", (True, True))],
    ids=["decided", "one-persons-maybe"],
)
async def test_one_person_may_change_their_answer(
    db_session: AsyncSession, answer: str, full_text: str, flags: tuple[bool, bool]
) -> None:
    project_id, a, _, (a1,) = await _project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text=full_text)
    await add_decision(db_session, a1, a, answer)

    assert await _flags(db_session, a, a1) == flags


async def test_nothing_changes_at_title_abstract_once_full_text_is_answered(
    db_session: AsyncSession,
) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text="two_people")
    d_a = await add_decision(db_session, a1, a, "include")
    ft = await _with_full_text(db_session, project_id, a1)
    assert await _flags(db_session, a, a1) == (True, False)
    await add_decision(db_session, ft, b, "include")
    assert await _flags(db_session, a, a1) == (False, False)

    await set_policy(
        db_session,
        project_id,
        title_abstract="two_people",
        full_text="two_people",
        at=datetime.now(UTC),
    )
    refused = await _rule(db_session, a, a1, [d_a], decision="exclude")
    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_PHASE_ADVANCED"


async def test_override_reason_must_be_in_the_protocol(db_session: AsyncSession) -> None:
    _, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)

    response = await _rule(
        db_session, MANAGER, a1, [d_a, d_b], decision="exclude", exclusion_reason="Old"
    )

    assert response.status_code == 409
    assert _error_code(response) == "SCREENING_UNKNOWN_EXCLUSION_REASON"
    assert await _rulings(db_session, a1) == 0


async def test_a_ruling_without_criteria_takes_a_usual_reason(db_session: AsyncSession) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": "{}", "p": str(project_id)},
    )
    await _keep(db_session, a1)
    ft = await _with_full_text(db_session, project_id, a1)
    d_a = await add_decision(db_session, ft, a, "include", created_at=JAN_1)
    d_b = await add_decision(db_session, ft, b, "exclude", reason="Other", created_at=JAN_2)

    ruled = await _rule(
        db_session, MANAGER, ft, [d_a, d_b], decision="exclude", exclusion_reason="Wrong comparator"
    )

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["exclusion_reason"] == "Wrong comparator"


async def test_a_usual_reason_already_given_can_still_be_agreed_on(
    db_session: AsyncSession,
) -> None:
    """The protocol has reasons of its own by now, and this one is not among them."""
    project_id, a, b, (a1,) = await _project(db_session)
    await _keep(db_session, a1)
    ft = await _with_full_text(db_session, project_id, a1)
    d_a = await add_decision(db_session, ft, a, "include", created_at=JAN_1)
    d_b = await add_decision(db_session, ft, b, "exclude", reason="Other", created_at=JAN_2)

    ruled = await _rule(db_session, MANAGER, ft, [d_a, d_b], selected_decision_id=str(d_b))

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["exclusion_reason"] == "Other"


async def _with_full_text(db: AsyncSession, project_id: UUID, ta_assignment: UUID) -> UUID:
    """Send the TA assignment's article to full text; returns the FT assignment."""
    article = (
        await db.execute(
            select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == ta_assignment)
        )
    ).scalar_one()
    (ft,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    return ft


async def _keep(db: AsyncSession, ta_assignment: UUID) -> None:
    """A title/abstract ruling to include, so the record goes on to full text."""
    await add_ruling(db, ta_assignment, MANAGER, "include", created_at=JAN_1)


@pytest.mark.parametrize(
    ("phase", "fields", "code"),
    [
        ("full_text", {"decision": "maybe"}, "SCREENING_DECISION_NOT_IN_PHASE"),
        ("title_abstract", {"decision": "not_retrieved"}, "SCREENING_DECISION_NOT_IN_PHASE"),
        ("full_text", {"decision": "exclude"}, "SCREENING_REASON_REQUIRED"),
    ],
    ids=["maybe-at-full-text", "not-retrieved-at-title-abstract", "exclude-without-reason"],
)
async def test_override_must_fit_the_phase(
    db_session: AsyncSession, phase: str, fields: dict[str, str], code: str
) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    target = a1
    if phase == "full_text":
        await _keep(db_session, a1)
        target = await _with_full_text(db_session, project_id, a1)
    d_a, d_b = await _conflict(db_session, target, a, b)

    refused = await _rule(db_session, MANAGER, target, [d_a, d_b], **fields)

    assert refused.status_code == 409
    assert _error_code(refused) == code
    assert await _rulings(db_session, target) == 0


@pytest.mark.parametrize("picked", [True, False])
async def test_maybe_cannot_settle_a_record_without_a_full_text_step(
    db_session: AsyncSession, picked: bool
) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    await set_policy(db_session, project_id, title_abstract="two_people")
    d_a = await add_decision(db_session, a1, a, "maybe")
    d_b = await add_decision(db_session, a1, b, "exclude", reason="Not ML")
    fields = {"selected_decision_id": d_a} if picked else {"decision": "maybe"}

    refused = await _rule(db_session, MANAGER, a1, [d_a, d_b], **fields)

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_NOT_IN_PHASE"
    assert await _rulings(db_session, a1) == 0


async def test_title_abstract_ruling_after_full_text_is_refused(db_session: AsyncSession) -> None:
    project_id, a, b, (a1,) = await _project(db_session)
    d_a, d_b = await _conflict(db_session, a1, a, b)
    await add_ruling(db_session, a1, MANAGER, "include", selected=d_a, created_at=JAN_3)
    ft = await _with_full_text(db_session, project_id, a1)
    await add_decision(db_session, ft, a, "include", created_at=JAN_3)

    refused = await _rule(db_session, MANAGER, a1, [d_a, d_b], decision="exclude")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_PHASE_ADVANCED"
    assert await _rulings(db_session, a1) == 1


async def _full_text_pair(
    db: AsyncSession, first: str, second: str, *, seat_manager: bool = False
) -> tuple[UUID, UUID, UUID, tuple[UUID, UUID]]:
    """An FT assignment (count 2) where A (or the manager) says ``first`` and B ``second``.

    Returns (project, FT assignment, B, (decision ids)).
    """
    project_id, a, b, (a1,) = await _project(db)
    await _keep(db, a1)
    ft = await _with_full_text(db, project_id, a1)
    first_user = MANAGER if seat_manager else a
    d_a = await add_decision(db, ft, first_user, first, created_at=JAN_1)
    d_b = await add_decision(db, ft, b, second, created_at=JAN_2)
    return project_id, ft, b, (d_a, d_b)


async def test_pdf_found_later(db_session: AsyncSession) -> None:
    _, ft, _, ruled_on = await _full_text_pair(db_session, "not_retrieved", "not_retrieved")
    seen = (await _request(db_session, MANAGER, "GET", _assignment_path(ft))).json()["data"]
    assert seen["outcome"]["decision"] == "not_retrieved"

    ruled = await _rule(db_session, MANAGER, ft, list(ruled_on), decision="include")

    assert ruled.status_code == 200, ruled.text
    outcome = ruled.json()["data"]["outcome"]
    assert (outcome["kind"], outcome["decision"]) == ("arbitrated", "include")
    assert await _rulings(db_session, ft) == 1


async def test_the_pair_records_a_pdf_found_later(db_session: AsyncSession) -> None:
    _, ft, _, ruled_on = await _full_text_pair(
        db_session, "not_retrieved", "not_retrieved", seat_manager=True
    )

    ruled = await _rule(db_session, MANAGER, ft, list(ruled_on), decision="include")

    assert ruled.status_code == 200, ruled.text
    assert await _rulings(db_session, ft) == 1


async def test_not_retrieved_vs_include_is_ruled_like_a_conflict(db_session: AsyncSession) -> None:
    _, ft, _, ruled_on = await _full_text_pair(db_session, "include", "not_retrieved")
    view = (await _request(db_session, MANAGER, "GET", _assignment_path(ft))).json()["data"]
    assert view["status"] == "conflict"

    ruled = await _rule(db_session, MANAGER, ft, list(ruled_on), selected_decision_id=ruled_on[0])

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["decision"] == "include"


async def _set_exclusions(db: AsyncSession, project_id: UUID, *criteria: str) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": json.dumps({"inclusion": ["Adults"], "exclusion": criteria}), "p": str(project_id)},
    )


async def _split_reasons(db: AsyncSession) -> tuple[UUID, UUID, UUID, list[UUID]]:
    """A full-text conflict: A excluded for "Not ML", B for "Wrong population"; then the
    protocol dropped both. Returns (project, FT assignment, A, decision ids)."""
    project_id, a, b, (a1,) = await _project(db)
    await _keep(db, a1)
    ft = await _with_full_text(db, project_id, a1)
    d_a = await add_decision(db, ft, a, "exclude", reason="Not ML", created_at=JAN_1)
    d_b = await add_decision(db, ft, b, "exclude", reason="Wrong population", created_at=JAN_2)
    await _set_exclusions(db, project_id, "Animals")
    return project_id, ft, a, [d_a, d_b]


async def test_a_ruling_takes_the_same_reasons(db_session: AsyncSession) -> None:
    _, ft, _, ruled_on = await _split_reasons(db_session)
    view = (await _request(db_session, MANAGER, "GET", _assignment_path(ft))).json()["data"]
    assert view["exclusion_reasons"] == ["Not met: Adults", "Animals", "Other"]

    ruled = await _rule(
        db_session,
        MANAGER,
        ft,
        ruled_on,
        decision="exclude",
        exclusion_reason="Not met: Adults",
    )

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["exclusion_reason"] == "Not met: Adults"


@pytest.mark.parametrize("reason", ["Not ML", "Wrong population"])
async def test_a_conflict_whose_two_reasons_left_the_protocol_takes_either(
    db_session: AsyncSession, reason: str
) -> None:
    _, ft, _, ruled_on = await _split_reasons(db_session)

    ruled = await _rule(
        db_session, MANAGER, ft, ruled_on, decision="exclude", exclusion_reason=reason
    )

    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["outcome"]["exclusion_reason"] == reason


async def test_the_standing_ruling_keeps_with_a_new_note(db_session: AsyncSession) -> None:
    db = db_session
    project_id, ft, _, ruled_on = await _split_reasons(db)
    first = await _rule(db, MANAGER, ft, ruled_on, decision="exclude", exclusion_reason="Animals")
    assert first.status_code == 200, first.text
    await _set_exclusions(db, project_id, "Case reports")

    kept = await _rule(
        db,
        MANAGER,
        ft,
        ruled_on,
        decision="exclude",
        exclusion_reason="Animals",
        rationale="Agreed again",
        seen_ruling_id=first.json()["data"]["ruling_id"],
    )

    assert kept.status_code == 200, kept.text
    assert kept.json()["data"]["outcome"]["exclusion_reason"] == "Animals"
    assert await _rulings(db, ft) == 2


async def test_a_reason_that_left_and_stands_nowhere_is_refused(db_session: AsyncSession) -> None:
    db = db_session
    project_id, ft, a, ruled_on = await _split_reasons(db)

    ruled = await _rule(
        db, MANAGER, ft, ruled_on, decision="exclude", exclusion_reason="Never offered"
    )
    # A colleague's reason does not stand for A's own answer.
    decided = await _request(
        db,
        a,
        "POST",
        f"{_assignment_path(ft)}/decisions",
        {"decision": "exclude", "exclusion_reason": "Wrong population"},
    )

    for refused in (ruled, decided):
        assert refused.status_code == 409
        assert _error_code(refused) == "SCREENING_UNKNOWN_EXCLUSION_REASON"
    assert await _rulings(db, ft) == 0
