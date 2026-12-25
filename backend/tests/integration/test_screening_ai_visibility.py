"""The ``ai_visible`` switch and the ONE visibility predicate (``visible_suggestion``).

Flag off hides the suggestion from everyone, flag on shows the current ``ok`` suggestion to a
reviewer, a seated manager keeps blinding on an undecided record, full text never gets one,
nothing but ``ok`` rows is returned, and the switch is one-way once it was turned on.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.screening_ai import ScreeningAiSuggestionRead
from app.services.screening_ai_service import Caller, visible_suggestion
from app.services.screening_review_service import get_assignment_ref
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
VISIBILITY = "/api/v1/projects/{}/screening/ai-visibility"
STATE = "/api/v1/projects/{}/screening/ai-run"


async def _setup(db: AsyncSession, *, outcome: str = "ok") -> tuple[UUID, UUID, UUID, UUID]:
    """(project_id, assignment_id, reviewer_id, suggestion_id): one enrolled record, one solo reviewer."""
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id, title="T", abstract="A")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await set_policy(db, project_id, title_abstract="one_person")
    run_id = await make_run(db, project_id, MANAGER, [assignment])
    suggestion = await add_suggestion(db, run_id, assignment, outcome=outcome)
    await db.commit()
    return project_id, assignment, reviewer, suggestion


async def _flip(db: AsyncSession, project_id: UUID, on: bool) -> int:
    response = await request(db, MANAGER, "PUT", VISIBILITY.format(project_id), {"ai_visible": on})
    return response.status_code


async def _see(
    db: AsyncSession,
    assignment: UUID,
    user: UUID,
    *,
    manager: bool = False,
    seated: bool = False,
) -> ScreeningAiSuggestionRead | None:
    ref = await get_assignment_ref(db, assignment)
    caller = Caller(user_id=user, is_manager=manager, can_review=True, seated=seated)
    return await visible_suggestion(db, assignment=ref, caller=caller)


async def test_a_suggestion_is_never_visible_while_ai_visible_is_off(
    db_session: AsyncSession,
) -> None:
    _project_id, assignment, reviewer, _ = await _setup(db_session)
    assert await _see(db_session, assignment, reviewer) is None
    assert await _see(db_session, assignment, MANAGER, manager=True, seated=True) is None


async def test_a_reviewer_sees_the_current_ok_suggestion_once_it_is_on(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, reviewer, suggestion = await _setup(db_session)
    assert await _flip(db_session, project_id, True) == 200
    seen = await _see(db_session, assignment, reviewer)
    assert seen is not None and seen.id == suggestion and seen.suggestion == "include"
    assert [(c.n, c.kind, c.text, c.verdict, c.quote_verified) for c in seen.criteria] == [
        (1, "inclusion", "Adults", "met", True),
        (2, "exclusion", "Animal study", "not_met", True),
    ]
    assert (seen.engine.provider, seen.engine.model, seen.prompt_version) == (
        "openai",
        "gpt-4o-mini",
        "v1",
    )
    assert set(seen.model_dump()) == {
        "id",
        "suggestion",
        "confidence",
        "reason",
        "created_at",
        "engine",
        "prompt_version",
        "criteria",
    }


async def test_a_failed_or_no_abstract_row_is_never_returned(db_session: AsyncSession) -> None:
    for outcome in ("failed", "no_abstract"):
        project_id, assignment, reviewer, _ = await _setup(db_session, outcome=outcome)
        await _flip(db_session, project_id, True)
        assert await _see(db_session, assignment, reviewer) is None


async def test_the_latest_ok_row_wins_across_runs(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer, _ = await _setup(db_session)
    second = await make_run(db_session, project_id, MANAGER, [assignment])
    newest = await add_suggestion(
        db_session,
        second,
        assignment,
        suggestion="exclude",
        created_at=datetime.now(UTC) + timedelta(hours=1),
    )
    await db_session.commit()
    await _flip(db_session, project_id, True)
    seen = await _see(db_session, assignment, reviewer)
    assert seen is not None and seen.id == newest and seen.suggestion == "exclude"


async def test_a_manager_who_can_review_is_blinded_until_they_decide(
    db_session: AsyncSession,
) -> None:
    """Spec amendment 5: a seated manager with no decision on this record gets nothing."""
    project_id, assignment, _reviewer, _ = await _setup(db_session)
    await _flip(db_session, project_id, True)
    assert await _see(db_session, assignment, MANAGER, manager=True, seated=False) is None
    assert await _see(db_session, assignment, MANAGER, manager=True, seated=True) is not None


async def test_a_manager_who_cannot_review_has_nothing_to_contaminate(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, _reviewer, _ = await _setup(db_session)
    await _flip(db_session, project_id, True)
    ref = await get_assignment_ref(db_session, assignment)
    caller = Caller(user_id=MANAGER, is_manager=True, can_review=False, seated=False)
    assert await visible_suggestion(db_session, assignment=ref, caller=caller) is not None


async def test_a_full_text_assignment_never_receives_a_suggestion(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    full_text = next(iter(scope.ft_assignments.values()))
    run_ft = await make_run(db_session, scope.project_id, MANAGER, [full_text])
    await add_suggestion(db_session, run_ft, full_text)  # a forged row on a full-text assignment
    await db_session.commit()
    await _flip(db_session, scope.project_id, True)
    assert await _see(db_session, full_text, scope.reviewer_1) is None


async def test_only_a_manager_flips_the_switch(db_session: AsyncSession) -> None:
    project_id, _assignment, reviewer, _ = await _setup(db_session)
    path = VISIBILITY.format(project_id)
    assert (
        await request(db_session, reviewer, "PUT", path, {"ai_visible": True})
    ).status_code == 403
    assert (
        await request(db_session, SEED.outsider_profile, "PUT", path, {"ai_visible": True})
    ).status_code == 403
    assert (
        await request(db_session, MANAGER, "PUT", path, {"ai_visible": True, "x": 1})
    ).status_code == 422
    assert (await request(db_session, MANAGER, "PUT", path, {})).status_code == 422


async def test_the_state_read_carries_the_flag_for_any_member(db_session: AsyncSession) -> None:
    project_id, _assignment, reviewer, _ = await _setup(db_session)
    path = STATE.format(project_id)
    before = (await request(db_session, reviewer, "GET", path)).json()["data"]
    assert (before["ai_visible"], before["ai_visible_since"]) == (False, None)
    await _flip(db_session, project_id, True)
    after = (await request(db_session, reviewer, "GET", path)).json()["data"]
    assert after["ai_visible"] is True and after["ai_visible_since"] is not None


async def test_the_state_read_carries_the_flag_when_there_is_no_run(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await db_session.commit()
    await _flip(db_session, project_id, True)
    data = (await request(db_session, MANAGER, "GET", STATE.format(project_id))).json()["data"]
    assert data["run"] is None and data["ai_visible"] is True


async def test_saving_who_decides_keeps_ai_visible(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.commit()
    await _flip(db_session, project_id, True)
    save = await request(
        db_session,
        MANAGER,
        "PUT",
        f"/api/v1/projects/{project_id}/screening/policy",
        {
            "title_abstract": "one_person",
            "full_text": "none",
            "expected_title_abstract_id": None,
            "expected_full_text_id": None,
        },
    )
    assert save.status_code == 200, save.text
    state = (await request(db_session, MANAGER, "GET", STATE.format(project_id))).json()["data"]
    assert state["ai_visible"] is True and state["ai_visible_since"] is not None


async def test_switching_off_is_refused_once_on(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.commit()
    assert await _flip(db_session, project_id, False) == 200  # never on: a no-op
    assert await _flip(db_session, project_id, True) == 200
    since = (await request(db_session, MANAGER, "GET", STATE.format(project_id))).json()["data"][
        "ai_visible_since"
    ]
    off = await request(
        db_session, MANAGER, "PUT", VISIBILITY.format(project_id), {"ai_visible": False}
    )
    assert off.status_code == 409
    assert off.json()["error"]["code"] == "SCREENING_AI_VISIBLE_LOCKED"
    assert await _flip(db_session, project_id, True) == 200  # idempotent: keeps the first flip
    state = (await request(db_session, MANAGER, "GET", STATE.format(project_id))).json()["data"]
    assert state["ai_visible"] is True and state["ai_visible_since"] == since


# ---- the assignment read (Task 5 wiring) and the blind-review guarantees -----------------------

ASSIGNMENT = "/api/v1/screening/assignments/{}"


async def _read(db: AsyncSession, user: UUID, assignment: UUID) -> dict:
    response = await request(db, user, "GET", ASSIGNMENT.format(assignment))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def test_the_read_carries_no_suggestion_while_ai_visible_is_off(
    db_session: AsyncSession,
) -> None:
    _p, assignment, reviewer, _ = await _setup(db_session)
    assert (await _read(db_session, reviewer, assignment))["ai_suggestion"] is None
    assert (await _read(db_session, MANAGER, assignment))["ai_suggestion"] is None


async def test_the_read_shows_a_reviewer_the_suggestion_once_it_is_on(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, reviewer, suggestion = await _setup(db_session)
    await _flip(db_session, project_id, True)
    seen = (await _read(db_session, reviewer, assignment))["ai_suggestion"]
    assert seen["id"] == str(suggestion) and seen["suggestion"] == "include"
    assert set(seen) == {
        "id",
        "suggestion",
        "confidence",
        "reason",
        "created_at",
        "engine",
        "prompt_version",
        "criteria",
    }
    assert set(seen["criteria"][0]) == {"n", "kind", "text", "verdict", "quote", "quote_verified"}
    assert set(seen["engine"]) == {"provider", "model"}


async def test_the_read_blinds_a_manager_until_they_decide(db_session: AsyncSession) -> None:
    project_id, assignment, _reviewer, _ = await _setup(db_session)
    await _flip(db_session, project_id, True)
    assert (await _read(db_session, MANAGER, assignment))["ai_suggestion"] is None
    decided = await request(
        db_session,
        MANAGER,
        "POST",
        f"/api/v1/screening/assignments/{assignment}/decisions",
        {"decision": "include"},
    )
    assert decided.status_code == 200, decided.text
    assert decided.json()["data"]["ai_suggestion"] is not None


async def test_the_suggestion_never_reveals_a_held_peer_decision(
    db_session: AsyncSession,
) -> None:
    """Two reviewers, the suggestion visible: a reviewer's payload is the same whether the peer
    has answered (even differently) or not, while the record is held."""
    from tests.integration.helpers.screening_fixtures import add_decision

    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    article = await make_screening_article(db_session, project_id, title="T", abstract="A")
    (assignment,) = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await set_policy(db_session, project_id, title_abstract="two_people")
    run_id = await make_run(db_session, project_id, MANAGER, [assignment])
    await add_suggestion(db_session, run_id, assignment)
    await db_session.commit()
    await _flip(db_session, project_id, True)
    await add_decision(db_session, assignment, a, "include")
    await db_session.commit()
    before = await _read(db_session, a, assignment)
    await add_decision(  # a fresh disagreement: held
        db_session, assignment, b, "exclude", created_at=func.clock_timestamp()
    )
    await db_session.commit()
    after = await _read(db_session, a, assignment)
    assert after["peer_decisions"] == [] and after["outcome"] is None
    assert after["ai_suggestion"] == before["ai_suggestion"] and after["ai_suggestion"] is not None
    assert after["status"] == before["status"]


async def test_no_other_read_gains_ai_fields(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer, _ = await _setup(db_session)
    await _flip(db_session, project_id, True)
    for path in (
        f"/api/v1/projects/{project_id}/screening/records?phase=title_abstract",
        f"/api/v1/projects/{project_id}/screening/config",
        f"/api/v1/projects/{project_id}/prisma",
    ):
        response = await request(db_session, MANAGER, "GET", path)
        assert response.status_code == 200, (path, response.text)
        assert "ai_suggestion" not in response.text and "ai_visible" not in response.text, path
        assert "AiSuggestion" not in response.text, path
    row = (
        await request(
            db_session,
            reviewer,
            "GET",
            f"/api/v1/projects/{project_id}/screening/records?phase=title_abstract",
        )
    ).json()["data"]["rows"][0]
    assert not [k for k in row if k.startswith("ai_")]
