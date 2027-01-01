"""Blind title/abstract review over HTTP, on real Postgres: records, decisions, derived outcomes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.screening import FULL_TEXT, ScreeningDecision
from app.services.prisma_service import prisma_counts
from app.services.project_ai_context import protocol_exclusion_reasons
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    queue_order,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
REASONS = ["Wrong population", "Not ML"]
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
JAN_2 = datetime(2026, 1, 2, tzinfo=UTC)
# Spelled out, not imported: these are the reasons the screening spec names.
USUAL_REASONS = [
    "Wrong population",
    "Wrong intervention or exposure",
    "Wrong comparator",
    "Wrong outcome",
    "Wrong study design",
    "Wrong publication type",
    "Other",
]


def _assignment_path(assignment_id: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment_id}"


def _decision_path(assignment_id: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment_id}/decisions"


def _records_path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/records?phase=title_abstract"


async def _request(
    db: AsyncSession, user: UUID, method: str, path: str, body: dict[str, Any] | None = None
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()


async def _get(db: AsyncSession, user: UUID, path: str) -> Response:
    return await _request(db, user, "GET", path)


async def _decide(
    db: AsyncSession, user: UUID, assignment_id: UUID, decision: str, reason: str | None = None
) -> Response:
    body: dict[str, Any] = {"decision": decision}
    if reason is not None:
        body["exclusion_reason"] = reason
    return await _request(db, user, "POST", _decision_path(assignment_id), body)


async def _project(
    db: AsyncSession, *, rc: int, reviewers: int = 0, articles: int = 1
) -> tuple[UUID, list[UUID], list[UUID], list[UUID]]:
    """A project with the protocol's reasons, ``reviewers`` reviewers and ``articles`` enrolled.

    Returns (project, reviewer ids, article ids, assignment ids).
    """
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Wrong population", "Not ML"]}', "p": str(project_id)},
    )
    members = [await add_member(db, project_id, "reviewer") for _ in range(reviewers)]
    article_ids = [await make_screening_article(db, project_id) for _ in range(articles)]
    assignment_ids = await enroll_articles(db, project_id, article_ids, by=MANAGER)
    await set_policy(db, project_id, title_abstract={1: "one_person", 2: "two_people"}[rc])
    return project_id, members, article_ids, assignment_ids


def _error_code(response: Response) -> str:
    return response.json()["error"]["code"]


async def test_full_text_assignment_reads_by_id(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    article = await make_screening_article(db_session, project_id)
    [assignment] = await enroll_articles(
        db_session, project_id, [article], by=MANAGER, phase=FULL_TEXT
    )

    unkept = await _get(db_session, reviewer, _assignment_path(assignment))
    assert unkept.status_code == 404  # the record is not kept at title/abstract

    await set_policy(db_session, project_id, title_abstract="two_people", full_text="two_people")
    [title_abstract] = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    for member in [reviewer, await add_member(db_session, project_id, "reviewer")]:
        await add_decision(db_session, title_abstract, member, "include")
    configured = await _get(db_session, reviewer, _assignment_path(assignment))
    assert configured.status_code == 200
    assert configured.json()["data"]["status"] == "awaiting_me"


async def test_solo_outcome(db_session: AsyncSession) -> None:
    _, (reviewer,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)

    response = await _decide(db_session, reviewer, assignment, "exclude", "Not ML")

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["status"] == "decided"
    assert data["outcome"] == {
        "kind": "solo",
        "decision": "exclude",
        "exclusion_reason": "Not ML",
        "reasons_differ": False,
        "settled_by_me": False,
        "settled_by_name": None,
    }
    assert data["my_decision"]["decision"] == "exclude"
    assert data["exclusion_reasons"] == REASONS


async def test_dual_blind_until_consensus(db_session: AsyncSession) -> None:
    _, (a, b), _, (assignment,) = await _project(db_session, rc=2, reviewers=2)
    await db_session.execute(
        text("UPDATE public.profiles SET full_name = 'Reviewer B' WHERE id = :id"), {"id": str(b)}
    )

    first = await add_decision(db_session, assignment, a, "include")
    after_a = (await _get(db_session, a, _assignment_path(assignment))).json()["data"]
    assert after_a["my_decision"]["id"] == str(first)
    assert (after_a["status"], after_a["peer_decisions"], after_a["outcome"]) == (
        "awaiting_others",
        [],
        None,
    )

    b_view = (await _get(db_session, b, _assignment_path(assignment))).json()["data"]
    assert (b_view["status"], b_view["my_decision"], b_view["peer_decisions"]) == (
        "awaiting_me",
        None,
        [],
    )

    await add_decision(db_session, assignment, b, "include")
    after_b = (await _get(db_session, b, _assignment_path(assignment))).json()["data"]
    assert after_b["outcome"]["kind"] == "consensus"
    assert after_b["outcome"]["decision"] == "include"

    a_view = (await _get(db_session, a, _assignment_path(assignment))).json()["data"]
    assert a_view["status"] == "decided"
    assert len(a_view["peer_decisions"]) == 1
    peer = a_view["peer_decisions"][0]
    assert peer["id"] == after_b["my_decision"]["id"]
    assert (peer["reviewer_id"], peer["reviewer_name"], peer["decision"]) == (
        str(b),
        "Reviewer B",
        "include",
    )


async def test_conflict_is_shown_to_the_pair_and_arbitrators(
    db_session: AsyncSession,
) -> None:
    project_id, (a, b), _, (assignment,) = await _project(db_session, rc=2, reviewers=2)
    await add_decision(db_session, assignment, a, "include")
    await add_decision(db_session, assignment, b, "exclude", reason="Not ML")

    for reviewer, peer in ((a, b), (b, a)):
        view = (await _get(db_session, reviewer, _assignment_path(assignment))).json()["data"]
        assert (view["status"], view["outcome"]) == ("conflict", None)
        assert [p["reviewer_id"] for p in view["peer_decisions"]] == [str(peer)]
    third = await add_member(db_session, project_id, "reviewer")
    view = (await _get(db_session, third, _assignment_path(assignment))).json()["data"]
    assert (view["status"], view["peer_decisions"], view["outcome"]) == (
        "awaiting_others",
        [],
        None,
    )

    manager_view = (await _get(db_session, MANAGER, _assignment_path(assignment))).json()["data"]
    assert manager_view["status"] == "conflict"
    assert manager_view["my_decision"] is None
    assert {p["reviewer_id"] for p in manager_view["peer_decisions"]} == {str(a), str(b)}


async def test_reviewer_beyond_cap_is_409(db_session: AsyncSession) -> None:
    _, (a, b, c), _, (assignment,) = await _project(db_session, rc=2, reviewers=3)
    await add_decision(db_session, assignment, a, "include", created_at=JAN_1)
    await add_decision(db_session, assignment, b, "include", created_at=JAN_1)

    refused = await _decide(db_session, c, assignment, "include")
    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_REVIEWER_CAP"
    assert await _rows_of(db_session, assignment, c) == []


async def _statuses(db: AsyncSession, user: UUID, project_id: UUID) -> dict[str, str]:
    """``user``'s records-read status of every enrolled row, by assignment id."""
    rows = (await _get(db, user, _records_path(project_id))).json()["data"]["rows"]
    return {row["assignment_id"]: row["status"] for row in rows if row["assignment_id"]}


async def _rows_of(db: AsyncSession, assignment: UUID, reviewer: UUID) -> list[tuple[Any, ...]]:
    """Every decision row ``reviewer`` holds on ``assignment``, oldest first."""
    rows = await db.execute(
        select(
            ScreeningDecision.id,
            ScreeningDecision.decision,
            ScreeningDecision.exclusion_reason,
            ScreeningDecision.created_at,
        )
        .where(
            ScreeningDecision.assignment_id == assignment, ScreeningDecision.reviewer_id == reviewer
        )
        .order_by(ScreeningDecision.created_at)
    )
    return [tuple(row) for row in rows]


@pytest.mark.parametrize("phase", ["pending", "conflict", "consensus", "arbitrated"])
async def test_a_reviewers_decision_is_final(db_session: AsyncSession, phase: str) -> None:
    """A second post by the same reviewer is 409 FINAL in every phase; nothing is written."""
    _, (a, b), _, (assignment,) = await _project(db_session, rc=2, reviewers=2)
    await add_decision(db_session, assignment, a, "include", created_at=JAN_1)
    if phase != "pending":
        peer = "include" if phase == "consensus" else "exclude"
        await add_decision(db_session, assignment, b, peer, created_at=JAN_1)
    if phase == "arbitrated":
        await add_ruling(db_session, assignment, MANAGER, "exclude", created_at=JAN_2)
    before = await _rows_of(db_session, assignment, a)
    assert len(before) == 1

    refused = await _decide(db_session, a, assignment, "exclude", "Wrong population")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_FINAL"
    assert await _rows_of(db_session, assignment, a) == before


async def test_solo_re_decide_appends_and_changes_the_outcome(db_session: AsyncSession) -> None:
    project_id, (r,), (article,), (assignment,) = await _project(db_session, rc=1, reviewers=1)
    assert (await _decide(db_session, r, assignment, "include")).status_code == 200

    again = await _decide(db_session, r, assignment, "exclude", "Not ML")

    assert again.status_code == 200, again.text
    assert again.json()["data"]["outcome"] == {
        "kind": "solo",
        "decision": "exclude",
        "exclusion_reason": "Not ML",
        "reasons_differ": False,
        "settled_by_me": False,
        "settled_by_name": None,
    }
    rows = await _rows_of(db_session, assignment, r)
    assert [(row[1], row[2]) for row in rows] == [("include", None), ("exclude", "Not ML")]
    records = await _get(db_session, r, _records_path(project_id))
    (row,) = [x for x in records.json()["data"]["rows"] if x["article_id"] == str(article)]
    assert row["status"] == "excluded"


@pytest.mark.parametrize("rc", [1, 2], ids=["one_person", "two_people"])
async def test_the_same_answer_twice_is_one_row(db_session: AsyncSession, rc: int) -> None:
    db = db_session
    project_id, (r, *_), _, (assignment,) = await _project(db, rc=rc, reviewers=2)
    answer = {"decision": "exclude", "exclusion_reason": "Not ML", "rationale": "Rule based"}

    async def post(**change: Any) -> Response:
        return await _request(db, r, "POST", _decision_path(assignment), {**answer, **change})

    first, second = await post(), await post()

    assert (first.status_code, second.status_code) == (200, 200), second.text
    assert second.json()["data"] == first.json()["data"]
    rows = await _rows_of(db, assignment, r)
    assert len(rows) == 1

    undo = {"phase": "title_abstract", "decision_id": str(rows[0][0])}
    undone = await _request(db, r, "POST", f"/api/v1/projects/{project_id}/screening/undo", undo)
    assert undone.status_code == 200, undone.text
    assert undone.json()["data"]["assignment"]["my_decision"] is None
    assert undone.json()["data"]["undoable"] is None

    # An answer taken back is not my answer any more: the same one again is stored.
    assert (await post()).status_code == 200
    for change in ({"rationale": None}, {"exclusion_reason": "Wrong population"}):
        before = len(await _rows_of(db, assignment, r))
        other = await post(**change)
        added = len(await _rows_of(db, assignment, r)) - before
        if rc == 1:
            assert (other.status_code, added) == (200, 1), other.text
        else:
            assert (other.status_code, added) == (409, 0), other.text
            assert _error_code(other) == "SCREENING_DECISION_FINAL"


async def test_the_same_answer_after_a_ruling_stores_nothing(db_session: AsyncSession) -> None:
    _, (r,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)
    await add_decision(db_session, assignment, r, "include", created_at=JAN_1)
    await add_ruling(db_session, assignment, MANAGER, "exclude", created_at=JAN_2)
    before = await _rows_of(db_session, assignment, r)

    again = await _decide(db_session, r, assignment, "include")

    assert again.status_code == 200, again.text
    assert again.json()["data"]["outcome"]["kind"] == "arbitrated"
    assert await _rows_of(db_session, assignment, r) == before


async def test_solo_re_decide_skips_the_reviewer_cap(db_session: AsyncSession) -> None:
    _, (r,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)
    await add_decision(db_session, assignment, r, "include", created_at=JAN_1)

    again = await _decide(db_session, r, assignment, "maybe")

    assert again.status_code == 200, again.text


async def test_solo_re_decide_with_an_unknown_reason_is_refused(db_session: AsyncSession) -> None:
    _, (r,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)
    await add_decision(db_session, assignment, r, "include", created_at=JAN_1)
    before = await _rows_of(db_session, assignment, r)

    refused = await _decide(db_session, r, assignment, "exclude", "Old reason")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_UNKNOWN_EXCLUSION_REASON"
    assert await _rows_of(db_session, assignment, r) == before


async def test_solo_re_decide_refused_after_arbitration(db_session: AsyncSession) -> None:
    _, (r,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)
    await add_decision(db_session, assignment, r, "include", created_at=JAN_1)
    await add_ruling(db_session, assignment, MANAGER, "exclude", created_at=JAN_2)
    before = await _rows_of(db_session, assignment, r)

    refused = await _decide(db_session, r, assignment, "maybe")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_FINAL"
    assert await _rows_of(db_session, assignment, r) == before


async def test_another_reviewer_on_a_solo_record_hits_the_cap(db_session: AsyncSession) -> None:
    _, (r, s), _, (assignment,) = await _project(db_session, rc=1, reviewers=2)
    await add_decision(db_session, assignment, r, "include", created_at=JAN_1)

    refused = await _decide(db_session, s, assignment, "include")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_REVIEWER_CAP"
    assert await _rows_of(db_session, assignment, s) == []


async def test_a_reviewer_cannot_flip_a_conflict_to_consensus(db_session: AsyncSession) -> None:
    """The review's probe: A posting again after B disagreed is refused; the conflict stands."""
    project_id, (a, b), _, (assignment,) = await _project(db_session, rc=2, reviewers=2)
    await add_decision(db_session, assignment, a, "include")
    await add_decision(db_session, assignment, b, "exclude", reason="Not ML")

    refused = await _decide(db_session, a, assignment, "exclude", "Not ML")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_FINAL"
    manager_view = (await _get(db_session, MANAGER, _assignment_path(assignment))).json()["data"]
    assert (manager_view["status"], manager_view["outcome"]) == ("conflict", None)
    assert await _statuses(db_session, MANAGER, project_id) == {str(assignment): "conflict"}
    assert await _statuses(db_session, a, project_id) == {str(assignment): "conflict"}


async def test_viewer_reads_but_cannot_decide(db_session: AsyncSession) -> None:
    project_id, _, _, (assignment,) = await _project(db_session, rc=1)
    viewer = await add_member(db_session, project_id, "viewer")

    read = await _get(db_session, viewer, _assignment_path(assignment))
    assert read.status_code == 200
    assert read.json()["data"]["status"] == "awaiting_others"

    assert (await _decide(db_session, viewer, assignment, "include")).status_code == 403


async def test_outsider_and_foreign_assignment(db_session: AsyncSession) -> None:
    _, _, _, (assignment,) = await _project(db_session, rc=1, reviewers=1)
    _, (other_reviewer,), _, (own_assignment,) = await _project(db_session, rc=1, reviewers=1)

    assert (await _get(db_session, other_reviewer, _assignment_path(assignment))).status_code == 403
    foreign = await _decide(db_session, other_reviewer, assignment, "include")
    assert foreign.status_code == 403
    assert (await _get(db_session, other_reviewer, _assignment_path(uuid4()))).status_code == 404
    assert (await _decide(db_session, other_reviewer, uuid4(), "include")).status_code == 404
    assert (
        await _get(db_session, other_reviewer, _assignment_path(own_assignment))
    ).status_code == 200
    written = (
        await db_session.execute(
            select(func.count())
            .select_from(ScreeningDecision)
            .where(ScreeningDecision.assignment_id == assignment)
        )
    ).scalar_one()
    assert written == 0


async def test_unknown_exclusion_reason_is_refused(db_session: AsyncSession) -> None:
    _, (reviewer,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)

    response = await _decide(db_session, reviewer, assignment, "exclude", "Old reason")

    assert response.status_code == 409
    assert _error_code(response) == "SCREENING_UNKNOWN_EXCLUSION_REASON"


async def test_reason_on_include_is_422(db_session: AsyncSession) -> None:
    _, (reviewer,), _, (assignment,) = await _project(db_session, rc=1, reviewers=1)

    response = await _decide(db_session, reviewer, assignment, "include", "Not ML")

    assert response.status_code == 422


async def test_deleted_article_assignment_is_404(db_session: AsyncSession) -> None:
    _, (reviewer,), (article,), (assignment,) = await _project(db_session, rc=1, reviewers=1)
    assert (await _get(db_session, reviewer, _assignment_path(assignment))).status_code == 200

    await db_session.execute(
        text("DELETE FROM public.articles WHERE id = :id"), {"id": str(article)}
    )

    assert (await _get(db_session, reviewer, _assignment_path(assignment))).status_code == 404


async def test_moved_article_leaves_the_records_and_404s(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    await set_policy(db_session, project_id, title_abstract="two_people")
    moved = await make_screening_article(db_session, project_id)
    (moved_assignment,) = await enroll_articles(db_session, project_id, [moved], by=MANAGER)
    rest = [await make_screening_article(db_session, project_id) for _ in range(2)]
    await enroll_articles(db_session, project_id, rest, by=MANAGER)
    other_project = await make_project(db_session)

    before = await _statuses(db_session, reviewer, project_id)
    assert before[str(moved_assignment)] == "to_screen"
    config_before = (
        await _get(db_session, MANAGER, f"/api/v1/projects/{project_id}/screening/config")
    ).json()["data"]

    await move_article(db_session, moved, other_project)

    after = await _statuses(db_session, reviewer, project_id)
    assert str(moved_assignment) not in after
    to_screen = [s for s in before.values() if s == "to_screen"]
    assert len([s for s in after.values() if s == "to_screen"]) == len(to_screen) - 1
    assert (await _get(db_session, reviewer, _assignment_path(moved_assignment))).status_code == (
        404
    )
    assert (await _decide(db_session, reviewer, moved_assignment, "include")).status_code == 404
    written = (
        await db_session.execute(
            select(func.count())
            .select_from(ScreeningDecision)
            .where(ScreeningDecision.assignment_id == moved_assignment)
        )
    ).scalar_one()
    assert written == 0
    config_after = (
        await _get(db_session, MANAGER, f"/api/v1/projects/{project_id}/screening/config")
    ).json()["data"]
    assert config_after["enrolled"] == config_before["enrolled"] - 1


async def test_records_order_and_statuses(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Wrong population", "Not ML"]}', "p": str(project_id)},
    )
    a, b, c = [await add_member(db_session, project_id, "reviewer") for _ in range(3)]
    await set_policy(db_session, project_id, title_abstract="two_people")
    articles = [await make_screening_article(db_session, project_id) for _ in range(25)]
    ids = await enroll_articles(db_session, project_id, articles, by=MANAGER)

    before = await _statuses(db_session, a, project_id)
    order = list(before)
    assert order == [str(i) for i in queue_order(ids)]
    assert set(before.values()) == {"to_screen"}
    assert list(await _statuses(db_session, a, project_id)) == order

    one, two, three = (UUID(i) for i in order[:3])
    assert (await _decide(db_session, a, one, "include")).status_code == 200
    await add_decision(db_session, two, b, "include")
    await add_decision(db_session, two, c, "include")
    await add_ruling(db_session, three, MANAGER, "include")

    data = (await _get(db_session, a, _records_path(project_id))).json()["data"]
    after = {row["assignment_id"]: row["status"] for row in data["rows"]}
    assert list(after) == order
    assert (after[str(one)], after[str(two)], after[str(three)]) == (
        "waiting",
        "included",
        "included",
    )
    assert [s for s in after.values() if s == "to_screen"] == ["to_screen"] * 22
    assert data["exclusion_reasons"] == REASONS
    assert data["rows"][0]["title"] == "Screening article"


async def test_viewer_reads_records_with_nothing_to_screen(db_session: AsyncSession) -> None:
    project_id, _, _, (assignment,) = await _project(db_session, rc=1)
    viewer = await add_member(db_session, project_id, "viewer")

    response = await _get(db_session, viewer, _records_path(project_id))

    assert response.status_code == 200
    assert await _statuses(db_session, viewer, project_id) == {str(assignment): "in_review"}


FT_REASONS = ["Wrong population", "Wrong outcome"]


async def _ft_project(
    db: AsyncSession,
    *,
    ta_rc: int = 2,
    ft_rc: int = 2,
    reviewers: int = 3,
    criteria: list[str] = FT_REASONS,
) -> tuple[UUID, list[UUID], UUID, UUID]:
    """A project with TA and FT assignments on one article, ``criteria`` as the protocol's
    exclusions and both counts.

    Returns (project, reviewer ids, TA assignment id, FT assignment id).
    """
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": json.dumps({"exclusion": criteria}), "p": str(project_id)},
    )
    members = [await add_member(db, project_id, "reviewer") for _ in range(reviewers)]
    article = await make_screening_article(db, project_id)
    (ta,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    (ft,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    await add_ruling(db, ta, MANAGER, "include")  # kept, with no title/abstract answer
    await set_policy(
        db,
        project_id,
        title_abstract={1: "one_person", 2: "two_people"}[ta_rc],
        full_text={1: "one_person", 2: "two_people"}[ft_rc],
    )
    return project_id, members, ta, ft


async def test_full_text_refuses_maybe(db_session: AsyncSession) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session)

    refused = await _decide(db_session, a, ft, "maybe")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_NOT_IN_PHASE"
    assert await _rows_of(db_session, ft, a) == []


async def test_title_abstract_refuses_not_retrieved(db_session: AsyncSession) -> None:
    _, (a, *_), ta, _ = await _ft_project(db_session)

    refused = await _decide(db_session, a, ta, "not_retrieved")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_NOT_IN_PHASE"
    assert await _rows_of(db_session, ta, a) == []


async def test_full_text_exclude_needs_a_reason(db_session: AsyncSession) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session)

    refused = await _decide(db_session, a, ft, "exclude")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_REASON_REQUIRED"
    assert await _rows_of(db_session, ft, a) == []


async def test_full_text_not_retrieved_takes_no_reason(db_session: AsyncSession) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session)

    response = await _decide(db_session, a, ft, "not_retrieved")

    assert response.status_code == 200, response.text
    assert [(row[1], row[2]) for row in await _rows_of(db_session, ft, a)] == [
        ("not_retrieved", None)
    ]


async def test_full_text_note_is_kept(db_session: AsyncSession) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session)

    response = await _request(
        db_session,
        a,
        "POST",
        _decision_path(ft),
        {"decision": "exclude", "exclusion_reason": "Wrong outcome", "rationale": "Case report"},
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["my_decision"]["rationale"] == "Case report"
    stored = (
        await db_session.execute(
            select(ScreeningDecision.rationale).where(ScreeningDecision.assignment_id == ft)
        )
    ).scalar_one()
    assert stored == "Case report"


async def test_full_text_differing_reasons_conflict(db_session: AsyncSession) -> None:
    _, (a, b, c), _, ft = await _ft_project(db_session)
    await add_decision(db_session, ft, a, "exclude", reason="Wrong population")
    await add_decision(db_session, ft, b, "exclude", reason="Wrong outcome")

    third = (await _get(db_session, c, _assignment_path(ft))).json()["data"]
    manager = (await _get(db_session, MANAGER, _assignment_path(ft))).json()["data"]

    assert (third["status"], third["outcome"], third["peer_decisions"]) == (
        "awaiting_others",
        None,
        [],
    )
    assert (manager["status"], manager["outcome"]) == ("conflict", None)
    assert len(manager["peer_decisions"]) == 2


async def test_full_text_uses_its_own_count(db_session: AsyncSession) -> None:
    _, (a, b, *_), _, ft = await _ft_project(db_session, ta_rc=2, ft_rc=1)

    first = await _decide(db_session, a, ft, "include")
    assert first.status_code == 200, first.text
    assert first.json()["data"]["outcome"]["kind"] == "solo"

    capped = await _decide(db_session, b, ft, "include")
    assert capped.status_code == 409
    assert _error_code(capped) == "SCREENING_REVIEWER_CAP"

    again = await _decide(db_session, a, ft, "exclude", "Wrong outcome")
    assert again.status_code == 200, again.text


async def test_title_abstract_re_decide_after_full_text_is_refused(
    db_session: AsyncSession,
) -> None:
    _, (r, *_), ta, ft = await _ft_project(db_session, ta_rc=1)
    await add_decision(db_session, ta, r, "include", created_at=JAN_1)
    await add_decision(db_session, ft, r, "include", created_at=JAN_1)
    before = await _rows_of(db_session, ta, r)

    refused = await _decide(db_session, r, ta, "exclude", "Wrong population")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_PHASE_ADVANCED"
    assert await _rows_of(db_session, ta, r) == before


async def test_assignment_read_carries_the_reading_fields(db_session: AsyncSession) -> None:
    project_id, (reviewer,), (article_id,), (assignment,) = await _project(
        db_session, rc=1, reviewers=1
    )
    await db_session.execute(
        text(
            "UPDATE public.articles SET mesh_terms = ARRAY['Sepsis','Humans'],"
            " keywords = ARRAY['triage'], article_type = 'Randomized Controlled Trial',"
            " language = 'spa' WHERE id = :aid AND project_id = :pid"
        ),
        {"aid": str(article_id), "pid": str(project_id)},
    )

    response = await _get(db_session, reviewer, _assignment_path(assignment))

    assert response.status_code == 200, response.text
    article = response.json()["data"]["article"]
    assert (
        article["mesh_terms"],
        article["keywords"],
        article["article_type"],
        article["language"],
    ) == (["Sepsis", "Humans"], ["triage"], "Randomized Controlled Trial", "spa")


async def test_peer_note_stays_hidden_from_a_third_reviewer(db_session: AsyncSession) -> None:
    project_id, (a,), _, (assignment,) = await _project(db_session, rc=2, reviewers=1)
    b = await add_member(db_session, project_id, "consensus")

    await add_decision(db_session, assignment, a, "include", rationale="Adults only")
    await add_decision(
        db_session, assignment, b, "exclude", reason="Not ML", rationale="Not a model"
    )

    third = await add_member(db_session, project_id, "reviewer")
    view = (await _get(db_session, third, _assignment_path(assignment))).json()["data"]
    assert view["peer_decisions"] == []

    manager_view = (await _get(db_session, MANAGER, _assignment_path(assignment))).json()["data"]
    assert manager_view["status"] == "conflict"
    assert {p["reviewer_id"]: p["rationale"] for p in manager_view["peer_decisions"]} == {
        str(a): "Adults only",
        str(b): "Not a model",
    }


@pytest.mark.parametrize("reason", USUAL_REASONS)
async def test_without_criteria_full_text_takes_a_usual_reason(
    db_session: AsyncSession, reason: str
) -> None:
    project_id, (a, *_), _, ft = await _ft_project(db_session, criteria=[])

    response = await _decide(db_session, a, ft, "exclude", reason)

    assert response.status_code == 200, response.text
    assert [(row[1], row[2]) for row in await _rows_of(db_session, ft, a)] == [("exclude", reason)]
    assert response.json()["data"]["exclusion_reasons"] == USUAL_REASONS
    records = await _get(
        db_session, a, f"/api/v1/projects/{project_id}/screening/records?phase=full_text"
    )
    assert records.json()["data"]["exclusion_reasons"] == USUAL_REASONS


@pytest.mark.parametrize(
    ("reason", "code"),
    [("Not ML", "SCREENING_UNKNOWN_EXCLUSION_REASON"), (None, "SCREENING_REASON_REQUIRED")],
)
async def test_without_criteria_full_text_still_needs_a_listed_reason(
    db_session: AsyncSession, reason: str | None, code: str
) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session, criteria=[])

    refused = await _decide(db_session, a, ft, "exclude", reason)

    assert refused.status_code == 409
    assert _error_code(refused) == code
    assert await _rows_of(db_session, ft, a) == []


@pytest.mark.parametrize("reason", [r for r in USUAL_REASONS if r != "Other"])
async def test_one_protocol_reason_replaces_the_usual_ones(
    db_session: AsyncSession, reason: str
) -> None:
    _, (a, *_), _, ft = await _ft_project(db_session, criteria=["Not ML"])

    refused = await _decide(db_session, a, ft, "exclude", reason)

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_UNKNOWN_EXCLUSION_REASON"
    assert (await _get(db_session, a, _assignment_path(ft))).json()["data"][
        "exclusion_reasons"
    ] == ["Not ML", "Other"]


async def test_without_criteria_title_abstract_offers_no_reason(db_session: AsyncSession) -> None:
    project_id, (a, *_), ta, _ = await _ft_project(db_session, criteria=[])

    read = await _get(db_session, a, _assignment_path(ta))
    one_phase = await _get(db_session, a, _records_path(project_id))
    both = await _get(db_session, a, f"/api/v1/projects/{project_id}/screening/records")
    refused = await _decide(db_session, a, ta, "exclude", "Other")

    assert [r.json()["data"]["exclusion_reasons"] for r in (read, one_phase, both)] == [[], [], []]
    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_UNKNOWN_EXCLUSION_REASON"
    assert await _rows_of(db_session, ta, a) == []


async def test_the_same_answer_at_full_text_is_one_row(db_session: AsyncSession) -> None:
    """Sent again after the colleague answered too; another reason is no repeat."""
    db = db_session
    _, (a, b, _), _, ft = await _ft_project(db)
    first = await _decide(db, a, ft, "exclude", "Wrong outcome")
    assert (await _decide(db, b, ft, "include")).status_code == 200

    again = await _decide(db, a, ft, "exclude", "Wrong outcome")
    other = await _decide(db, a, ft, "exclude", "Wrong population")

    assert again.status_code == 200, again.text
    assert again.json()["data"] == first.json()["data"]
    assert (other.status_code, _error_code(other)) == (409, "SCREENING_DECISION_FINAL")
    assert len(await _rows_of(db, ft, a)) == 1


async def _set_criteria(db: AsyncSession, project_id: UUID, criteria: dict[str, list[str]]) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": json.dumps(criteria), "p": str(project_id)},
    )


async def test_full_text_offers_and_stores_the_criteria(db_session: AsyncSession) -> None:
    db = db_session
    project_id, (a, *_), _, ft = await _ft_project(db)
    long = "x" * 1200
    await _set_criteria(db, project_id, {"inclusion": ["Adults", long], "exclusion": ["Not ML"]})
    cut = ("Not met: " + long)[:1000]
    offered = ["Not met: Adults", cut, "Not ML", "Other"]

    read = await _get(db, a, _assignment_path(ft))
    records = await _get(db, a, f"/api/v1/projects/{project_id}/screening/records?phase=full_text")
    response = await _decide(db, a, ft, "exclude", cut)

    assert read.json()["data"]["exclusion_reasons"] == offered
    assert records.json()["data"]["exclusion_reasons"] == offered
    assert response.status_code == 200, response.text
    assert [row[2] for row in await _rows_of(db, ft, a)] == [cut]


async def test_title_abstract_reasons_and_the_ai_prompt_do_not_change(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, (a, *_), ta, _ = await _ft_project(db)
    eligibility = {"inclusion": ["Adults"], "exclusion": ["Not ML"]}
    await _set_criteria(db, project_id, eligibility)

    read = await _get(db, a, _assignment_path(ta))
    config = await _get(db, a, f"/api/v1/projects/{project_id}/screening/config")
    refused = await _decide(db, a, ta, "exclude", "Not met: Adults")

    assert read.json()["data"]["exclusion_reasons"] == ["Not ML"]
    assert config.json()["data"]["exclusion_reasons"] == ["Not ML"]
    assert protocol_exclusion_reasons(None, eligibility) == ["Not ML"]  # what the AI is given
    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_UNKNOWN_EXCLUSION_REASON"


async def test_an_unmet_inclusion_criterion_is_stored_and_counted_in_prisma(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, (a, *_), _, ft = await _ft_project(db, ft_rc=1)
    await _set_criteria(db, project_id, {"inclusion": ["Adults"], "exclusion": ["Not ML"]})

    response = await _decide(db, a, ft, "exclude", "Not met: Adults")

    assert response.status_code == 200, response.text
    counts = await prisma_counts(db, project_id)
    assert [(r.reason, r.count) for r in counts.reports_excluded_by_reason or []] == [
        ("Not met: Adults", 1)
    ]


async def test_at_title_abstract_a_reason_that_left_the_protocol_is_refused_also_on_its_own_answer(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, [a], _, [ta] = await _project(db, rc=1, reviewers=1)
    assert (await _decide(db, a, ta, "exclude", "Not ML")).status_code == 200
    await _set_criteria(db, project_id, {"exclusion": ["Wrong population"]})

    again = await _request(
        db,
        a,
        "POST",
        _decision_path(ta),
        {"decision": "exclude", "exclusion_reason": "Not ML", "rationale": "Rule based"},
    )

    assert (again.status_code, _error_code(again)) == (409, "SCREENING_UNKNOWN_EXCLUSION_REASON")
    assert len(await _rows_of(db, ta, a)) == 1


async def test_my_own_reason_that_left_the_protocol_keeps_with_a_new_note(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, (a, *_), _, ft = await _ft_project(db, ft_rc=1, criteria=["Not ML"])
    assert (await _decide(db, a, ft, "exclude", "Not ML")).status_code == 200
    await _set_criteria(db, project_id, {"exclusion": ["Wrong population"]})

    kept = await _request(
        db,
        a,
        "POST",
        _decision_path(ft),
        {"decision": "exclude", "exclusion_reason": "Not ML", "rationale": "Rule based"},
    )

    assert kept.status_code == 200, kept.text
    mine = kept.json()["data"]["my_decision"]
    assert (mine["exclusion_reason"], mine["rationale"]) == ("Not ML", "Rule based")
    assert kept.json()["data"]["exclusion_reasons"] == ["Wrong population", "Other"]
    assert len(await _rows_of(db, ft, a)) == 2
