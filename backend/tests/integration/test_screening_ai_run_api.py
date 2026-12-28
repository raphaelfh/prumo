"""POST/GET screening/ai-run*: the manager gate, the 409s, the frozen selection, the
criteria snapshot that survives a protocol edit, the pinned engine, cancel and progress."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.llm.prompts import screening_title_abstract as prompt_module
from app.models.screening_ai import ScreeningAiRun
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials, screening_ai_run_service
from app.services.screening_ai_run_service import ScreeningAiRunService
from app.services.screening_errors import ScreeningStateError
from app.worker import queue_health
from app.worker.tasks import screening_ai_tasks
from tests.fakes.queue import published
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    queue_order,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
CRITERIA = {"inclusion": ["Adults"], "exclusion": ["Animal study"]}


async def _available(_db: Any, *, providers: list[str], **_kw: Any) -> dict[str, str]:
    return dict.fromkeys(providers, "user")


async def _none_available(_db: Any, *, providers: list[str], **_kw: Any) -> dict[str, None]:
    return dict.fromkeys(providers)


@pytest.fixture
def kicks(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[UUID]]:
    """Kick recorder + the two kickoff seams, as ``test_extraction_batch_start.py`` sets them.

    The endpoint calls ``screening_ai_tasks.kick_screening_ai_run`` through the MODULE attribute,
    so this patch is the one it sees.
    """
    sent: list[UUID] = []
    monkeypatch.setattr(
        screening_ai_tasks, "kick_screening_ai_run", AsyncMock(side_effect=sent.append)
    )
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    monkeypatch.setattr(engine_credentials, "availability_map", _available)
    yield sent


async def _set_protocol(db: AsyncSession, project_id: UUID, eligibility: dict[str, Any]) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:c AS jsonb) WHERE id = :id"),
        {"c": json.dumps(eligibility), "id": str(project_id)},
    )


async def _project(
    db: AsyncSession,
    *,
    abstracts: list[str | None] | None = None,
    eligibility: dict[str, Any] | None = None,
) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    await _set_protocol(db, project_id, CRITERIA if eligibility is None else eligibility)
    articles = [
        await make_screening_article(db, project_id, title=f"P{i}", abstract=a)
        for i, a in enumerate(abstracts or ["abstract one", "abstract two"])
    ]
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)
    await set_policy(db, project_id, title_abstract="one_person")
    await db.commit()
    return project_id, assignments


def _prescreen(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/ai-prescreen"


def _run(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/ai-run"


def _code(response: Any) -> str:
    return response.json()["error"]["code"]


async def _only_run(db: AsyncSession, project_id: UUID) -> ScreeningAiRun:
    runs = (
        (await db.execute(select(ScreeningAiRun).where(ScreeningAiRun.project_id == project_id)))
        .scalars()
        .all()
    )
    (run,) = runs
    return run


async def test_a_manager_starts_a_run_that_pins_engine_prompt_and_selection(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, assignments = await _project(db_session)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 200, response.text
    run_read = response.json()["data"]["run"]
    assert run_read["active"] is True
    assert run_read["counts"] == {
        "total": 2,
        "ok": 0,
        "failed": 0,
        "no_abstract": 0,
        "unprocessed": 2,
    }
    run = await _only_run(db_session, project_id)
    assert run.engine["provider"] and run.engine["model"]
    assert run.prompt["criteria"] == [
        {"n": 1, "kind": "inclusion", "text": "Adults"},
        {"n": 2, "kind": "exclusion", "text": "Animal study"},
    ]
    assert run.prompt["protocol_revision"] == 1
    assert run.prompt["version"] == prompt_module.VERSION
    assert run.assignment_ids == queue_order(assignments)
    assert run.created_by == MANAGER
    assert kicks == [run.id]
    assert "created_by" not in json.dumps(response.json())


@pytest.mark.parametrize("role", ["viewer", "reviewer"])
async def test_a_non_manager_member_gets_403_before_any_engine_detail(
    db_session: AsyncSession, kicks: list[UUID], role: str
) -> None:
    project_id, _ = await _project(db_session)
    member = await add_member(db_session, project_id, role)

    response = await request(db_session, member, "POST", _prescreen(project_id))

    assert response.status_code == 403
    assert "openai" not in response.text and kicks == []


async def test_an_outsider_gets_403(db_session: AsyncSession, kicks: list[UUID]) -> None:
    project_id, _ = await _project(db_session)

    response = await request(db_session, SEED.outsider_profile, "POST", _prescreen(project_id))

    assert response.status_code == 403 and kicks == []


async def test_a_second_start_while_a_run_is_active_is_409(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _ = await _project(db_session)
    assert (await request(db_session, MANAGER, "POST", _prescreen(project_id))).status_code == 200

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_RUN_ACTIVE"
    assert len(kicks) == 1


async def test_two_concurrent_starts_make_exactly_one_run(
    db_session_real: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two starts on independent connections: one run, the other is refused RUN_ACTIVE (the service the endpoint maps to 409)."""
    db = db_session_real
    project_id, _ = await _project(db, abstracts=["x"])
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)

    async def start() -> str:
        engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                target = LlmTarget(provider="openai", model="gpt-4o-mini")
                try:
                    await ScreeningAiRunService(session).start(project_id, MANAGER, target)
                except ScreeningStateError as exc:
                    return str(exc.code)
                await session.commit()
                return "started"
        finally:
            await engine.dispose()

    try:
        outcomes = await asyncio.gather(start(), start())
        assert sorted(outcomes) == ["SCREENING_AI_RUN_ACTIVE", "started"]
        count = (
            await db.execute(
                text("SELECT count(*) FROM public.screening_ai_runs WHERE project_id = :p"),
                {"p": str(project_id)},
            )
        ).scalar_one()
        assert count == 1
    finally:
        await db.rollback()
        await db.execute(text("DELETE FROM public.projects WHERE id = :p"), {"p": str(project_id)})
        await db.commit()


async def test_a_missing_key_is_409_after_the_role_check(
    db_session: AsyncSession, kicks: list[UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await _project(db_session)
    monkeypatch.setattr(engine_credentials, "availability_map", _none_available)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409
    assert (
        await db_session.execute(
            select(ScreeningAiRun).where(ScreeningAiRun.project_id == project_id)
        )
    ).first() is None
    assert kicks == []


async def test_queue_down_is_503_and_writes_nothing(
    db_session: AsyncSession, kicks: list[UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await _project(db_session)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 503 and _code(response) == "SERVICE_UNAVAILABLE"
    assert (
        await db_session.execute(
            select(ScreeningAiRun).where(ScreeningAiRun.project_id == project_id)
        )
    ).first() is None
    assert kicks == []


async def test_no_protocol_criteria_is_409(db_session: AsyncSession, kicks: list[UUID]) -> None:
    project_id, _ = await _project(db_session, eligibility={"inclusion": [], "exclusion": []})

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_NO_PROTOCOL"
    assert kicks == []


@pytest.mark.usefixtures("kicks")
async def test_a_muted_review_question_is_409_no_protocol(db_session: AsyncSession) -> None:
    project_id, _ = await _project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET settings = "
            'CAST(\'{"ai_context": {"picots": false}}\' AS jsonb) WHERE id = :id'
        ),
        {"id": str(project_id)},
    )

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_NO_PROTOCOL"


@pytest.mark.usefixtures("kicks")
async def test_selection_skips_ok_under_the_same_key_and_retries_the_rest(
    db_session: AsyncSession,
) -> None:
    project_id, (a, b, c) = await _project(db_session, abstracts=["x", "y", "z"])
    assert (await request(db_session, MANAGER, "POST", _prescreen(project_id))).status_code == 200
    first = await _only_run(db_session, project_id)
    await add_suggestion(db_session, first.id, a)  # ok
    await add_suggestion(db_session, first.id, b, outcome="failed")
    await add_suggestion(db_session, first.id, c, outcome="no_abstract")

    cancelled = await request(db_session, MANAGER, "POST", _run(project_id) + "/cancel")
    # every assignment has a row, so the run is finished and cancel finds nothing active
    assert cancelled.status_code == 409

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 200, response.text
    runs = (
        (
            await db_session.execute(
                select(ScreeningAiRun).where(
                    ScreeningAiRun.project_id == project_id, ScreeningAiRun.id != first.id
                )
            )
        )
        .scalars()
        .all()
    )
    (second,) = runs
    assert set(second.assignment_ids) == {b, c} and len(second.assignment_ids) == 2


@pytest.mark.usefixtures("kicks")
async def test_another_prompt_version_or_protocol_revision_selects_everything(
    db_session: AsyncSession,
) -> None:
    project_id, (a, b) = await _project(db_session)
    engine = {"provider": "openai", "model": "gpt-4o-mini", "connection_id": None}
    from tests.integration.helpers.screening_ai_fixtures import run_prompt

    old = await make_run(
        db_session,
        project_id,
        MANAGER,
        [a, b],
        engine=engine,
        prompt=run_prompt(version="older", protocol_revision=1),
    )
    await add_suggestion(db_session, old, a)
    await add_suggestion(db_session, old, b)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 200, response.text
    assert response.json()["data"]["run"]["counts"]["total"] == 2


@pytest.mark.usefixtures("kicks")
async def test_nothing_to_run_is_409(db_session: AsyncSession) -> None:
    project_id, (a, b) = await _project(db_session)
    assert (await request(db_session, MANAGER, "POST", _prescreen(project_id))).status_code == 200
    first = await _only_run(db_session, project_id)
    await add_suggestion(db_session, first.id, a)
    await add_suggestion(db_session, first.id, b)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_NOTHING_TO_RUN"


@pytest.mark.usefixtures("kicks")
async def test_nothing_to_run_does_not_claim_a_suggestion_for_records_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    project_id, ids = await _project(db_session)
    for assignment_id in ids:
        await db_session.execute(
            text(
                "INSERT INTO public.external_selections "
                "(project_id, article_id, source, created_by) "
                "SELECT project_id, article_id, 'Another tool', :by "
                "FROM public.screening_assignments WHERE id = :id"
            ),
            {"by": str(MANAGER), "id": str(assignment_id)},
        )

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_NOTHING_TO_RUN"
    assert response.json()["error"]["message"] == (
        "No records left to read: each one already has a suggestion from this engine "
        "and protocol, or is selected elsewhere."
    )


async def test_a_run_over_the_cap_is_409_with_the_count_and_the_limit(
    db_session: AsyncSession, kicks: list[UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await _project(db_session, abstracts=["x", "y", "z"])
    monkeypatch.setattr(screening_ai_run_service, "MAX_ASSIGNMENTS_PER_RUN", 2)

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 409 and _code(response) == "SCREENING_AI_RUN_TOO_LARGE"
    assert response.json()["error"]["details"] == {"count": 3, "limit": 2}
    assert kicks == []


def test_the_run_cap_is_one_named_constant() -> None:
    assert screening_ai_run_service.MAX_ASSIGNMENTS_PER_RUN == 5000


@pytest.mark.usefixtures("kicks")
async def test_criteria_snapshot_survives_a_later_protocol_edit(db_session: AsyncSession) -> None:
    project_id, _ = await _project(db_session)
    assert (await request(db_session, MANAGER, "POST", _prescreen(project_id))).status_code == 200
    before = (await _only_run(db_session, project_id)).prompt
    await _set_protocol(db_session, project_id, {"inclusion": ["Children"], "exclusion": []})
    await db_session.execute(
        text("UPDATE public.projects SET protocol_revision = protocol_revision + 1 WHERE id = :id"),
        {"id": str(project_id)},
    )

    response = await request(db_session, MANAGER, "GET", _run(project_id))

    assert response.status_code == 200
    run = await _only_run(db_session, project_id)
    await db_session.refresh(run)
    assert run.prompt == before
    assert response.json()["data"]["run"]["prompt"]["protocol_revision"] == 1


async def test_get_run_reports_progress_and_activity(db_session: AsyncSession) -> None:
    project_id, (a, b, c) = await _project(db_session, abstracts=["x", "y", "z"])
    finished = await make_run(db_session, project_id, MANAGER, [a, b, c])
    await add_suggestion(db_session, finished, a)
    await add_suggestion(db_session, finished, b, outcome="failed")
    await add_suggestion(db_session, finished, c, outcome="no_abstract")

    done = (await request(db_session, MANAGER, "GET", _run(project_id))).json()["data"]["run"]
    assert done["counts"] == {"total": 3, "ok": 1, "failed": 1, "no_abstract": 1, "unprocessed": 0}
    assert done["active"] is False

    open_run = await make_run(
        db_session,
        project_id,
        MANAGER,
        [a, b],
        created_at=datetime.now(UTC) + timedelta(hours=1),  # now() ties inside one transaction
    )
    await add_suggestion(db_session, open_run, a)
    partial = (await request(db_session, MANAGER, "GET", _run(project_id))).json()["data"]["run"]
    assert partial["id"] == str(open_run)
    assert partial["counts"]["unprocessed"] == 1 and partial["active"] is True

    await db_session.execute(
        text("UPDATE public.screening_ai_runs SET cancelled_at = now() WHERE id = :id"),
        {"id": str(open_run)},
    )
    stopped = (await request(db_session, MANAGER, "GET", _run(project_id))).json()["data"]["run"]
    assert stopped["active"] is False and stopped["cancelled_at"] is not None


async def test_a_project_without_a_run_reads_null(db_session: AsyncSession) -> None:
    project_id, _ = await _project(db_session)

    response = await request(db_session, MANAGER, "GET", _run(project_id))

    assert response.status_code == 200
    assert response.json()["data"] == {"run": None, "ai_visible": False, "ai_visible_since": None}


async def test_deleting_an_enrolled_article_does_not_leave_a_finished_run_active(
    db_session: AsyncSession,
) -> None:
    project_id, (a, b) = await _project(db_session)
    run = await make_run(db_session, project_id, MANAGER, [a, b])
    await add_suggestion(db_session, run, a)
    await db_session.execute(
        text(
            "DELETE FROM public.articles WHERE id = "
            "(SELECT article_id FROM public.screening_assignments WHERE id = :b)"
        ),
        {"b": str(b)},
    )

    read = (await request(db_session, MANAGER, "GET", _run(project_id))).json()["data"]["run"]

    assert read["active"] is False and read["counts"]["unprocessed"] == 0
    assert read["counts"]["total"] == 1


async def test_cancel_is_manager_only_and_409_when_none_active(
    db_session: AsyncSession,
) -> None:
    project_id, (a, b) = await _project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    path = _run(project_id) + "/cancel"

    assert (await request(db_session, MANAGER, "POST", path)).status_code == 409  # no run yet
    run = await make_run(db_session, project_id, MANAGER, [a, b])
    assert (await request(db_session, reviewer, "POST", path)).status_code == 403

    cancelled = await request(db_session, MANAGER, "POST", path)
    assert cancelled.status_code == 200, cancelled.text
    read = cancelled.json()["data"]["run"]
    assert read["id"] == str(run) and read["cancelled_at"] is not None and read["active"] is False

    again = await request(db_session, MANAGER, "POST", path)
    assert again.status_code == 409 and _code(again) == "SCREENING_AI_NO_ACTIVE_RUN"


async def test_get_is_member_only(db_session: AsyncSession) -> None:
    project_id, (a, _b) = await _project(db_session)
    viewer = await add_member(db_session, project_id, "viewer")
    await make_run(db_session, project_id, MANAGER, [a])

    seen = await request(db_session, viewer, "GET", _run(project_id))
    assert seen.status_code == 200 and "created_by" not in seen.text
    assert (
        await request(db_session, SEED.outsider_profile, "GET", _run(project_id))
    ).status_code == 403


async def test_a_broker_error_on_the_kick_leaves_the_run_readable(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await _project(db_session)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    monkeypatch.setattr(engine_credentials, "availability_map", _available)

    def boom(*_a: Any, **_k: Any) -> None:
        raise ConnectionError("broker down")

    monkeypatch.setattr(screening_ai_tasks.advance_screening_ai_run, "apply_async", published(boom))

    response = await request(db_session, MANAGER, "POST", _prescreen(project_id))

    assert response.status_code == 200
    assert response.json()["data"]["run"]["active"] is True


async def test_the_kick_runs_after_the_commit_and_sees_the_run_on_another_connection(
    db_session_real: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``start`` never kicks: the endpoint commits, then kicks, so a worker that starts
    at once finds the run. The fake kick reads it through an INDEPENDENT connection."""
    db = db_session_real
    project_id, _ = await _project(db, abstracts=["x"])
    seen: list[int] = []

    async def count_runs() -> int:
        engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
        try:
            async with engine.connect() as conn:
                return (
                    await conn.execute(
                        text("SELECT count(*) FROM public.screening_ai_runs WHERE project_id = :p"),
                        {"p": str(project_id)},
                    )
                ).scalar_one()
        finally:
            await engine.dispose()

    async def kick(_run_id: UUID) -> None:
        with ThreadPoolExecutor(max_workers=1) as pool:
            seen.append(pool.submit(asyncio.run, count_runs()).result())

    monkeypatch.setattr(screening_ai_tasks, "kick_screening_ai_run", kick)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    monkeypatch.setattr(engine_credentials, "availability_map", _available)
    try:
        response = await request(db, MANAGER, "POST", _prescreen(project_id))
        assert response.status_code == 200, response.text
        assert seen == [1]
    finally:
        await db.rollback()
        await db.execute(text("DELETE FROM public.projects WHERE id = :p"), {"p": str(project_id)})
        await db.commit()
