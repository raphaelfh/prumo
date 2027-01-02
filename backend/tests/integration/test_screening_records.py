"""The blind-safe title/abstract records read over HTTP, on real Postgres."""

from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from httpx import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.screening import get_screening_records
from app.main import app
from app.models.article import ArticleFile
from app.models.article_duplicate import ArticleDuplicateCheck
from app.models.screening import FULL_TEXT
from app.services import screening_review_service
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_rules import RULE_VERSION
from app.services.prisma_service import prisma_counts
from app.services.profile_names import profile_names
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.form_answers import propose_in_form
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    queue_order,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import (
    _answer,
    _articles,
    _give_work,
    _ok,
    _restore,
    _undo,
    _wait,
)
from tests.integration.test_project_overview_service import _overview

MANAGER = SEED.primary_profile
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
JAN_2 = datetime(2026, 1, 2, tzinfo=UTC)
_ELIGIBILITY = '{"inclusion": ["Adults"], "exclusion": ["Wrong population", "Not ML"]}'

_WIRE_FIELDS = {
    "article_id",
    "assignment_id",
    "phase",
    "queue_rank",
    "my_place",
    "title",
    "first_author",
    "publication_year",
    "journal_title",
    "pmid",
    "doi",
    "ingestion_source",
    "has_pdf",
    "status",
    "my_decision",
    "my_exclusion_reason",
    "outcome",
    "outcome_exclusion_reason",
    "outcome_kind",
    "ta_outcome",
    "ta_outcome_kind",
    "ta_reviewer_count",
    "held_as_duplicate",
    "selected_elsewhere",
    "my_answered_at",
    "second_look",
    "ai_decision",
    "form_answers",
}


def _path(project_id: UUID, query: str = "?phase=title_abstract") -> str:
    return f"/api/v1/projects/{project_id}/screening/records{query}"


async def _get(db: AsyncSession, user: UUID, path: str) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(path)
    finally:
        app.dependency_overrides.clear()


async def _records(
    db: AsyncSession, user: UUID, project_id: UUID, query: str = "?phase=title_abstract"
) -> dict[str, Any]:
    response = await _get(db, user, _path(project_id, query))
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _by_article(data: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {row["article_id"]: row for row in data["rows"]}


async def _set_eligibility(db: AsyncSession, project_id: UUID, eligibility: str) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": eligibility, "p": str(project_id)},
    )


@pytest.mark.parametrize("query", ["?phase=title_abstract", ""], ids=["ta", "no_phase"])
async def test_records_role_matrix(db_session: AsyncSession, query: str) -> None:
    db = db_session
    project_id = await make_project(db)
    await _set_eligibility(db, project_id, _ELIGIBILITY)
    a, b, c = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    k, k2 = [await add_member(db, project_id, "consensus") for _ in range(2)]
    v = await add_member(db, project_id, "viewer")
    await set_policy(db, project_id, title_abstract="two_people")
    x, x2, y, w, z = [await make_screening_article(db, project_id) for _ in range(5)]
    ax, ax2, ay, aw = await enroll_articles(db, project_id, [x, x2, y, w], by=MANAGER)
    await add_decision(db, ax, a, "include")
    await add_decision(db, ax, b, "exclude", reason="Not ML")
    await add_decision(db, ax2, k2, "include")
    await add_decision(db, ax2, a, "exclude", reason="Not ML")
    await add_decision(db, ay, a, "include")
    await add_decision(db, aw, a, "include")
    await add_decision(db, aw, b, "include")

    expected = {
        a: ("conflict", "conflict", "waiting"),
        c: ("in_review", "in_review", "to_screen"),
        k: ("conflict", "conflict", "to_screen"),
        k2: ("conflict", "conflict", "to_screen"),
        MANAGER: ("conflict", "conflict", "to_screen"),
        v: ("in_review", "in_review", "in_review"),
    }
    member_ids = {str(m) for m in (a, b, c, k, k2, v)}
    for caller, (sx, sx2, sy) in expected.items():
        response = await _get(db, caller, _path(project_id, query))
        assert response.status_code == 200, response.text
        assert not any(m in response.text for m in member_ids - {str(caller)})
        data = response.json()["data"]
        assert all(
            (row["second_look"] is not None) == (row["status"] == "conflict")
            for row in data["rows"]
        ), caller
        assert ("Screening Test User" in response.text) == ("conflict" in (sx, sx2)), caller
        assert data["removed_duplicate_ids"] == []
        assert all(row["phase"] == "title_abstract" for row in data["rows"])
        rows = _by_article(data)
        assert [rows[str(i)]["status"] for i in (x, x2, y, w, z)] == [
            sx,
            sx2,
            sy,
            "included",
            "in_review" if caller == v else "to_screen",
        ], caller
        assert all(set(row) == _WIRE_FIELDS for row in rows.values())
        assert (rows[str(w)]["outcome"], rows[str(w)]["outcome_kind"]) == ("include", "consensus")
        assert rows[str(x)]["outcome"] is None
        assert rows[str(x)]["outcome_kind"] is None

    mine = _by_article(await _records(db, a, project_id, query))[str(x)]
    assert mine["my_decision"] == "include"
    assert mine["my_exclusion_reason"] is None
    assert _by_article(await _records(db, c, project_id, query))[str(x)]["my_decision"] is None


async def test_records_counts(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    enrolled = [await make_screening_article(db, project_id) for _ in range(7)]
    r1, r2, r3, r4, r5, r6, r7 = await enroll_articles(db, project_id, enrolled, by=MANAGER)
    for _ in range(2):  # nobody was asked to add these: the database did
        await make_screening_article(db, project_id)
    await add_decision(db, r3, a, "include")
    await add_decision(db, r4, b, "include")
    await add_decision(db, r4, c, "exclude", reason="Not ML")
    await add_decision(db, r5, b, "include")
    await add_decision(db, r5, c, "include")
    await add_decision(db, r6, b, "exclude", reason="Not ML")
    await add_decision(db, r6, c, "exclude", reason="Not ML")
    await add_decision(db, r7, b, "maybe")
    await add_decision(db, r7, c, "maybe")

    rows = (await _records(db, a, project_id))["rows"]

    assert Counter(row["status"] for row in rows) == {
        "to_screen": 4,
        "waiting": 1,
        "in_review": 1,
        "included": 1,
        "excluded": 1,
        "maybe": 1,
    }
    assert all(row["assignment_id"] is not None for row in rows)
    assert [row["queue_rank"] for row in rows] == list(range(9))
    excluded = next(row for row in rows if row["status"] == "excluded")
    assert (excluded["outcome"], excluded["outcome_exclusion_reason"]) == ("exclude", "Not ML")


async def test_records_follow_queue_order(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    articles = [await make_screening_article(db, project_id) for _ in range(5)]
    ids = await enroll_articles(db, project_id, articles, by=MANAGER)

    rows = (await _records(db, MANAGER, project_id))["rows"]

    assert [row["assignment_id"] for row in rows] == [str(i) for i in queue_order(ids)]


async def test_records_carry_the_bibliographic_fields(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    article = await make_screening_article(
        db,
        project_id,
        title="Deep learning for sepsis",
        authors=["Ada Lovelace", "Alan Turing"],
        publication_year=2024,
        journal_title="Lancet",
        pmid="123",
        doi="10.1/x",
        ingestion_source="RIS",
    )

    (row,) = (await _records(db, MANAGER, project_id))["rows"]

    assert row["article_id"] == str(article)
    assert (row["title"], row["first_author"], row["publication_year"]) == (
        "Deep learning for sepsis",
        "Ada Lovelace",
        2024,
    )
    assert (row["journal_title"], row["pmid"], row["doi"], row["ingestion_source"]) == (
        "Lancet",
        "123",
        "10.1/x",
        "RIS",
    )


async def _decide(db: AsyncSession, user: UUID, assignment_id: UUID | str, decision: str) -> str:
    """The id of the answer ``user`` gives through the API."""
    path = f"/api/v1/screening/assignments/{assignment_id}/decisions"
    return _ok(await request(db, user, "POST", path, {"decision": decision}))["my_decision"]["id"]


async def test_records_open_before_anybody_chose(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    viewer = await add_member(db, project_id, "viewer")
    articles = [await make_screening_article(db, project_id) for _ in range(3)]
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)

    for query in ("?phase=title_abstract", ""):
        for user, status in ((reviewer, "to_screen"), (viewer, "in_review")):
            data = await _records(db, user, project_id, query)
            assert [row["status"] for row in data["rows"]] == [status] * 3, (query, status)
            assert (data["reviewer_count"], data["undoable"]) == (None, None)
    full_text = await _records(db, reviewer, project_id, "?phase=full_text")
    assert (full_text["rows"], full_text["reviewer_count"]) == ([], None)
    assert not (await load_policy(db, project_id)).configured  # a read stores nothing

    await _decide(db, reviewer, assignments[0], "include")

    policy = await load_policy(db, project_id)
    assert (policy.title_abstract.current, policy.full_text.current) == ("one_person", "one_person")
    assert (await _records(db, reviewer, project_id))["reviewer_count"] == 1


async def test_my_answered_at_is_only_mine(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project_id, "viewer")
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, assignment, colleague, "include", created_at=JAN_1)

    async def answered_at(user: UUID) -> str | None:
        (row,) = (await _records(db, user, project_id))["rows"]
        return row["my_answered_at"]

    assert [await answered_at(user) for user in (me, colleague, viewer, MANAGER)] == [
        None,
        "2026-01-01T00:00:00Z",
        None,
        None,
    ]
    answer = await _decide(db, me, assignment, "include")
    assert await answered_at(me) is not None
    assert await answered_at(colleague) == "2026-01-01T00:00:00Z"

    undo = {"phase": "title_abstract", "decision_id": answer}
    _ok(await request(db, me, "POST", f"/api/v1/projects/{project_id}/screening/undo", undo))

    assert await answered_at(me) is None


async def _name(db: AsyncSession, user: UUID, name: str) -> None:
    await db.execute(
        text("UPDATE public.profiles SET full_name = :n WHERE id = :id"),
        {"n": name, "id": str(user)},
    )


async def test_second_look_only_on_a_conflict_i_may_see(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    ana, ben, third = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    viewer = await add_member(db, project_id, "viewer")
    await _name(db, ana, "Ana")
    await _name(db, ben, "Ben")
    await set_policy(db, project_id, title_abstract="two_people")
    names = ("differ", "maybe", "held", "waiting", "copy", "kept")
    articles = {name: await make_screening_article(db, project_id) for name in names}
    ids = dict(
        zip(
            names,
            await enroll_articles(db, project_id, list(articles.values()), by=MANAGER),
            strict=True,
        )
    )
    now = datetime.now(UTC)
    for name, user, decision, at in (
        ("differ", ana, "include", JAN_1),
        ("differ", ben, "exclude", JAN_2),
        ("maybe", ana, "maybe", JAN_1),
        ("maybe", ben, "include", JAN_2),
        ("kept", ana, "include", JAN_1),
        ("kept", ben, "include", JAN_2),
        ("copy", third, "exclude", JAN_1),
        ("waiting", ana, "include", JAN_1),
        ("held", ana, "include", now),
        ("held", ben, "exclude", now),
    ):
        await add_decision(db, ids[name], user, decision, created_at=at)
    await remove_duplicate(db, project_id, articles["copy"], articles["kept"])

    async def looks(user: UUID, query: str = "?phase=title_abstract") -> dict[str, Any]:
        rows = _by_article(await _records(db, user, project_id, query))
        return {n: rows[str(articles[n])]["second_look"] for n in names if n != "copy"}

    def look(why: str, viewer_id: UUID, ana_said: str, ben_said: str) -> dict[str, Any]:
        return {
            "why": why,
            "answers": [
                {
                    "reviewer_name": "Ana",
                    "mine": viewer_id == ana,
                    "decision": ana_said,
                    "exclusion_reason": None,
                },
                {
                    "reviewer_name": "Ben",
                    "mine": viewer_id == ben,
                    "decision": ben_said,
                    "exclusion_reason": None,
                },
            ],
        }

    for user in (ana, ben, MANAGER):
        for query in ("?phase=title_abstract", ""):
            assert await looks(user, query) == {
                "differ": look("people_differ", user, "include", "exclude"),
                "maybe": look("maybe", user, "maybe", "include"),
                # Nothing says what the removed copy's answer was, or whose.
                "kept": look("copies_differ", user, "include", "include"),
                "waiting": None,
                "held": None,
            }
    for user in (third, viewer):
        assert set((await looks(user)).values()) == {None}


async def test_a_maybe_without_a_full_text_step_says_so(db_session: AsyncSession) -> None:
    """My own Maybe, and an agreed Maybe left behind when the full-text step went."""
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    mine, agreed = [await make_screening_article(db, project_id) for _ in range(2)]
    of_mine, of_agreed = await enroll_articles(db, project_id, [mine, agreed], by=MANAGER)
    await add_decision(db, of_mine, MANAGER, "maybe")
    await add_decision(db, of_agreed, MANAGER, "include")
    await add_ruling(db, of_agreed, MANAGER, "maybe")

    rows = _by_article(await _records(db, MANAGER, project_id))

    for article, decision in ((mine, "maybe"), (agreed, "include")):
        look = rows[str(article)]["second_look"]
        assert look["why"] == "maybe"
        assert [(a["mine"], a["decision"]) for a in look["answers"]] == [(True, decision)]


async def test_second_look_at_full_text(db_session: AsyncSession) -> None:
    fx = await _full_text_matrix_fixture(db_session)
    split = str(fx["articles"][0])

    row = _by_article(await _ft_records(db_session, fx["a"], fx["project_id"]))[split]

    assert row["second_look"]["why"] == "people_differ"  # both exclude, for different reasons
    assert Counter((a["mine"], a["decision"]) for a in row["second_look"]["answers"]) == {
        (True, "exclude"): 1,
        (False, "exclude"): 1,
    }


async def test_records_phase_is_optional_and_closed(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")

    no_phase = await _get(db_session, MANAGER, _path(project_id, ""))
    assert no_phase.status_code == 200, no_phase.text
    assert no_phase.json()["data"]["phase"] is None
    assert no_phase.json()["data"]["reviewer_count"] == 1
    assert (await _get(db_session, MANAGER, _path(project_id, "?phase=other"))).status_code == 422
    off = await _get(db_session, MANAGER, _path(project_id, "?phase=full_text"))
    assert off.status_code == 409
    assert off.json()["error"]["code"] == "SCREENING_NOT_CONFIGURED"

    await set_policy(db_session, project_id, title_abstract="one_person", full_text="two_people")
    on = await _get(db_session, MANAGER, _path(project_id, "?phase=full_text"))
    assert on.status_code == 200
    assert on.json()["data"]["phase"] == "full_text"
    assert on.json()["data"]["reviewer_count"] == 2


async def test_records_non_member_is_403(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")
    outsider = await add_member(db_session, await make_project(db_session), "reviewer")

    assert (await _get(db_session, outsider, _path(project_id))).status_code == 403


async def test_records_of_a_project_deleted_after_the_gate_are_a_404(
    db_session: AsyncSession,
) -> None:
    with pytest.raises(HTTPException) as caught:
        await get_screening_records.__wrapped__(
            request=SimpleNamespace(state=SimpleNamespace()),
            project_id=uuid4(),
            db=db_session,
            user_sub=MANAGER,
        )
    assert caught.value.status_code == 404


async def test_has_pdf_only_with_a_main_file(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    bare, supplement, main = [await make_screening_article(db, project_id) for _ in range(3)]
    for article_id, role in ((supplement, "SUPPLEMENT"), (main, "MAIN")):
        db.add(
            ArticleFile(
                project_id=project_id,
                article_id=article_id,
                file_type="pdf",
                storage_key=f"{project_id}/{article_id}.pdf",
                file_role=role,
            )
        )
    await db.flush()

    rows = _by_article(await _records(db, MANAGER, project_id))

    assert [rows[str(i)]["has_pdf"] for i in (bare, supplement, main)] == [False, False, True]


async def _form_answers(
    db: AsyncSession, user: UUID, project_id: UUID, query: str = ""
) -> set[UUID]:
    rows = (await _records(db, user, project_id, query))["rows"]
    return {UUID(row["article_id"]) for row in rows if row["form_answers"]}


@pytest.mark.parametrize("full_text", [False, True])
async def test_form_answers_only_on_an_included_article_that_has_them(
    db_session: AsyncSession, full_text: bool
) -> None:
    """Only its author can take the article out, so nobody else learns that a form was begun."""
    db = db_session
    project_id = await make_project(db)
    included, excluded, untouched, proposed, waiting = await _articles(db, project_id, 5)
    await set_policy(
        db, project_id, title_abstract="one_person", full_text="one_person" if full_text else "none"
    )
    for article_id in (included, excluded, waiting):
        await _give_work(db, project_id, article_id, "extraction")
    await propose_in_form(db, project_id, proposed)
    others = [await add_member(db, project_id, r) for r in ("reviewer", "consensus", "viewer")]
    title = {
        UUID(row["article_id"]): UUID(row["assignment_id"])
        for row in (await _records(db, MANAGER, project_id))["rows"]
    }
    for article_id in (included, excluded, untouched, proposed):
        kept = full_text or article_id != excluded
        await add_decision(db, title[article_id], MANAGER, "include" if kept else "exclude")
    if full_text:
        rows = (await _records(db, MANAGER, project_id, "?phase=full_text"))["rows"]
        for row in rows:
            decision = "exclude" if UUID(row["article_id"]) == excluded else "include"
            await add_decision(
                db,
                UUID(row["assignment_id"]),
                MANAGER,
                decision,
                reason="Wrong population" if decision == "exclude" else None,
            )
        # Only the last step gives the included articles.
        assert not await _form_answers(db, MANAGER, project_id, "?phase=title_abstract")

    for query in ("", "?phase=full_text" if full_text else "?phase=title_abstract"):
        assert await _form_answers(db, MANAGER, project_id, query) == {included}
        for user in others:
            assert await _form_answers(db, user, project_id, query) == set()


async def test_form_answers_of_a_settled_article_go_to_whoever_may_settle_it_again(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    settled, agreed = await _articles(db, project_id, 2)
    await set_policy(db, project_id, title_abstract="two_people")
    first, second, outsider = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    settles, viewer = [await add_member(db, project_id, r) for r in ("consensus", "viewer")]
    on_settled, on_agreed = await enroll_articles(db, project_id, [settled, agreed], by=MANAGER)
    for article_id in (settled, agreed):
        await _give_work(db, project_id, article_id, "extraction")
    for assignment, said in ((on_settled, "exclude"), (on_agreed, "include")):
        await add_decision(db, assignment, first, "include")
        await add_decision(db, assignment, second, said)
    await add_ruling(db, on_settled, MANAGER, "include")

    for user in (MANAGER, settles, first, second):
        assert await _form_answers(db, user, project_id) == {settled}
    for user in (outsider, viewer):
        assert await _form_answers(db, user, project_id) == set()


async def test_moved_article_drops_out(db_session: AsyncSession) -> None:
    db = db_session
    old, new = await make_project(db), await make_project(db)
    for project_id in (old, new):
        await set_policy(db, project_id, title_abstract="one_person")
    moved, stays = [await make_screening_article(db, old) for _ in range(2)]
    await enroll_articles(db, old, [moved, stays], by=MANAGER)
    await move_article(db, moved, new)

    old_rows = _by_article(await _records(db, MANAGER, old))
    (new_row,) = (await _records(db, MANAGER, new))["rows"]

    assert set(old_rows) == {str(stays)}
    assert new_row["article_id"] == str(moved)
    assert new_row["status"] == "to_screen"
    assert new_row["assignment_id"] is not None


async def test_records_carry_the_protocol_criteria(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _set_eligibility(db_session, project_id, _ELIGIBILITY)
    await set_policy(db_session, project_id, title_abstract="two_people")

    data = await _records(db_session, MANAGER, project_id)

    assert data["inclusion_criteria"] == ["Adults"]
    assert data["exclusion_reasons"] == ["Wrong population", "Not ML"]
    assert data["reviewer_count"] == 2
    assert data["phase"] == "title_abstract"
    assert data["rows"] == []


_FT = "?phase=full_text"


async def _ft_records(db: AsyncSession, user: UUID, project_id: UUID) -> dict[str, Any]:
    response = await _get(db, user, _path(project_id, _FT))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _ft_project(db: AsyncSession, *, ta: int = 2, ft: int = 2) -> UUID:
    project_id = await make_project(db)
    await _set_eligibility(db, project_id, _ELIGIBILITY)
    await set_policy(
        db,
        project_id,
        title_abstract={1: "one_person", 2: "two_people"}[ta],
        full_text={1: "one_person", 2: "two_people"}[ft],
    )
    return project_id


async def _ft_enroll(db: AsyncSession, project_id: UUID, articles: list[UUID]) -> list[UUID]:
    """Full-text assignments in input order (explicit, distinct enrolment times).

    A record nobody answered or ruled on is ruled include, so it is kept.
    """
    policy = await load_policy(db, project_id)
    states = await assignment_states(
        db, project_id=project_id, phase="title_abstract", policy=policy
    )
    for record in states.values():
        if record.article_id in articles and not (record.decisions or record.ruling):
            await add_ruling(db, record.assignment_id, MANAGER, "include")
    return [
        (
            await enroll_articles(
                db,
                project_id,
                [article],
                by=MANAGER,
                phase=FULL_TEXT,
                enrolled_at=datetime(2026, 1, 1 + n, tzinfo=UTC),
            )
        )[0]
        for n, article in enumerate(articles)
    ]


_FT_MATRIX = {
    "a": ["conflict", "waiting", "not_retrieved", "to_screen"],
    "c": ["in_review", "to_screen", "not_retrieved", "to_screen"],
    "k": ["conflict", "to_screen", "not_retrieved", "to_screen"],
    "manager": ["conflict", "to_screen", "not_retrieved", "to_screen"],
    "v": ["in_review", "in_review", "not_retrieved", "in_review"],
}


async def _full_text_matrix_fixture(db: AsyncSession) -> dict[str, Any]:
    """S3's full-text role matrix: members a/b/c/k/v, four FT-only articles, five decisions."""
    project_id = await _ft_project(db)
    a, b, c = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    k = await add_member(db, project_id, "consensus")
    v = await add_member(db, project_id, "viewer")
    articles = [await make_screening_article(db, project_id) for _ in range(4)]
    f1, f2, f3, _ = await _ft_enroll(db, project_id, articles)
    await add_decision(db, f1, a, "exclude", reason="Wrong population")
    await add_decision(db, f1, b, "exclude", reason="Wrong outcome")
    await add_decision(db, f2, a, "include")
    await add_decision(db, f3, a, "not_retrieved")
    await add_decision(db, f3, b, "not_retrieved")
    members = {"a": a, "b": b, "c": c, "k": k, "v": v, "manager": MANAGER}
    return {"project_id": project_id, "articles": articles, **members}


async def test_full_text_records_role_matrix(db_session: AsyncSession) -> None:
    db = db_session
    fx = await _full_text_matrix_fixture(db)
    project_id, articles, a, c = fx["project_id"], fx["articles"], fx["a"], fx["c"]

    expected = {fx[role]: statuses for role, statuses in _FT_MATRIX.items()}
    for caller, statuses in expected.items():
        response = await _get(db, caller, _path(project_id, _FT))
        assert response.status_code == 200, response.text
        if caller == c:  # b's reason reaches only who reads the record as a conflict
            assert "Wrong outcome" not in response.text, caller
        rows = _by_article(response.json()["data"])
        assert [rows[str(i)]["status"] for i in articles] == statuses, caller
        assert all(set(row) == _WIRE_FIELDS for row in rows.values())

    rows_a = _by_article(await _ft_records(db, a, project_id))
    assert rows_a[str(articles[0])]["my_exclusion_reason"] == "Wrong population"
    assert rows_a[str(articles[0])]["outcome_exclusion_reason"] is None
    assert rows_a[str(articles[2])]["outcome"] == "not_retrieved"


async def test_full_text_rows_are_full_text_assignments_only(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    sent, ta_only, bare = [await make_screening_article(db, project_id) for _ in range(3)]
    ta_sent, _ = await enroll_articles(db, project_id, [sent, ta_only], by=MANAGER)
    await add_ruling(db, ta_sent, MANAGER, "include")
    later, earlier = [await make_screening_article(db, project_id) for _ in range(2)]
    reports = [later, earlier, sent]
    enrolled = await _ft_enroll(db, project_id, reports)
    of = dict(zip(enrolled, reports, strict=True))

    rows = (await _ft_records(db, MANAGER, project_id))["rows"]

    assert [r["article_id"] for r in rows] == [str(of[i]) for i in queue_order(enrolled)]
    assert [r["queue_rank"] for r in rows] == [0, 1, 2]
    assert {str(ta_only), str(bare)}.isdisjoint(r["article_id"] for r in rows)


async def test_full_text_rows_carry_the_title_abstract_outcome(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    a, b = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    k = await add_member(db, project_id, "consensus")
    agreed, split, pending = [await make_screening_article(db, project_id) for _ in range(3)]
    ta_agreed, ta_split, ta_pending = await enroll_articles(
        db, project_id, [agreed, split, pending], by=MANAGER
    )
    await add_decision(db, ta_agreed, a, "include")
    await add_decision(db, ta_agreed, b, "include")
    await add_decision(db, ta_split, a, "include")
    await add_decision(db, ta_split, b, "exclude", reason="Not ML")
    await add_ruling(db, ta_split, k, "maybe")
    await add_decision(db, ta_pending, a, "include")
    await _ft_enroll(db, project_id, [agreed, split, pending])

    rows = _by_article(await _ft_records(db, MANAGER, project_id))

    assert [
        (r["ta_outcome"], r["ta_outcome_kind"], r["ta_reviewer_count"])
        for r in (rows[str(i)] for i in (agreed, split))
    ] == [("include", "consensus", 2), ("maybe", "arbitrated", 2)]
    assert str(pending) not in rows  # in full text already, but not kept yet


async def test_title_abstract_rows_have_no_ta_fields(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    a = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id)
    (ta,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, ta, a, "include")

    (row,) = (await _records(db, MANAGER, project_id))["rows"]

    assert (row["ta_outcome"], row["ta_outcome_kind"], row["ta_reviewer_count"]) == (
        None,
        None,
        None,
    )


async def test_full_text_has_pdf(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    bare, main = [await make_screening_article(db, project_id) for _ in range(2)]
    db.add(
        ArticleFile(
            project_id=project_id,
            article_id=main,
            file_type="pdf",
            storage_key=f"{project_id}/{main}.pdf",
            file_role="MAIN",
        )
    )
    await db.flush()
    await _ft_enroll(db, project_id, [bare, main])

    rows = _by_article(await _ft_records(db, MANAGER, project_id))

    assert [rows[str(i)]["has_pdf"] for i in (bare, main)] == [False, True]


async def test_no_phase_role_matrix_full_text(db_session: AsyncSession) -> None:
    db = db_session
    fx = await _full_text_matrix_fixture(db)
    project_id, articles, a, c = fx["project_id"], fx["articles"], fx["a"], fx["c"]
    t, n = [await make_screening_article(db, project_id) for _ in range(2)]
    (at,) = await enroll_articles(db, project_id, [t], by=MANAGER)
    await add_decision(db, at, a, "include")
    ta_status = {
        "a": "waiting",
        "c": "to_screen",
        "k": "to_screen",
        "manager": "to_screen",
        "v": "in_review",
    }
    member_ids = {str(fx[role]) for role in ("a", "b", "c", "k", "v")}

    for role, statuses in _FT_MATRIX.items():
        caller = fx[role]
        response = await _get(db, caller, _path(project_id, ""))
        assert response.status_code == 200, response.text
        assert not any(m in response.text for m in member_ids - {str(caller)}), role
        assert ("Screening Test User" in response.text) == ("conflict" in statuses), role
        if caller == c:
            assert "Wrong outcome" not in response.text, role
        data_rows = response.json()["data"]["rows"]
        assert len(data_rows) == len({r["article_id"] for r in data_rows})
        rows = _by_article(response.json()["data"])
        assert [rows[str(i)]["phase"] for i in articles] == ["full_text"] * 4, role
        assert [rows[str(i)]["status"] for i in articles] == statuses, role
        assert (rows[str(t)]["phase"], rows[str(t)]["status"]) == (
            "title_abstract",
            ta_status[role],
        ), role
        assert (rows[str(n)]["phase"], rows[str(n)]["status"]) == (
            "title_abstract",
            "in_review" if role == "v" else "to_screen",
        ), role
        assert all(set(row) == _WIRE_FIELDS for row in rows.values())


async def test_no_phase_rows_use_each_phase_snapshot(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    a, b = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    x = await make_screening_article(db, project_id)
    (ta_x,) = await enroll_articles(db, project_id, [x], by=MANAGER)
    await add_decision(db, ta_x, a, "include")
    await add_decision(db, ta_x, b, "include")
    await _ft_enroll(db, project_id, [x])

    row = _by_article(await _records(db, a, project_id, ""))[str(x)]

    assert (row["phase"], row["status"], row["my_decision"], row["ta_outcome"]) == (
        "full_text",
        "to_screen",
        None,
        "include",
    )


async def test_no_phase_lists_removed_duplicates(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db)
    a = await add_member(db, project_id, "reviewer")
    v = await add_member(db, project_id, "viewer")
    enrolled = [await make_screening_article(db, project_id) for _ in range(3)]
    await enroll_articles(db, project_id, enrolled, by=MANAGER)
    kept, dup, ft_only = [await make_screening_article(db, project_id) for _ in range(3)]
    await remove_duplicate(db, project_id, dup, kept)
    await _ft_enroll(db, project_id, [ft_only])
    other = await _ft_project(db)
    other_kept, other_dup = [await make_screening_article(db, other) for _ in range(2)]
    await remove_duplicate(db, other, other_dup, other_kept)

    for caller in (a, v):
        data = await _records(db, caller, project_id, "")
        assert data["removed_duplicate_ids"] == [str(dup)]
        assert str(other_dup) not in data["removed_duplicate_ids"]
        assert str(dup) not in {r["article_id"] for r in data["rows"]}
        assert [r["queue_rank"] for r in data["rows"]] == list(range(len(data["rows"])))
        assert _by_article(data)[str(ft_only)]["phase"] == "full_text"
    assert (await _records(db, a, project_id))["removed_duplicate_ids"] == []


async def test_no_phase_full_text_off_has_no_full_text_rows(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    ta, ft = [await make_screening_article(db, project_id) for _ in range(2)]
    await enroll_articles(db, project_id, [ta], by=MANAGER)
    await _ft_enroll(db, project_id, [ft])

    response = await _get(db, MANAGER, _path(project_id, ""))

    assert response.status_code == 200, response.text
    rows = response.json()["data"]["rows"]
    assert {r["article_id"] for r in rows} == {str(ta), str(ft)}
    assert all(r["phase"] == "title_abstract" for r in rows)


# --- a possible duplicate waits outside the queue ---------------------------------


async def _copies(db: AsyncSession, count: int, choice: str = "two_people") -> list[UUID]:
    """The project, then ``count`` enrolled records; the one made first is kept."""
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract=choice)
    articles = await _articles(db, project_id, count)
    await enroll_articles(db, project_id, articles, by=MANAGER)
    return [project_id, *articles]


async def _held(db: AsyncSession, user: UUID, project_id: UUID, query: str = "") -> set[UUID]:
    rows = (await _records(db, user, project_id, query))["rows"]
    held = [row for row in rows if row["held_as_duplicate"]]
    assert all(row["status"] == "to_screen" for row in held)
    return {UUID(row["article_id"]) for row in held}


async def test_a_copy_that_matches_the_kept_record_is_held(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, direct, through, removed, moved, alone = await _copies(db, 6)
    viewer = await add_member(db, project_id, "viewer")
    await remove_duplicate(db, project_id, removed, kept)
    await _wait(db, project_id, (direct, kept), (through, direct), (moved, removed))

    assert await _held(db, MANAGER, project_id) == {direct}
    assert await _held(db, MANAGER, project_id, "?phase=title_abstract") == {direct}
    # Nobody asks a viewer to screen it.
    assert await _held(db, viewer, project_id) == set()
    rows = _by_article(await _records(db, MANAGER, project_id))
    assert {UUID(a) for a in rows} == {kept, direct, through, moved, alone}


@pytest.mark.parametrize("status", ["done", "running"])
async def test_nothing_is_held_on_pairs_stored_moved(db_session: AsyncSession, status: str) -> None:
    """Version 1 stored a pair already moved: the copy may share nothing with the kept record."""
    db = db_session
    project_id, kept, copy = await _copies(db, 2)
    await _wait(db, project_id, (copy, kept))
    now = datetime.now(UTC)
    check = ArticleDuplicateCheck(
        project_id=project_id, status=status, requested_at=now, started_at=now, rule_version=1
    )
    db.add(check)
    await db.flush()

    assert await _held(db, MANAGER, project_id) == set()

    check.rule_version = RULE_VERSION
    await db.flush()
    assert await _held(db, MANAGER, project_id) == {copy}


@pytest.mark.parametrize("version", [2, RULE_VERSION + 1], ids=["older", "newer"])
@pytest.mark.parametrize("status", ["done", "pending", "running", "failed"])
async def test_a_check_of_other_rules_that_stored_original_records_still_holds(
    db_session: AsyncSession, status: str, version: int
) -> None:
    """Else a deploy that raises the version, or a worker on newer rules than this process, puts
    every waiting copy back in the queues."""
    db = db_session
    assert RULE_VERSION > 2
    project_id, kept, copy = await _copies(db, 2)
    await _wait(db, project_id, (copy, kept))
    now = datetime.now(UTC)
    db.add(
        ArticleDuplicateCheck(
            project_id=project_id,
            status=status,
            requested_at=now,
            started_at=now,
            rule_version=version,
        )
    )
    await db.flush()

    assert await _held(db, MANAGER, project_id) == {copy}
    # It still reads as made by other rules.
    assert (await DuplicateCheckService(db).read(project_id)).outdated is True


async def test_a_full_text_report_is_held_too(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await _ft_project(db, ta=1, ft=1)
    kept, copy = await _articles(db, project_id, 2)
    await _ft_enroll(db, project_id, [kept, copy])
    await _wait(db, project_id, (copy, kept))

    assert await _held(db, MANAGER, project_id, "?phase=full_text") == {copy}


async def test_a_full_text_copy_is_asked_while_the_kept_record_is_not_in_full_text(
    db_session: AsyncSession,
) -> None:
    """Excluded at title/abstract, with a full-text assignment left behind.

    Else nobody would be asked about either record.
    """
    db = db_session
    project_id = await _ft_project(db, ta=1, ft=1)
    kept, copy = await _articles(db, project_id, 2)
    (ta,) = await enroll_articles(db, project_id, [kept], by=MANAGER)
    await add_ruling(db, ta, MANAGER, "exclude", reason="Not ML")
    await enroll_articles(db, project_id, [kept], by=MANAGER, phase=FULL_TEXT)
    await _ft_enroll(db, project_id, [copy])
    await _wait(db, project_id, (copy, kept))

    for query in ("", "?phase=full_text"):
        assert await _held(db, MANAGER, project_id, query) == set()
    card = (await _overview(db, MANAGER, project_id)).full_text.progress
    assert card is not None and card.personal is not None
    assert card.personal.to_screen == 1


async def test_a_held_copy_can_be_answered_and_is_then_not_held(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, copy = await _copies(db, 2)
    a, b = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await _wait(db, project_id, (copy, kept))
    held = _by_article(await _records(db, a, project_id))[str(copy)]

    _ok(
        await request(
            db,
            a,
            "POST",
            f"/api/v1/screening/assignments/{held['assignment_id']}/decisions",
            {"decision": "include"},
        )
    )

    row = _by_article(await _records(db, a, project_id))[str(copy)]
    assert (row["status"], row["held_as_duplicate"]) == ("waiting", False)
    assert await _held(db, b, project_id) == {copy}


@pytest.mark.parametrize("same", [True, False], ids=["same", "different"])
async def test_settling_ends_the_hold_and_undo_brings_it_back(
    db_session: AsyncSession, same: bool
) -> None:
    db = db_session
    project_id, kept, copy = await _copies(db, 2)
    await _wait(db, project_id, (copy, kept))

    settled = await _answer(db, project_id, **{"same" if same else "different": [copy]})

    assert await _held(db, MANAGER, project_id) == set()
    rows = _by_article(await _records(db, MANAGER, project_id))
    assert (str(copy) in rows) is not same
    _ok(await _undo(db, project_id, settled["verdict_ids"]))
    assert await _held(db, MANAGER, project_id) == {copy}


async def test_a_restored_record_is_not_held(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, copy = await _copies(db, 2)
    await _wait(db, project_id, (copy, kept))
    await _answer(db, project_id, same=[copy])

    restored = await _restore(db, project_id, copy)

    assert await _held(db, MANAGER, project_id) == set()
    assert str(copy) in _by_article(await _records(db, MANAGER, project_id))
    _ok(await _undo(db, project_id, [restored]))
    assert str(copy) not in _by_article(await _records(db, MANAGER, project_id))


async def test_a_colleagues_answer_does_not_show_in_what_is_held(
    db_session: AsyncSession,
) -> None:
    """With an answer the Duplicates screen keeps the other record; the queue must not tell."""
    db = db_session
    project_id, kept, copy = await _copies(db, 2)
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await _wait(db, project_id, (copy, kept))
    rows = _by_article(await _records(db, me, project_id))
    ids = {article: UUID(rows[str(article)]["assignment_id"]) for article in (kept, copy)}

    async def seen() -> tuple[Any, ...]:
        reads = [await _records(db, me, project_id, q) for q in ("", "?phase=title_abstract")]
        return *reads, await _overview(db, me, project_id)

    unanswered = await seen()
    assert await _held(db, me, project_id) == {copy}
    assert unanswered[-1].screening.title_abstract.personal.to_screen == 1
    for answered in ([kept], [copy], [kept, copy]):
        for decision, reason in (("include", None), ("maybe", None), ("exclude", "Not ML")):
            async with db.begin_nested() as answers:
                for article in answered:
                    await add_decision(db, ids[article], colleague, decision, reason=reason)
                assert await seen() == unanswered, (answered, decision)
                await answers.rollback()


async def test_a_stored_usual_reason_stays_after_the_protocol_gains_its_own(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    article = await make_screening_article(db_session, project_id)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text="one_person")
    [title_abstract] = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await add_decision(db_session, title_abstract, reviewer, "include")
    [full_text] = await enroll_articles(
        db_session, project_id, [article], by=MANAGER, phase=FULL_TEXT
    )
    answered = await request(
        db_session,
        reviewer,
        "POST",
        f"/api/v1/screening/assignments/{full_text}/decisions",
        {"decision": "exclude", "exclusion_reason": "Wrong comparator"},
    )
    assert answered.status_code == 200, answered.text

    await _set_eligibility(db_session, project_id, _ELIGIBILITY)

    data = await _records(db_session, reviewer, project_id, _FT)
    assert data["exclusion_reasons"] == ["Not met: Adults", "Wrong population", "Not ML", "Other"]
    assert [r["my_exclusion_reason"] for r in data["rows"]] == ["Wrong comparator"]
    counts = await prisma_counts(db_session, project_id)
    assert [r.model_dump() for r in counts.reports_excluded_by_reason or []] == [
        {"reason": "Wrong comparator", "count": 1}
    ]


async def test_names_are_read_only_for_who_sees_the_conflict(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One more query would tell the others, by its time, that two colleagues differ."""
    db = db_session
    project_id = await make_project(db)
    ana, ben, third = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    viewer = await add_member(db, project_id, "viewer")
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, assignment, ana, "include")
    await add_decision(db, assignment, ben, "exclude")
    asked: list[set[UUID]] = []

    async def names(db: AsyncSession, ids: set[UUID]) -> dict[UUID, str | None]:
        asked.append(ids)
        return await profile_names(db, ids)

    monkeypatch.setattr(screening_review_service, "profile_names", names)

    for user, expected in ((third, []), (viewer, []), (ana, [{ana, ben}]), (MANAGER, [{ana, ben}])):
        asked.clear()
        await _records(db, user, project_id)
        assert asked == expected


async def test_a_colleagues_held_answer_changes_nothing_i_read(db_session: AsyncSession) -> None:
    """The whole answer of the records read, of the record and of my answer sent again."""
    db = db_session
    project_id = await make_project(db)
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project_id, "viewer")
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    record = f"/api/v1/screening/assignments/{assignment}"

    async def seen() -> list[Any]:
        again = await request(db, me, "POST", f"{record}/decisions", {"decision": "include"})
        other = await request(db, me, "POST", f"{record}/decisions", {"decision": "maybe"})
        return [
            _ok(again),
            (other.status_code, other.json()["error"]["code"], other.json()["error"]["message"]),
            *[
                (await _get(db, user, path)).json()["data"]
                for user in (me, viewer)
                for path in (_path(project_id), _path(project_id, ""), record)
            ],
        ]

    await _decide(db, me, assignment, "include")
    before = await seen()
    await _decide(db, colleague, assignment, "exclude")

    assert await seen() == before


async def test_without_a_choice_nothing_reads_as_undoable(db_session: AsyncSession) -> None:
    """``undo`` refuses while nobody has chosen, so the read offers none."""
    db = db_session
    project_id = await make_project(db)
    me = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    answer = await add_decision(db, assignment, me, "include")

    undo = {"phase": "title_abstract", "decision_id": str(answer)}
    refused = await request(db, me, "POST", f"/api/v1/projects/{project_id}/screening/undo", undo)
    assert refused.status_code == 409, refused.text
    assert (await _records(db, me, project_id))["undoable"] is None


async def test_second_look_gives_the_reasons_only_on_a_conflict_i_may_see(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    ana, ben, third = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    viewer = await add_member(db, project_id, "viewer")
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    names = ("differ", "held", "waiting")
    articles = [await make_screening_article(db, project_id) for _ in names]
    for kept in await enroll_articles(db, project_id, articles, by=MANAGER):
        await add_ruling(db, kept, MANAGER, "include", created_at=JAN_1)
    full_text = await enroll_articles(db, project_id, articles, by=MANAGER, phase=FULL_TEXT)
    ids = dict(zip(names, full_text, strict=True))
    now = datetime.now(UTC)
    for name, user, reason, at in (
        ("differ", ana, "Wrong outcome", JAN_1),
        ("differ", ben, "Wrong comparator", JAN_2),
        ("waiting", ana, "Wrong outcome", JAN_1),
        ("held", ana, "Wrong outcome", now),
        ("held", ben, "Wrong comparator", now),
    ):
        await add_decision(db, ids[name], user, "exclude", reason=reason, created_at=at)

    async def reasons(user: UUID) -> dict[str, Any]:
        rows = _by_article(await _ft_records(db, user, project_id))
        looks = {n: rows[str(a)]["second_look"] for n, a in zip(names, articles, strict=True)}
        return {
            n: look and [a["exclusion_reason"] for a in look["answers"]]
            for n, look in looks.items()
        }

    for user in (ana, ben, MANAGER):
        assert await reasons(user) == {
            "differ": ["Wrong outcome", "Wrong comparator"],
            "held": None,
            "waiting": None,
        }
    for user in (third, viewer):
        assert set((await reasons(user)).values()) == {None}
