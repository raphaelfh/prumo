"""Who decides: the stored choices, their service and ``/screening/policy``."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.security import get_current_user
from app.main import app
from app.models.extraction import TemplateKind
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT, ScreeningDecision, ScreeningPolicy
from app.schemas.screening import ScreeningPolicyWrite
from app.services import screening_policy_service
from app.services.external_selection_service import active_ids
from app.services.hitl_session_service import HITLSessionService
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import load_policy, screening_began_at
from app.services.screening_policy_service import ScreeningPolicyService
from tests.integration.conftest import SEED, clone_charms
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile


def _path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/policy"


def _body(
    title_abstract: str = "one_person",
    full_text: str = "none",
    *,
    seen: tuple[str | None, str | None] = (None, None),
) -> dict[str, Any]:
    return {
        "title_abstract": title_abstract,
        "full_text": full_text,
        "expected_title_abstract_id": seen[0],
        "expected_full_text_id": seen[1],
    }


async def _call_as(
    db: AsyncSession, user: UUID, method: str, path: str, body: dict[str, Any] | None = None
):
    try:
        async with client_as(str(user), db) as client:
            return await client.request(method, path, json=body)
    finally:
        app.dependency_overrides.pop(get_current_user, None)


async def _save(db: AsyncSession, project_id: UUID, *choice: str) -> dict[str, Any]:
    """Save ``choice`` over the rows currently stored; the read it answers with."""
    seen = (await _call_as(db, MANAGER, "GET", _path(project_id))).json()["data"]
    body = _body(
        *choice,
        seen=tuple((seen[p] or {}).get("id") for p in ("title_abstract", "full_text")),
    )
    response = await _call_as(db, MANAGER, "PUT", _path(project_id), body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _rows(db: AsyncSession, project_id: UUID) -> list[tuple[str, str, UUID | None]]:
    stmt = (
        select(ScreeningPolicy.phase, ScreeningPolicy.decides, ScreeningPolicy.set_by)
        .where(ScreeningPolicy.project_id == project_id)
        .order_by(ScreeningPolicy.created_at)
    )
    return [tuple(row) for row in await db.execute(stmt)]


async def _full_text_assignment(db: AsyncSession, project_id: UUID) -> UUID:
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    return assignment


async def _withdraw(db: AsyncSession, assignment: UUID, reviewer: UUID, answer: UUID) -> None:
    db.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="withdrawn",
            withdraws_id=answer,
        )
    )
    await db.flush()


async def test_the_first_save_writes_a_row_per_phase(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)

    empty = (await _call_as(db_session, MANAGER, "GET", _path(project_id))).json()["data"]
    assert empty == {
        "title_abstract": None,
        "full_text": None,
        "reviewer_capable": 1,
        "can_remove_full_text": True,
        "ai_needs_full_text": False,
    }

    saved = await _save(db_session, project_id, "one_person", "none")

    assert (saved["title_abstract"]["decides"], saved["full_text"]["decides"]) == (
        "one_person",
        "none",
    )
    assert sorted(await _rows(db_session, project_id)) == [
        ("full_text", "none", MANAGER),
        ("title_abstract", "one_person", MANAGER),
    ]


async def test_saving_writes_only_the_phase_that_changed(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    first = await _save(db_session, project_id, "one_person", "none")

    assert await _save(db_session, project_id, "one_person", "none") == first
    assert len(await _rows(db_session, project_id)) == 2

    second = await _save(db_session, project_id, "one_person", "one_person")

    assert second["title_abstract"] == first["title_abstract"]
    assert second["full_text"]["id"] != first["full_text"]["id"]
    policy = await load_policy(db_session, project_id)
    assert [c.decides for c in policy.full_text.history] == ["none", "one_person"]
    assert len(policy.title_abstract.history) == 1


@pytest.mark.parametrize("stale", ["title_abstract", "full_text"])
async def test_a_stale_id_is_refused(db_session: AsyncSession, stale: str) -> None:
    project_id = await make_project(db_session)
    saved = await _save(db_session, project_id, "one_person", "none")
    seen = {p: saved[p]["id"] for p in ("title_abstract", "full_text")} | {stale: None}

    response = await _call_as(
        db_session,
        MANAGER,
        "PUT",
        _path(project_id),
        _body("one_person", "one_person", seen=(seen["title_abstract"], seen["full_text"])),
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SCREENING_POLICY_CHANGED"
    assert len(await _rows(db_session, project_id)) == 2


@pytest.mark.parametrize("choice", [("two_people", "none"), ("one_person", "two_people")])
async def test_two_people_needs_two_who_can_screen(
    db_session: AsyncSession, choice: tuple[str, str]
) -> None:
    project_id = await make_project(db_session)
    await add_member(db_session, project_id, "viewer")

    response = await _call_as(db_session, MANAGER, "PUT", _path(project_id), _body(*choice))

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SCREENING_TOO_FEW_REVIEWERS"
    assert await _rows(db_session, project_id) == []

    await add_member(db_session, project_id, "reviewer")
    await _save(db_session, project_id, *choice)


async def test_a_phase_already_two_people_does_not_block_the_other(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    await _save(db_session, project_id, "two_people", "none")
    await db_session.execute(
        text("DELETE FROM public.project_members WHERE user_id = :uid"), {"uid": str(reviewer)}
    )

    await _save(db_session, project_id, "two_people", "one_person")


@pytest.mark.parametrize("work", ["answer", "ruling"])
async def test_the_full_text_step_stays_once_it_has_work(
    db_session: AsyncSession, work: str
) -> None:
    project_id = await make_project(db_session)
    await _save(db_session, project_id, "one_person", "one_person")
    assignment = await _full_text_assignment(db_session, project_id)
    saved = await _save(db_session, project_id, "one_person", "one_person")
    if work == "answer":
        answer = await add_decision(db_session, assignment, MANAGER, "include")
    else:
        await add_ruling(db_session, assignment, MANAGER, "include")

    read = (await _call_as(db_session, MANAGER, "GET", _path(project_id))).json()["data"]
    assert read["can_remove_full_text"] is False
    seen = (saved["title_abstract"]["id"], saved["full_text"]["id"])
    response = await _call_as(
        db_session, MANAGER, "PUT", _path(project_id), _body("one_person", "none", seen=seen)
    )
    assert response.status_code == 409
    assert response.json()["error"] | {"details": None} == {
        "code": "SCREENING_CONFIG_FROZEN",
        "message": "Full text already has answers, so the step stays.",
        "details": None,
    }

    if work == "answer":
        await _withdraw(db_session, assignment, MANAGER, answer)
        assert (await _save(db_session, project_id, "one_person", "none"))["can_remove_full_text"]


async def test_title_abstract_work_leaves_the_step_removable(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _save(db_session, project_id, "one_person", "one_person")
    article = await make_screening_article(db_session, project_id)
    (assignment,) = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await add_decision(db_session, assignment, MANAGER, "include")
    await add_ruling(db_session, assignment, MANAGER, "include")

    read = (await _call_as(db_session, MANAGER, "GET", _path(project_id))).json()["data"]

    assert read["can_remove_full_text"] is True
    saved = await _save(db_session, project_id, "one_person", "none")
    assert saved["full_text"]["decides"] == "none"


@pytest.mark.parametrize("role", ["reviewer", "viewer", None])
async def test_only_a_manager_reads_or_sets_the_choice(
    db_session: AsyncSession, role: str | None
) -> None:
    project_id = await make_project(db_session)
    home = project_id if role else await make_project(db_session)
    user = await add_member(db_session, home, role or "reviewer")

    for method, body in (("GET", None), ("PUT", _body())):
        response = await _call_as(db_session, user, method, _path(project_id), body)
        assert response.status_code == 403
    assert await _rows(db_session, project_id) == []


async def test_choices_of_one_instant_are_ordered_by_id(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    at = datetime.now(UTC)
    for row_id, decides in ((2, "two_people"), (1, "one_person")):
        db_session.add(
            ScreeningPolicy(
                id=UUID(int=row_id),
                project_id=project_id,
                phase=TITLE_ABSTRACT,
                decides=decides,
                created_at=at,
            )
        )
        await db_session.flush()

    assert (await load_policy(db_session, project_id)).title_abstract.current == "two_people"


async def test_another_projects_rows_are_never_read(db_session: AsyncSession) -> None:
    project_id, other = await make_project(db_session), await make_project(db_session)
    await _save(db_session, other, "one_person", "one_person")
    assignment = await _full_text_assignment(db_session, other)
    await add_decision(db_session, assignment, MANAGER, "include")

    read = (await _call_as(db_session, MANAGER, "GET", _path(project_id))).json()["data"]

    assert (read["title_abstract"], read["full_text"], read["can_remove_full_text"]) == (
        None,
        None,
        True,
    )
    assert not (await load_policy(db_session, project_id)).configured
    assert await screening_began_at(db_session, project_id) is None


async def test_screening_begins_at_the_first_choice_or_answer(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id)
    (assignment,) = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    assert await screening_began_at(db_session, project_id) is None

    await _save(db_session, project_id, "one_person", "none")
    chosen_at = (
        await db_session.execute(
            select(func.min(ScreeningPolicy.created_at)).where(
                ScreeningPolicy.project_id == project_id
            )
        )
    ).scalar_one()
    now = func.clock_timestamp()
    await add_decision(db_session, assignment, MANAGER, "include", created_at=now)
    assert await screening_began_at(db_session, project_id) == chosen_at

    earlier = datetime.now(UTC) - timedelta(days=3)
    answer = await add_decision(db_session, assignment, MANAGER, "include", created_at=earlier)
    await _withdraw(db_session, assignment, MANAGER, answer)
    assert await screening_began_at(db_session, project_id) == earlier


async def test_only_the_first_save_marks_as_selected(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    saved = await _save(db_session, project_id, "one_person", "none")
    seen = (saved["title_abstract"]["id"], saved["full_text"]["id"])
    body = _body("one_person", "one_person", seen=seen) | {"mark_selected": True}

    response = await _call_as(db_session, MANAGER, "PUT", _path(project_id), body)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert response.json()["error"]["details"]["field"] == "mark_selected"
    assert len(await _rows(db_session, project_id)) == 2


async def test_a_mark_that_fails_stores_no_choice(
    session_factory: async_sessionmaker[AsyncSession], monkeypatch: pytest.MonkeyPatch
) -> None:
    """More articles than one selection takes: the second slice fails after the first is written."""
    select_articles = screening_policy_service.select_articles
    slices: list[int] = []

    async def fail_on_the_second(db: AsyncSession, project_id: UUID, user: UUID, body: Any) -> Any:
        slices.append(len(body.article_ids))
        if len(slices) == 2:
            raise RuntimeError("the selection failed")
        return await select_articles(db, project_id, user, body)

    monkeypatch.setattr(screening_policy_service, "MAX_SELECTION_IDS", 2)
    monkeypatch.setattr(screening_policy_service, "select_articles", fail_on_the_second)
    async with throwaway_project(session_factory) as project_id:
        async with session_factory() as s:
            template = (await clone_charms(s, project_id, MANAGER)).project_template_id
            for _ in range(3):
                await HITLSessionService(s).open_or_resume(
                    kind=TemplateKind.EXTRACTION,
                    project_id=project_id,
                    article_id=await make_screening_article(s, project_id),
                    user_id=MANAGER,
                    project_template_id=template,
                )
            await s.commit()
        body = _body() | {"confirmed_affected": 3, "mark_selected": True}
        async with session_factory() as s:
            with pytest.raises(RuntimeError, match="the selection failed"):
                await _call_as(s, MANAGER, "PUT", _path(project_id), body)

        assert slices == [2, 1]
        async with session_factory() as s:
            assert await _rows(s, project_id) == []
            assert await active_ids(s, project_id) == []


async def test_two_managers_saving_at_once_one_is_refused(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    body = ScreeningPolicyWrite(**_body())
    async with throwaway_project(session_factory) as project_id:

        async def second() -> str:
            async with session_factory() as s:
                try:
                    await ScreeningPolicyService(s).set(project_id, MANAGER, body)
                except ScreeningStateError as exc:
                    return exc.code
                await s.commit()
                return "saved"

        async with session_factory() as first:
            await ScreeningPolicyService(first).set(project_id, MANAGER, body)
            waiting = asyncio.create_task(second())
            done, _ = await asyncio.wait({waiting}, timeout=0.3)
            assert not done, "the second save did not wait for the first one's row lock"
            await first.commit()

        assert await waiting == "SCREENING_POLICY_CHANGED"
        async with session_factory() as s:
            assert len(await _rows(s, project_id)) == 2
