"""Undo, and the hold on a pair's outcome: what may be taken back, and that nothing the first
person reads tells whether a colleague answered a held record."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningDecision,
)
from app.services.screening_outcome import HOLD
from tests.integration.conftest import SEED
from tests.integration.helpers.form_answers import extract_article, propose_in_form
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_groups_read import _wait
from tests.integration.test_screening_rethink import CHOICES, _extraction

MANAGER = SEED.primary_profile
REASON = "Wrong population"


def _ago(**delta: int) -> Any:
    return func.clock_timestamp() - timedelta(**delta)


async def _project(db: AsyncSession, title_abstract: str, full_text: str = "none") -> UUID:
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Wrong population"]}', "p": str(project_id)},
    )
    await set_policy(db, project_id, title_abstract=title_abstract, full_text=full_text)
    return project_id


async def _record(
    db: AsyncSession, project_id: UUID, title: str = "Record", phase: str = TITLE_ABSTRACT
) -> tuple[UUID, UUID]:
    """(article id, assignment id) of a new enrolled record."""
    article = await make_screening_article(db, project_id, title=title)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=phase)
    return article, assignment


async def _decide(
    db: AsyncSession, user: UUID, assignment: UUID, decision: str, **body: Any
) -> Response:
    if decision == "exclude":
        body.setdefault("exclusion_reason", REASON)
    return await request(
        db,
        user,
        "POST",
        f"/api/v1/screening/assignments/{assignment}/decisions",
        {"decision": decision, **body},
    )


async def _answer(db: AsyncSession, user: UUID, assignment: UUID, decision: str) -> str:
    """The id of the answer ``user`` just gave through the API."""
    response = await _decide(db, user, assignment, decision)
    assert response.status_code == 200, response.text
    return response.json()["data"]["my_decision"]["id"]


async def _undo(
    db: AsyncSession,
    user: UUID,
    project_id: UUID,
    decision_id: str | UUID,
    phase: str = TITLE_ABSTRACT,
) -> Response:
    return await request(
        db,
        user,
        "POST",
        f"/api/v1/projects/{project_id}/screening/undo",
        {"phase": phase, "decision_id": str(decision_id)},
    )


async def _undone(
    db: AsyncSession, user: UUID, project_id: UUID, decision_id: str | UUID, **kw: str
) -> dict[str, Any]:
    response = await _undo(db, user, project_id, decision_id, **kw)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _assignment(db: AsyncSession, user: UUID, assignment: UUID) -> dict[str, Any]:
    response = await request(db, user, "GET", f"/api/v1/screening/assignments/{assignment}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _get(db: AsyncSession, user: UUID, project_id: UUID, path: str) -> dict[str, Any]:
    response = await request(db, user, "GET", f"/api/v1/projects/{project_id}/{path}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _code(response: Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


NOT_LAST = (409, "SCREENING_NOT_LAST_ANSWER")
CLOSED = (409, "SCREENING_UNDO_CLOSED")
FINAL = (409, "SCREENING_DECISION_FINAL")


async def test_undo_brings_the_earlier_answer_back_then_nothing(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    _, assignment = await _record(db, project_id)
    first = await _answer(db, reviewer, assignment, "include")
    second = await _answer(db, reviewer, assignment, "exclude")

    data = await _undone(db, reviewer, project_id, second)

    assert data["assignment"]["my_decision"]["id"] == first
    assert data["assignment"]["outcome"]["decision"] == "include"
    assert data["undoable"] == {
        "decision_id": first,
        "assignment_id": str(assignment),
        "leaves_included": False,  # no form of it has answers
    }

    data = await _undone(db, reviewer, project_id, first)

    assert data["assignment"]["my_decision"] is None
    assert (data["assignment"]["status"], data["undoable"]) == ("awaiting_me", None)


async def _leaves(db: AsyncSession, user: UUID, project_id: UUID) -> bool:
    data = await _get(db, user, project_id, "screening/records?phase=title_abstract")
    return data["undoable"]["leaves_included"]


async def test_undo_says_whether_an_article_with_form_answers_leaves_the_included_ones(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    article, assignment = await _record(db, project_id)

    await _answer(db, reviewer, assignment, "include")
    assert not await _leaves(db, reviewer, project_id)  # no form of it has answers
    await propose_in_form(db, project_id, article)
    assert not await _leaves(db, reviewer, project_id)  # the AI proposed, nobody answered
    await extract_article(db, project_id, article)
    assert await _leaves(db, reviewer, project_id)
    response = await _decide(db, reviewer, assignment, "include", rationale="Adults only")
    noted = response.json()["data"]["my_decision"]["id"]
    assert not await _leaves(db, reviewer, project_id)  # the first answer comes back, an include

    data = await _undone(db, reviewer, project_id, noted)

    assert data["assignment"]["outcome"]["decision"] == "include"
    assert data["undoable"]["leaves_included"]
    await _answer(db, reviewer, assignment, "exclude")
    assert not await _leaves(db, reviewer, project_id)  # it is not included now


async def test_answers_of_one_person_under_a_choice_of_two_people(
    db_session: AsyncSession,
) -> None:
    """They stand, and their author can only take back the newest: of that one alone is it told,
    after each Undo anew, that a form has answers."""
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    records = [await _record(db, project_id, title) for title in ("A", "B", "C")]
    answers = [await _answer(db, reviewer, assignment, "include") for _, assignment in records]
    for article, _ in records[:2]:
        await extract_article(db, project_id, article)

    async def told() -> list[bool]:
        data = await _get(db, reviewer, project_id, "screening/records?phase=title_abstract")
        by_id = {row["article_id"]: row for row in data["rows"]}
        rows = [by_id[str(article)] for article, _ in records]
        assert {row["status"] for row in rows} == {"included"}
        return [row["form_answers"] for row in rows]

    assert await told() == [True, True, False]  # one person: each answer can be replaced
    await set_policy(
        db, project_id, title_abstract="two_people", at=datetime.now(UTC) + timedelta(seconds=1)
    )

    assert await told() == [False, False, False]
    assert _code(await _decide(db, reviewer, records[0][1], "exclude")) == FINAL
    assert not await _leaves(db, reviewer, project_id)
    data = await _undone(db, reviewer, project_id, answers[2])
    assert data["undoable"] == {
        "decision_id": answers[1],
        "assignment_id": str(records[1][1]),
        "leaves_included": True,
    }


async def test_undo_before_full_text_takes_nothing_out_of_the_included_ones(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _project(db, "one_person", "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    article, assignment = await _record(db, project_id)
    await extract_article(db, project_id, article)
    await _answer(db, reviewer, assignment, "include")

    assert not await _leaves(db, reviewer, project_id)


async def test_two_undos_walk_back_across_records_and_one_sent_twice_is_refused(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    _, first_record = await _record(db, project_id, "A")
    _, second_record = await _record(db, project_id, "B")
    older = await _answer(db, reviewer, first_record, "include")
    newer = await _answer(db, reviewer, second_record, "include")

    assert _code(await _undo(db, reviewer, project_id, older)) == NOT_LAST
    data = await _undone(db, reviewer, project_id, newer)
    assert data["undoable"] == {
        "decision_id": older,
        "assignment_id": str(first_record),
        "leaves_included": False,
    }
    assert _code(await _undo(db, reviewer, project_id, newer)) == NOT_LAST
    await _undone(db, reviewer, project_id, older)

    for assignment in (first_record, second_record):
        assert (await _assignment(db, reviewer, assignment))["my_decision"] is None


async def test_a_withdrawn_answer_keeps_its_note_and_the_withdrawal_says_nothing(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    _, assignment = await _record(db, project_id)
    response = await _decide(db, reviewer, assignment, "exclude", rationale="Animals")
    answer = response.json()["data"]["my_decision"]["id"]

    await _undone(db, reviewer, project_id, answer)

    stmt = select(ScreeningDecision).where(ScreeningDecision.assignment_id == assignment)
    rows = {row.decision: row for row in (await db.execute(stmt)).scalars()}
    assert rows["exclude"].rationale == "Animals"
    withdrawal = rows["withdrawn"]
    assert str(withdrawal.withdraws_id) == answer
    assert (withdrawal.exclusion_reason, withdrawal.rationale) == (None, None)
    assert withdrawal.ai_visible_at_decision is False


async def test_undo_closes_once_full_text_is_answered(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _project(db, "one_person", "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    article, title_abstract = await _record(db, project_id)
    (full_text,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    first = await _answer(db, reviewer, title_abstract, "include")
    await _undone(db, reviewer, project_id, first)  # sent, and not answered there yet

    second = await _answer(db, reviewer, title_abstract, "include")
    at_full_text = await _answer(db, reviewer, full_text, "include")

    assert _code(await _undo(db, reviewer, project_id, second)) == CLOSED
    records = await _get(db, reviewer, project_id, "screening/records?phase=title_abstract")
    assert records["undoable"] is None
    data = await _undone(db, reviewer, project_id, at_full_text, phase=FULL_TEXT)
    assert data["assignment"]["my_decision"] is None
    await _undone(db, reviewer, project_id, second)


async def test_undo_closes_after_a_ruling(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    _, assignment = await _record(db, project_id)
    answer = await _answer(db, reviewer, assignment, "include")
    await add_ruling(db, assignment, MANAGER, "exclude")

    assert _code(await _undo(db, reviewer, project_id, answer)) == CLOSED


@pytest.mark.parametrize("gone", ["duplicate", "moved"])
async def test_an_answer_on_a_record_that_left_is_passed_over(
    db_session: AsyncSession, gone: str
) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    kept, first_record = await _record(db, project_id, "A")
    left, second_record = await _record(db, project_id, "B")
    older = await _answer(db, reviewer, first_record, "include")
    newer = await _answer(db, reviewer, second_record, "include")
    if gone == "duplicate":
        await remove_duplicate(db, project_id, left, kept)
    else:
        await move_article(db, left, await make_project(db))

    assert _code(await _undo(db, reviewer, project_id, newer)) == NOT_LAST
    await _undone(db, reviewer, project_id, older)


async def test_undo_needs_the_reviewer_role_and_takes_only_your_own_answer(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _project(db, "one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    _, assignment = await _record(db, project_id)
    answer = await _answer(db, reviewer, assignment, "include")
    other = await _project(db, "one_person")
    _, elsewhere = await _record(db, other)
    foreign = await _answer(db, MANAGER, elsewhere, "include")

    assert _code(await _undo(db, reviewer, project_id, foreign)) == NOT_LAST
    assert _code(await _undo(db, MANAGER, project_id, answer)) == NOT_LAST
    await db.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(reviewer)},
    )
    assert (await _undo(db, reviewer, project_id, answer)).status_code == 403


async def test_records_say_what_can_be_undone_for_their_phase(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _project(db, "two_people")
    reviewer = await add_member(db, project_id, "reviewer")
    _, assignment = await _record(db, project_id)
    answer = await _answer(db, reviewer, assignment, "include")

    phased = await _get(db, reviewer, project_id, "screening/records?phase=title_abstract")
    unphased = await _get(db, reviewer, project_id, "screening/records")

    assert phased["undoable"] == {
        "decision_id": answer,
        "assignment_id": str(assignment),
        "leaves_included": False,  # one of two answers: not included yet
    }
    assert unphased["undoable"] is None
    await db.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(reviewer)},
    )
    demoted = await _get(db, reviewer, project_id, "screening/records?phase=title_abstract")
    assert demoted["undoable"] is None


# --- the hold ---------------------------------------------------------------


async def _pair(db: AsyncSession) -> tuple[UUID, UUID, UUID, UUID]:
    """(project, first reviewer, second reviewer, assignment) with two people deciding."""
    project_id = await _project(db, "two_people")
    a, b = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    _, assignment = await _record(db, project_id)
    return project_id, a, b, assignment


async def _held(db: AsyncSession, user: UUID, assignment: UUID) -> bool:
    data = await _assignment(db, user, assignment)
    assert data["status"] in ("awaiting_others", "decided")
    assert (data["outcome"] is None) == (data["status"] == "awaiting_others")
    return data["outcome"] is None


@pytest.mark.parametrize(
    ("mine", "theirs", "held"),
    [(270, 270, True), (301, 270, True), (270, 301, True), (301, 301, False)],
)
async def test_the_hold_ends_after_five_minutes_for_both(
    db_session: AsyncSession, mine: int, theirs: int, held: bool
) -> None:
    # The exact length, here: the answers are aged by the database's own clock, which runs on while
    # a slow runner reads them, so the case inside the hold leaves it half a minute.
    assert timedelta(minutes=5) == HOLD
    db = db_session
    _, a, b, assignment = await _pair(db)
    await add_decision(db, assignment, a, "include", created_at=_ago(seconds=mine))
    await add_decision(db, assignment, b, "include", created_at=_ago(seconds=theirs))

    assert await _held(db, a, assignment) is held


async def test_each_persons_next_answer_releases_and_undoing_it_holds_nothing_again(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, a, b, assignment = await _pair(db)
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    article, sent = await _record(db, project_id, "Sent")
    for member in (a, b):
        await add_decision(db, sent, member, "include")
    (full_text,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    _, following = await _record(db, project_id, "Next")
    await _answer(db, a, assignment, "include")
    await _answer(db, b, assignment, "include")

    for member in (a, b):  # an answer in the other phase releases nothing
        await _answer(db, member, full_text, "include")
    assert await _held(db, a, assignment)
    mine = await _answer(db, a, following, "include")
    assert await _held(db, a, assignment)  # theirs is still fresh
    await _answer(db, b, following, "include")
    assert not await _held(db, a, assignment)

    await _undone(db, a, project_id, mine)
    assert not await _held(db, a, assignment)


async def test_an_answer_in_another_project_releases_nothing(db_session: AsyncSession) -> None:
    db = db_session
    _, a, b, assignment = await _pair(db)
    other = await _project(db, "one_person")
    await db.execute(
        text(
            "INSERT INTO public.project_members (project_id, user_id, role) "
            "VALUES (:p, :u, 'reviewer')"
        ),
        {"p": str(other), "u": str(a)},
    )
    _, elsewhere = await _record(db, other)
    await add_decision(db, assignment, b, "include", created_at=_ago(minutes=10))
    await _answer(db, a, assignment, "include")

    await _answer(db, a, elsewhere, "include")

    assert await _held(db, a, assignment)


async def test_a_third_person_finds_a_held_record_in_review(db_session: AsyncSession) -> None:
    db = db_session
    project_id, a, b, assignment = await _pair(db)
    third = await add_member(db, project_id, "reviewer")
    await _answer(db, a, assignment, "include")
    decision_id = await _answer(db, b, assignment, "exclude")

    assert await _held(db, third, assignment)
    assert await _held(db, MANAGER, assignment)
    records = await _get(db, third, project_id, "screening/records?phase=title_abstract")
    assert [row["status"] for row in records["rows"]] == ["in_review"]
    assert _code(await _decide(db, third, assignment, "include")) == (409, "SCREENING_REVIEWER_CAP")
    ruling = await request(
        db,
        MANAGER,
        "POST",
        f"/api/v1/screening/assignments/{assignment}/arbitration",
        {"ruled_on_decision_ids": [decision_id], "decision": "include"},
    )
    assert _code(ruling) == (409, "SCREENING_NOT_IN_CONFLICT")


# --- blind ------------------------------------------------------------------

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_TIME = re.compile(r"\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)?")


def _seen(response: Response) -> tuple[int, str]:
    """A response with what differs between two identical projects blanked."""
    body = response.json()
    body.pop("trace_id", None)
    flat = json.dumps(body, sort_keys=True)
    return response.status_code, _TIME.sub("T", _UUID.sub("U", flat))


class Held:
    """MANAGER, who screens too, has answered one record of a pair; a colleague may next."""

    def __init__(
        self, project_id: UUID, colleague: UUID, article: UUID, assignment: UUID, mine: str
    ) -> None:
        self.project_id, self.colleague, self.mine = project_id, colleague, mine
        self.article, self.assignment = article, assignment


async def _held_world(
    db: AsyncSession, phase: str, *, data: bool = True
) -> tuple[Held, tuple[str, str]]:
    choice = ("two_people", "two_people" if phase == FULL_TEXT else "none")
    project_id = await _project(db, *choice)
    colleague = await add_member(db, project_id, "reviewer")
    article, assignment = await _record(db, project_id, "Held")
    other, _ = await _record(db, project_id, "Open")
    await _wait(db, project_id, (other, article))  # an open duplicate group with the record
    if phase == FULL_TEXT:
        for member in (MANAGER, colleague):
            await add_decision(db, assignment, member, "include")
        (assignment,) = await enroll_articles(
            db, project_id, [article], by=MANAGER, phase=FULL_TEXT
        )
    if data:
        await _extraction(db, project_id, [article])
    mine = await _answer(db, MANAGER, assignment, "include")
    return Held(project_id, colleague, article, assignment, mine), choice


async def _reads(db: AsyncSession, world: Held) -> dict[str, tuple[int, str]]:
    """Every read and refused write the first person has."""
    project = f"/api/v1/projects/{world.project_id}"
    record = f"/api/v1/screening/assignments/{world.assignment}"
    calls: list[tuple[str, str, dict[str, Any] | None]] = [
        ("POST", f"{record}/decisions", {"decision": "include"}),
        ("POST", f"{record}/decisions", {"decision": "exclude", "exclusion_reason": REASON}),
        (
            "POST",
            f"{record}/arbitration",
            {"ruled_on_decision_ids": [world.mine], "decision": "include"},
        ),
        ("GET", record, None),
        *[
            ("GET", f"{project}/{path}", None)
            for path in (
                "screening/records",
                "screening/records?phase=title_abstract",
                "screening/records?phase=full_text",
                "screening/config",
                "screening/policy",
                "prisma",
                "overview",
                "articles/scope",
                "reporting/methods",
                "duplicates/check",
                "duplicates/groups",
                "duplicates/removed",
            )
        ],
        *[
            (
                "POST",
                f"{project}/screening/policy/preview",
                {"title_abstract": ta, "full_text": ft},
            )
            for ta, ft in CHOICES
        ],
    ]
    seen = {}
    for method, path, body in calls:
        response = await request(db, MANAGER, method, path, body)
        assert response.status_code < 500, response.text
        # A path that is gone answers the same whatever the colleague did.
        assert response.status_code not in (404, 405), path
        payload = response.json()
        payload.pop("trace_id", None)
        seen[f"{method} {path} {body}"] = (response.status_code, json.dumps(payload))
    return seen


@pytest.mark.parametrize("theirs", ["include", "exclude"])
@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_reads_of_a_held_record_do_not_tell_whether_the_colleague_answered(
    db_session: AsyncSession, phase: str, theirs: str
) -> None:
    db = db_session
    world, _ = await _held_world(db, phase)
    before = await _reads(db, world)
    duplicates = before[f"GET /api/v1/projects/{world.project_id}/duplicates/groups None"]
    assert json.loads(duplicates[1])["data"]["groups"]

    await _answer(db, world.colleague, world.assignment, theirs)

    assert await _reads(db, world) == before


@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_prisma_counts_a_held_record_once(db_session: AsyncSession, phase: str) -> None:
    db = db_session
    world, _ = await _held_world(db, phase)
    await _answer(db, world.colleague, world.assignment, "include")

    prisma = await _get(db, MANAGER, world.project_id, "prisma")

    assert (prisma["screened"], prisma["not_yet_screened"]) == (1, 1)


async def _writes(
    db: AsyncSession, phase: str, call: tuple[str, str] | None, *, data: bool, theirs: str | None
) -> tuple[int, str]:
    """A save of ``call`` (``None``: an undo) on a new held record."""
    world, _ = await _held_world(db, phase, data=data)
    if theirs is not None:
        await _answer(db, world.colleague, world.assignment, theirs)
    if call is None:
        return _seen(await _undo(db, MANAGER, world.project_id, world.mine, phase=phase))
    read = await _get(db, MANAGER, world.project_id, "screening/policy")
    body = {
        "title_abstract": call[0],
        "full_text": call[1],
        "expected_title_abstract_id": read["title_abstract"]["id"],
        "expected_full_text_id": read["full_text"]["id"],
    }
    path = f"/api/v1/projects/{world.project_id}/screening/policy"
    return _seen(await request(db, MANAGER, "PUT", path, body))


@pytest.mark.parametrize("theirs", ["include", "exclude"])
@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_undo_of_a_held_record_does_not_tell_either(
    db_session: AsyncSession, phase: str, theirs: str
) -> None:
    db = db_session
    alone = await _writes(db, phase, None, data=True, theirs=None)

    assert alone[0] == 200
    assert await _writes(db, phase, None, data=True, theirs=theirs) == alone


@pytest.mark.parametrize("data", [True, False], ids=["with_data", "without_data"])
@pytest.mark.parametrize("new", CHOICES, ids="+".join)
@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_saving_over_a_held_record_does_not_tell_either(
    db_session: AsyncSession, phase: str, new: tuple[str, str], data: bool
) -> None:
    db = db_session
    alone = await _writes(db, phase, new, data=data, theirs=None)

    for theirs in ("include", "exclude"):
        assert await _writes(db, phase, new, data=data, theirs=theirs) == alone
