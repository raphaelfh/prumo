"""GET /api/v1/projects/{id}/protocol: the whole protocol in one read.

Covers emptiness, who may edit, the AI marks, the version numbers, and the read
order that keeps a number paired with the text it was cut from.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.repositories.project_repository import ProjectRepository
from app.schemas.project_details import ProjectDetailsExpected as E
from app.schemas.project_details import ProjectDetailsFields as F
from app.schemas.project_overview import OverviewProtocol
from app.services.project_ai_context import get_ai_context
from app.services.project_details_service import update_details
from app.services.project_overview_service import build_overview
from app.services.project_protocol import write_project_columns
from app.services.protocol_page_service import live_state
from app.services.protocol_version_service import VersionActor, versioned_write
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

client_as_outsider = engine_setup.client_as_outsider
session_factory = committed_project.session_factory
project_id = committed_project.project_id

_URL = "/api/v1/projects/{pid}/protocol"
_PERSON = VersionActor(user_id=SEED.primary_profile)
_AGENT = VersionActor(
    user_id=SEED.primary_profile,
    origin="agent",
    agent_connection_id=uuid4(),
    agent_name="pytest-agent",
)


async def _read(db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile) -> dict:
    """The page as ``profile`` sees it."""
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            response = await client.get(_URL.format(pid=pid))
    finally:
        engine_setup.app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _set_title(db: AsyncSession, pid: UUID, old: str | None, new: str, actor=_PERSON) -> None:
    await versioned_write(
        db,
        pid,
        actor=actor,
        write=lambda: update_details(
            db, project_id=pid, fields=F(review_title=new), expected=E(review_title=old)
        ),
    )


@pytest.mark.asyncio
async def test_a_new_project_reads_as_empty(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    data = await _read(db_session, pid)

    assert data["version"] is None
    assert data["base_version"] == 1
    assert data["is_empty"] is True
    assert data["ai_fields"] == []
    assert data["preview"] is None
    assert data["can_edit"] is True
    assert data["revision"] == 1
    assert data["document"]["review_title"] == ""
    column = await db_session.execute(
        text("SELECT protocol_metadata FROM public.projects WHERE id = :pid"), {"pid": str(pid)}
    )
    assert column.scalar_one() == {}
    assert data["document"]["protocol_metadata"]["planned_ai_use"] == ""


@pytest.mark.asyncio
async def test_word_is_announced_when_the_saved_protocol_is_not_empty(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    reviewer = await add_member(db_session, pid, "reviewer")
    assert (await _read(db_session, pid))["word"] is False

    await _set_title(db_session, pid, None, "A")

    assert (await _read(db_session, pid))["word"] is True
    assert (await _read(db_session, pid, reviewer))["word"] is True


@pytest.mark.asyncio
async def test_the_page_says_whether_it_is_started(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    assert (await _read(db_session, pid))["is_unstarted"] is True

    async def databases() -> None:
        project = await ProjectRepository(db_session).lock_for_update(pid)
        assert project is not None
        await write_project_columns(
            db_session, project, columns={"protocol_metadata": {"databases": ["PubMed"]}}
        )

    await versioned_write(db_session, pid, actor=_PERSON, write=databases)

    data = await _read(db_session, pid)
    assert (data["is_empty"], data["is_unstarted"], data["word"]) == (False, True, True)

    await _set_title(db_session, pid, None, "A")

    assert (await _read(db_session, pid))["is_unstarted"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_every_member_reads_and_cannot_edit(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    member = await add_member(db_session, pid, role)
    data = await _read(db_session, pid, member)

    assert data["can_edit"] is False


@pytest.mark.asyncio
async def test_an_outsider_gets_403_and_no_data(
    db_session: AsyncSession, client_as_outsider
) -> None:
    pid = await make_project(db_session)

    real = await client_as_outsider.get(_URL.format(pid=pid))
    missing = await client_as_outsider.get(_URL.format(pid=uuid4()))

    assert real.status_code == missing.status_code == 403
    assert "document" not in real.text


@pytest.mark.asyncio
async def test_labels_and_preview_match_the_review_question(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET review_type = 'diagnostic', "
            "picots_config_ai_review = CAST(:p AS jsonb) WHERE id = :pid"
        ),
        {"p": json.dumps({"population": {"description": "Adults with sepsis"}}), "pid": str(pid)},
    )
    await db_session.flush()
    page = await _read(db_session, pid)
    context = await get_ai_context(db_session, pid)

    assert page["labels"] == {**context["labels"], "condition_studied": "Target condition"}
    assert page["preview"] == context["preview"]
    assert page["revision"] == context["revision"]
    assert page["preview"] == "- Population: Adults with sepsis"


@pytest.mark.asyncio
async def test_an_uncaptured_outside_change_is_shown_with_the_next_number(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "A")
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'B' WHERE id = :pid"), {"pid": str(pid)}
    )
    await db_session.flush()
    data = await _read(db_session, pid)

    assert data["version"] == 2
    assert data["base_version"] == 3
    assert data["document"]["review_title"] == "B"


@pytest.mark.asyncio
async def test_an_agent_write_is_marked(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "Drafted", actor=_AGENT)
    data = await _read(db_session, pid)

    assert data["ai_fields"] == ["review_title"]
    assert data["version"] == 2
    assert data["base_version"] == 2
    assert data["is_empty"] is False


@pytest.mark.asyncio
async def test_a_save_landing_during_the_read_never_pairs_old_text_with_its_number(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    async with session_factory() as db:
        await _set_title(db, project_id, None, "A")
        await db.commit()

    async def save_b() -> None:
        async with session_factory() as other:
            await _set_title(other, project_id, "A", "B")
            await other.commit()

    async with session_factory() as reader:
        original = reader.execute
        fired = False

        async def execute(*args, **kwargs):
            nonlocal fired
            result = await original(*args, **kwargs)
            if not fired:
                fired = True
                await save_b()
            return result

        reader.execute = execute  # type: ignore[method-assign]
        state = await live_state(reader, project_id)

    assert fired
    assert state.base_version == 3
    assert state.snapshot["review_title"] == "B"


@pytest.mark.asyncio
async def test_the_page_and_the_overview_agree_on_what_is_missing(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET review_title = 'A title', "
            "review_keywords = CAST(:k AS jsonb) WHERE id = :pid"
        ),
        {"k": json.dumps(["a", "b"]), "pid": str(pid)},
    )
    await db_session.flush()

    async def both() -> tuple[list[str], list[str], OverviewProtocol]:
        page = await _read(db_session, pid)
        overview = await build_overview(db_session, project_id=pid, user_id=SEED.primary_profile)
        missing = [n for n in page["needs"] if n["missing"]]
        inside = [n["key"] for n in missing if n["section"] == "registration"]
        outside = [n["key"] for n in missing if n["section"] != "registration"]
        assert len(page["needs"]) == 23
        return outside, inside, overview.protocol

    missing, registration, counts = await both()

    assert "review_title" not in missing
    assert {"review_keywords", "review_type"} <= set(missing)
    assert len(missing) == counts.needed_missing == 15
    assert counts.needed_total == 16
    assert len(registration) == counts.to_register == 7

    await versioned_write(
        db_session,
        pid,
        actor=_PERSON,
        write=lambda: update_details(
            db_session,
            project_id=pid,
            # "other" is a start value too: only the history shows that somebody chose it.
            fields=F(review_type="other"),
            expected=E(review_type="interventional"),
        ),
    )

    missing, registration, counts = await both()

    assert "review_type" not in missing
    assert len(missing) == counts.needed_missing == 14
    assert (counts.needed_total, len(registration), counts.to_register) == (16, 7, 7)


@pytest.mark.asyncio
async def test_the_page_says_when_screening_began(db_session: AsyncSession) -> None:
    """An enrolment alone is not a beginning; an answer or a choice is, the earlier one."""
    pid = await make_project(db_session)
    early = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
    article = await make_screening_article(db_session, pid, title="A")
    (assignment,) = await enroll_articles(
        db_session, pid, [article], by=SEED.primary_profile, enrolled_at=early
    )
    assert (await _read(db_session, pid))["screening_began_at"] is None
    answered = early + timedelta(days=2)
    await add_decision(db_session, assignment, SEED.primary_profile, "include", created_at=answered)
    began = (await _read(db_session, pid))["screening_began_at"]
    assert datetime.fromisoformat(began) == answered

    chosen = early + timedelta(days=1)
    await set_policy(db_session, pid, title_abstract="one_person", at=chosen)

    began = (await _read(db_session, pid))["screening_began_at"]
    assert datetime.fromisoformat(began) == chosen


@pytest.mark.asyncio
async def test_a_choice_with_no_record_begins_screening(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    chosen = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
    await set_policy(db_session, pid, title_abstract="one_person", at=chosen)

    began = (await _read(db_session, pid))["screening_began_at"]

    assert datetime.fromisoformat(began) == chosen


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stored", "chosen"),
    [
        (None, False),
        ("interventional", False),
        ("other", False),
        ("predictive_model", True),
        ("diagnostic", True),
        ("prognostic", True),
        ("qualitative", True),
        ("scoping", True),
    ],
)
async def test_the_read_announces_the_type_and_what_it_changes(
    stored: str | None, chosen: bool, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET review_type = CAST(:t AS review_type) WHERE id = :pid"),
        {"t": stored, "pid": str(pid)},
    )
    await db_session.flush()

    data = await _read(db_session, pid)

    assert data["review_type_chosen"] is chosen
    assert data["more_slots"] == (
        ["comparator_models", "outcomes", "timing"] if stored == "scoping" else []
    )
    assert data["labels"].get("condition_studied") == (
        "Target condition" if stored == "diagnostic" else None
    )
    assert ("condition_studied" in data["labels"]) is (stored == "diagnostic")
    if stored == "scoping":
        assert data["labels"]["index_models"] == "Concept"
        assert data["labels"]["setting_and_intended_use"] == "Context"
