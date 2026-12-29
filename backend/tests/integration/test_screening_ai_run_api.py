"""The AI's progress, "Read them" and Continue, and the reply an old page still asks for."""

from __future__ import annotations

import asyncio
import threading
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.repositories.project_repository import ProjectRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import ScreeningAiOffer, ScreeningAiReadingWrite
from app.services import screening_ai_reading
from app.worker.tasks import screening_ai_tasks
from tests.integration.conftest import SEED
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    TITLE_ABSTRACT,
    Worker,
    ask_reading,
    code,
    consents,
    match_project,
    offer_of,
    progress,
    reading_project,
    ready_to_read,
    runs,
    save_choice,
    set_criteria,
    turn_on,
    url,
)
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

Factory = async_sessionmaker[AsyncSession]


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    sent: list[UUID] = []
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock(side_effect=sent.append))
    return sent


async def _minutes_pass(db: AsyncSession, project_id: UUID, minutes: int) -> None:
    """The run and its rows are that much older. Rows refuse changes, so without their trigger."""
    values = {"p": str(project_id), "m": minutes}
    await db.execute(text("SET LOCAL session_replication_role = replica"))
    await db.execute(
        text(
            "UPDATE public.screening_ai_suggestions s SET created_at = "
            "s.created_at - make_interval(mins => :m) FROM public.screening_ai_runs r "
            "WHERE r.id = s.run_id AND r.project_id = :p"
        ),
        values,
    )
    await db.execute(
        text(
            "UPDATE public.screening_ai_runs SET created_at = "
            "created_at - make_interval(mins => :m) WHERE project_id = :p"
        ),
        values,
    )
    await db.execute(text("SET LOCAL session_replication_role = origin"))
    await db.commit()


async def test_progress_says_how_far_the_ai_is(db_session: AsyncSession, kicks: list[UUID]) -> None:
    project_id, _ = await match_project(db_session, [ABSTRACT, ABSTRACT, None])
    off = await progress(db_session, project_id)
    assert (off["state"], off["total"], off["model"]) == ("off", 3, None)

    await turn_on(db_session, project_id)
    (run_id,) = kicks
    worker = Worker(db_session)
    before = await progress(db_session, project_id)
    await worker.step(run_id)
    await worker.drain()
    after = await progress(db_session, project_id)

    assert before == {
        "state": "reading",
        "why": None,
        "model": "GPT-5.6 Luna",
        "total": 3,
        "read": 0,
        "no_abstract": 0,
        "failed": 0,
        "last_read_at": None,
        "line": {
            "value": None,
            "by_hand": False,
            "suggested": None,
            "kept": 0,
            "kept_above": None,
        },
    }
    assert after["last_read_at"] is not None
    assert (after["state"], after["read"], after["no_abstract"], after["failed"]) == (
        "done",
        2,
        1,
        0,
    )


async def test_progress_is_for_members_and_holds_no_result(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    await Worker(db_session).drain(run_id)
    viewer = await add_member(db_session, project_id, "viewer")

    seen = await progress(db_session, project_id, who=viewer)
    outsider = await request(
        db_session, SEED.outsider_profile, "GET", url(project_id, f"ai?phase={TITLE_ABSTRACT}")
    )

    assert seen["read"] == 1
    assert not {"match", "side", "limit", "key_owner", "identity"} & set(seen)
    assert outsider.status_code == 403


async def test_rows_of_the_old_pre_screen_are_no_progress(db_session: AsyncSession) -> None:
    project_id, assignments = await match_project(db_session, [ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, MANAGER, assignments)
    await add_suggestion(db_session, run_id, assignments[0], outcome="no_abstract")
    await set_criteria(db_session, project_id, {})
    await db_session.commit()

    state = await progress(db_session, project_id)

    assert (state["total"], state["read"], state["no_abstract"], state["failed"]) == (2, 0, 0, 0)


async def test_a_record_selected_elsewhere_is_not_waited_for(db_session: AsyncSession) -> None:
    from tests.integration.test_screening_entry import _select

    project_id, _ = await match_project(db_session, [ABSTRACT, ABSTRACT])
    article = await make_screening_article(db_session, project_id, abstract=ABSTRACT)
    await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await _select(db_session, project_id, article)
    await db_session.commit()

    assert (await progress(db_session, project_id))["total"] == 2


async def test_a_lost_kick_reads_stopped_and_continue_goes_on(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 3)
    reviewer = await add_member(db_session, project_id, "reviewer")
    worker = Worker(db_session)
    await worker.step(run_id)
    worker.queue.clear()  # the kick for the next step is lost
    await _minutes_pass(db_session, project_id, 9)
    assert (await progress(db_session, project_id))["state"] == "reading"
    await _minutes_pass(db_session, project_id, 2)
    kicks.clear()

    mine = await progress(db_session, project_id)
    theirs = await progress(db_session, project_id, who=reviewer)
    assert (mine["state"], mine["why"], mine["read"]) == ("stopped", "no_progress", 1)
    assert (theirs["state"], theirs["why"]) == ("stopped", None)

    response = await ask_reading(db_session, project_id, "continue")

    assert response.status_code == 200, response.text
    assert kicks == [run_id]
    assert len(await runs(db_session, project_id)) == 1  # it only kicks
    await worker.drain(run_id)
    assert (await progress(db_session, project_id))["state"] == "done"


async def test_there_is_nothing_to_continue_or_to_read(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    await Worker(db_session).drain(run_id)
    kicks.clear()

    for action in ("continue", "read"):
        refused = await ask_reading(db_session, project_id, action)
        assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOTHING_TO_RUN")
    assert kicks == []


async def test_read_them_reads_a_record_typed_by_hand(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    worker = Worker(db_session)
    await worker.drain(run_id)
    kicks.clear()
    await make_screening_article(db_session, project_id, title="By hand", abstract=ABSTRACT)
    await db_session.commit()

    response = await ask_reading(db_session, project_id, "read")

    assert response.status_code == 200, response.text
    assert response.json()["data"]["state"] == "reading"
    await worker.drain(*kicks)
    assert worker.read == ["Paper 0", "By hand"]
    # The time it was made, not when its transaction began: that one may have waited for the lock.
    first, second = await runs(db_session, project_id)
    assert first.created_at != second.created_at
    assert len(await consents(db_session, project_id)) == 1


async def test_changed_criteria_need_a_new_consent(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    worker = Worker(db_session)
    await worker.drain(run_id)
    kicks.clear()
    await set_criteria(db_session, project_id, {"inclusion": ["Children"], "exclusion": []})
    await db_session.commit()

    refused = await ask_reading(db_session, project_id, "read")
    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_OFFER_CHANGED")
    offer = await offer_of(db_session, project_id)
    stale = await ask_reading(db_session, project_id, "read", offer | {"records": 7})
    assert (stale.status_code, code(stale)) == (409, "SCREENING_AI_OFFER_CHANGED")
    assert stale.json()["error"]["details"] == {"offer": offer}
    assert kicks == []

    agreed = await ask_reading(db_session, project_id, "read", offer)

    assert agreed.status_code == 200, agreed.text
    assert len(kicks) == 1
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["replaced", None]


async def test_who_may_start_and_where(db_session: AsyncSession, kicks: list[UUID]) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    kicks.clear()
    reviewer = await add_member(db_session, project_id, "reviewer")
    for action in ("read", "continue"):
        assert (await ask_reading(db_session, project_id, action, who=reviewer)).status_code == 403
    full_text = await request(
        db_session,
        MANAGER,
        "POST",
        url(project_id, "ai/reading"),
        {"action": "continue", "phase": "full_text"},
    )
    other_id, _ = await match_project(db_session, [ABSTRACT])
    not_on = await ask_reading(db_session, other_id, "read", await offer_of(db_session, other_id))
    for refused in (full_text, not_on):
        assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")
    assert kicks == []


async def test_continue_takes_no_consent(db_session: AsyncSession) -> None:
    project_id, _, _ = await reading_project(db_session, [ABSTRACT])
    offer = await offer_of(db_session, project_id)
    assert (await ask_reading(db_session, project_id, "continue", offer)).status_code == 422


async def _committed(factory: Factory, project_id: UUID) -> None:
    async with factory() as db:
        await set_criteria(db, project_id, CRITERIA)
        article = await make_screening_article(db, project_id, title="P", abstract=ABSTRACT)
        await enroll_articles(db, project_id, [article], by=MANAGER)
        await set_policy(db, project_id, title_abstract="one_person")
        await db.commit()


async def test_the_kick_runs_after_the_commit_and_sees_the_run(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with throwaway_project(session_factory) as project_id:
        await _committed(session_factory, project_id)
        seen: list[int] = []

        async def kick(_run_id: UUID) -> None:
            async with session_factory() as other:
                seen.append(len(await runs(other, project_id)))

        monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", kick)
        async with session_factory() as db:
            offer = await offer_of(db, project_id)
            saved = await save_choice(db, project_id, {"match": True, "consent": offer})
        assert saved.status_code == 200, saved.text
        assert seen == [1]


async def test_a_consent_does_not_outlive_the_tick_turned_off_beside_it(
    session_factory: Factory, kicks: list[UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    """One manager sends a new consent while another turns the AI off: whoever holds the project
    first, no consent stays open with the AI off."""
    async with throwaway_project(session_factory) as project_id:
        await _committed(session_factory, project_id)
        async with session_factory() as db:
            offer = await offer_of(db, project_id)
            await save_choice(db, project_id, {"match": True, "consent": offer})
        kicks.clear()
        share = ProjectRepository.settings_for_share

        async def off_first(self: ProjectRepository, project: UUID) -> dict[str, Any] | None:
            monkeypatch.setattr(ProjectRepository, "settings_for_share", share)
            async with session_factory() as other:
                off = await save_choice(other, project, {"match": False})
                assert off.status_code == 200, off.text
            return await share(self, project)

        monkeypatch.setattr(ProjectRepository, "settings_for_share", off_first)
        async with asyncio.timeout(20), session_factory() as db:
            refused = await ask_reading(db, project_id, "read", offer)
        assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")
        async with session_factory() as db:
            assert [c.ended_why for c in await consents(db, project_id)] == ["turned_off"]
        assert kicks == []


async def test_managers_who_consent_at_once_leave_one_consent_and_one_run(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as project_id:
        await _committed(session_factory, project_id)
        async with session_factory() as db:
            second = await add_member(db, project_id, "manager")
            await db.commit()
            offer = await offer_of(db, project_id)
            await save_choice(db, project_id, {"match": True, "consent": offer})
            (first,) = await consents(db, project_id)
        body = ScreeningAiReadingWrite(action="read", consent=ScreeningAiOffer(**offer))
        engine = LlmTarget.model_validate(first.engine)

        async def agree(person: UUID) -> UUID | None:
            async with session_factory() as db:
                run_id = await screening_ai_reading.ask_reading(
                    db, project_id=project_id, person_id=person, body=body, engine=engine
                )
                await asyncio.sleep(0.05)
                await db.commit()
                return run_id

        kicked = await asyncio.gather(*(agree(person) for person in (MANAGER, second) * 3))

        async with session_factory() as db:
            stored = await consents(db, project_id)
            assert [c.ended_why for c in stored] == ["replaced"] * 6 + [None]
            open_runs = [r for r in await runs(db, project_id) if r.cancelled_at is None]
            assert [r.consent_id for r in open_runs] == [stored[-1].id]
            worker = Worker(db)
            await worker.drain(*(run_id for run_id in kicked if run_id is not None))
            assert worker.read == ["P"]


async def test_the_kick_does_not_block_the_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """The broker accepts and says nothing: meanwhile the loop serves others."""
    monkeypatch.undo()
    held, release = threading.Event(), threading.Event()

    def apply_async(**_options: Any) -> None:
        held.set()
        release.wait(10)

    monkeypatch.setattr(screening_ai_tasks.advance_ai_reading, "apply_async", apply_async)
    kick = asyncio.create_task(screening_ai_tasks.kick_ai_reading(SEED.primary_profile))
    try:
        async with asyncio.timeout(2):
            while not held.is_set():
                await asyncio.sleep(0.01)
        assert not kick.done()
    finally:
        release.set()
    await kick


async def test_the_old_run_read_says_a_run_exists_and_is_not_active(
    db_session: AsyncSession,
) -> None:
    """A page from before the AI match asks for it in Methods and in PRISMA."""
    project_id, assignments = await match_project(db_session, [ABSTRACT])
    none = await request(db_session, MANAGER, "GET", url(project_id, "ai-run"))
    assert none.json()["data"] == {"run": None, "ai_visible": False, "ai_visible_since": None}

    run_id = await make_run(db_session, project_id, MANAGER, assignments)
    await add_suggestion(db_session, run_id, assignments[0])
    await db_session.commit()
    for _ in range(2):
        response = await request(db_session, MANAGER, "GET", url(project_id, "ai-run"))
        read = response.json()["data"]
        assert (read["ai_visible"], read["ai_visible_since"]) == (False, None)
        assert read["run"]["active"] is False
        assert set(read["run"]["counts"].values()) == {0}
        await turn_on(db_session, project_id)  # and with a run of today


async def test_the_old_routes_are_gone(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, [ABSTRACT])
    for path in ("ai-prescreen", "ai-run/cancel"):
        gone = await request(db_session, MANAGER, "POST", url(project_id, path))
        assert gone.status_code == 404
