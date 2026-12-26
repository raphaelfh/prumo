"""The decision and ruling routes: the suggestion id is a staleness check, the flag is derived
by the server from the visibility predicate, and a hidden or failed suggestion never changes
the stored payload."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningArbitration, ScreeningDecision
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
STALE = "SCREENING_AI_SUGGESTION_STALE"


async def _setup(
    db: AsyncSession, *, reviewers: int = 1, outcome: str = "ok", visible: bool = False
) -> tuple[UUID, UUID, list[UUID], UUID]:
    project_id = await make_project(db)
    people = [await add_member(db, project_id, "reviewer") for _ in range(max(reviewers, 1))]
    article = await make_screening_article(db, project_id, title="T", abstract="A")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await set_policy(db, project_id, title_abstract={1: "one_person", 2: "two_people"}[reviewers])
    run_id = await make_run(db, project_id, MANAGER, [assignment])
    suggestion = await add_suggestion(db, run_id, assignment, outcome=outcome)
    await db.commit()
    if visible:
        await _flip(db, project_id)
    return project_id, assignment, people, suggestion


async def _flip(db: AsyncSession, project_id: UUID) -> None:
    flip = await request(
        db,
        MANAGER,
        "PUT",
        f"/api/v1/projects/{project_id}/screening/ai-visibility",
        {"ai_visible": True},
    )
    assert flip.status_code == 200, flip.text


def _path(assignment: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment}/decisions"


async def _decide(db: AsyncSession, user: UUID, assignment: UUID, **body: object):
    return await request(db, user, "POST", _path(assignment), {"decision": "include", **body})


async def _stored(db: AsyncSession, assignment: UUID) -> list[ScreeningDecision]:
    stmt = select(ScreeningDecision).where(ScreeningDecision.assignment_id == assignment)
    return list((await db.execute(stmt.order_by(ScreeningDecision.created_at))).scalars())


def _flags(rows: list[ScreeningDecision]) -> list[tuple[UUID | None, bool]]:
    return [(r.ai_suggestion_id, r.ai_visible_at_decision) for r in rows]


async def test_a_hidden_suggestion_never_changes_the_decision(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), _s = await _setup(db_session)  # ai_visible off
    assert (await _decide(db_session, reviewer, assignment)).status_code == 200
    assert _flags(await _stored(db_session, assignment)) == [(None, False)]


async def test_an_id_while_ai_visible_is_off_is_refused(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session)
    response = await _decide(db_session, reviewer, assignment, ai_suggestion_id=str(suggestion))
    assert response.status_code == 409
    assert response.json()["error"]["code"] == STALE
    assert await _stored(db_session, assignment) == []


async def test_the_visible_suggestion_is_recorded_with_the_flag(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session, visible=True)
    response = await _decide(
        db_session, reviewer, assignment, decision="exclude", ai_suggestion_id=str(suggestion)
    )
    assert response.status_code == 200, response.text
    assert _flags(await _stored(db_session, assignment)) == [(suggestion, True)]


async def test_an_omitted_id_while_visible_is_still_recorded_as_visible(
    db_session: AsyncSession,
) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session, visible=True)
    assert (await _decide(db_session, reviewer, assignment)).status_code == 200
    assert _flags(await _stored(db_session, assignment)) == [(suggestion, True)]


async def test_a_stale_or_foreign_id_is_refused(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), _s = await _setup(db_session, visible=True)
    response = await _decide(db_session, reviewer, assignment, ai_suggestion_id=str(uuid4()))
    assert response.status_code == 409 and response.json()["error"]["code"] == STALE


async def test_a_failed_suggestion_never_changes_a_decision(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), failed = await _setup(db_session, outcome="failed", visible=True)
    refused = await _decide(db_session, reviewer, assignment, ai_suggestion_id=str(failed))
    assert refused.status_code == 409
    assert (await _decide(db_session, reviewer, assignment)).status_code == 200
    assert _flags(await _stored(db_session, assignment)) == [(None, False)]


async def test_a_seated_manager_decision_on_an_undecided_record_is_recorded_hidden(
    db_session: AsyncSession,
) -> None:
    _p, assignment, _people, suggestion = await _setup(db_session, visible=True)
    refused = await _decide(db_session, MANAGER, assignment, ai_suggestion_id=str(suggestion))
    assert refused.status_code == 409  # not shown to them, so not a valid id
    assert (await _decide(db_session, MANAGER, assignment)).status_code == 200
    mine = [r for r in await _stored(db_session, assignment) if r.reviewer_id == MANAGER]
    assert _flags(mine) == [(None, False)]


async def test_a_solo_re_decision_after_seeing_the_suggestion_is_recorded_visible(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, (reviewer,), suggestion = await _setup(db_session)
    assert (await _decide(db_session, reviewer, assignment)).status_code == 200  # hidden
    await _flip(db_session, project_id)
    again = await _decide(db_session, reviewer, assignment, decision="exclude")
    assert again.status_code == 200, again.text
    assert _flags(await _stored(db_session, assignment)) == [(None, False), (suggestion, True)]


async def test_a_full_text_decision_with_an_id_is_refused(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    article = await make_screening_article(db_session, scope.project_id, title="FT", abstract="A")
    (kept,) = await enroll_articles(db_session, scope.project_id, [article], by=MANAGER)
    await add_ruling(db_session, kept, MANAGER, "include")
    (full_text,) = await enroll_articles(
        db_session, scope.project_id, [article], by=MANAGER, phase="full_text"
    )
    title_abstract = next(iter(scope.ta_assignments.values()))
    run_id = await make_run(db_session, scope.project_id, MANAGER, [title_abstract])
    suggestion = await add_suggestion(db_session, run_id, title_abstract)
    await db_session.commit()
    await _flip(db_session, scope.project_id)
    fresh = await add_member(db_session, scope.project_id, "reviewer")
    await db_session.commit()
    response = await _decide(db_session, fresh, full_text, ai_suggestion_id=str(suggestion))
    assert response.status_code == 409 and response.json()["error"]["code"] == STALE


# ---- rulings -------------------------------------------------------------------------------


async def _conflict(
    db: AsyncSession, *, visible: bool
) -> tuple[UUID, UUID, list[UUID], UUID, UUID]:
    """rc 2, two disagreeing decisions: (project, assignment, decision ids, suggestion, arbitrator)."""
    project_id, assignment, (a, b), suggestion = await _setup(db, reviewers=2, visible=visible)
    d_a = await add_decision(
        db, assignment, a, "include", created_at=datetime(2026, 1, 1, tzinfo=UTC)
    )
    d_b = await add_decision(
        db, assignment, b, "exclude", created_at=datetime(2026, 1, 2, tzinfo=UTC)
    )
    arbitrator = await add_member(db, project_id, "consensus")
    await db.commit()
    return project_id, assignment, [d_a, d_b], suggestion, arbitrator


async def _rule(
    db: AsyncSession, user: UUID, assignment: UUID, ruled_on: list[UUID], **extra: object
):
    body = {"ruled_on_decision_ids": [str(i) for i in ruled_on], "decision": "include", **extra}
    return await request(
        db, user, "POST", f"/api/v1/screening/assignments/{assignment}/arbitration", body
    )


async def _rulings(db: AsyncSession, assignment: UUID) -> list[ScreeningArbitration]:
    stmt = select(ScreeningArbitration).where(ScreeningArbitration.assignment_id == assignment)
    return list((await db.execute(stmt)).scalars())


async def test_a_ruling_records_the_visible_suggestion_like_a_decision(
    db_session: AsyncSession,
) -> None:
    _p, assignment, ruled_on, suggestion, arbitrator = await _conflict(db_session, visible=True)
    ruled = await _rule(
        db_session, arbitrator, assignment, ruled_on, ai_suggestion_id=str(suggestion)
    )
    assert ruled.status_code == 200, ruled.text
    assert [
        (r.ai_suggestion_id, r.ai_visible_at_decision)
        for r in await _rulings(db_session, assignment)
    ] == [(suggestion, True)]


async def test_a_ruling_while_hidden_stores_no_suggestion(db_session: AsyncSession) -> None:
    _p, assignment, ruled_on, _s, arbitrator = await _conflict(db_session, visible=False)
    assert (await _rule(db_session, arbitrator, assignment, ruled_on)).status_code == 200
    assert [
        (r.ai_suggestion_id, r.ai_visible_at_decision)
        for r in await _rulings(db_session, assignment)
    ] == [(None, False)]


async def test_a_stale_id_on_a_ruling_is_refused(db_session: AsyncSession) -> None:
    _p, assignment, ruled_on, _s, arbitrator = await _conflict(db_session, visible=True)
    refused = await _rule(
        db_session, arbitrator, assignment, ruled_on, ai_suggestion_id=str(uuid4())
    )
    assert refused.status_code == 409 and refused.json()["error"]["code"] == STALE
    assert await _rulings(db_session, assignment) == []


async def test_a_never_seated_manager_ruling_is_stored_hidden_and_sees_no_suggestion(
    db_session: AsyncSession,
) -> None:
    """A manager-arbitrator is blinded by the visibility predicate even with the switch on:
    their ruling stores no suggestion, and a claimed id is refused as stale."""
    project_id, assignment, ruled_on, suggestion, _arb = await _conflict(db_session, visible=True)
    manager = await add_member(db_session, project_id, "manager")
    await db_session.commit()
    refused = await _rule(
        db_session, manager, assignment, ruled_on, ai_suggestion_id=str(suggestion)
    )
    assert refused.status_code == 409 and refused.json()["error"]["code"] == STALE
    ruled = await _rule(db_session, manager, assignment, ruled_on)
    assert ruled.status_code == 200, ruled.text
    assert ruled.json()["data"]["ai_suggestion"] is None
    assert [
        (r.ai_suggestion_id, r.ai_visible_at_decision)
        for r in await _rulings(db_session, assignment)
    ] == [(None, False)]
