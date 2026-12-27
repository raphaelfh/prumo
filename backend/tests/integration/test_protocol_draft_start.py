"""Starting an AI protocol draft, reading its state and closing one that was never queued."""

from __future__ import annotations

import json
import traceback
from collections.abc import Sequence
from dataclasses import replace
from datetime import timedelta
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.error_handler import (
    AppError,
    NotFoundError,
    generic_exception_handler,
    request_validation_error_handler,
)
from app.llm.prompts import protocol_draft as prompt
from app.llm.prompts import protocol_question as question_prompt
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import (
    ProtocolDraftChoice,
    ProtocolDraftRead,
    ProtocolDraftStart,
)
from app.services import protocol_draft_service as service
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_engine import DraftEngine
from app.services.protocol_page_service import read_protocol, restore_version
from app.services.protocol_version_service import VersionActor, versioned_write
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.conftest import SEED
from tests.integration.helpers.committed_project import (  # noqa: F401 - fixtures
    project_id,
    race,
    session_factory,
)
from tests.integration.helpers.protocol_drafted import REPLY, drafted, ran, started
from tests.integration.helpers.protocol_marked import marked
from tests.integration.helpers.screening_fixtures import set_policy
from tests.integration.helpers.shared_fixtures import make_project

_ENGINE = DraftEngine(LlmTarget(provider="openai", model="gpt-test"), deployment_key=False)
_USER = SEED.primary_profile
_OTHER = SEED.reviewer_profile
_MARKER = "PASTED-MARKER-7f3a"
_GAVE_NOTHING = ["failed", "nothing", "expired"]


@pytest.fixture(autouse=True)
def _ready(monkeypatch: pytest.MonkeyPatch) -> None:
    """The queue answers and the engine is ready, unless a test says otherwise."""
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)

    async def ready(*_args: Any, **_kwargs: Any) -> DraftEngine:
        return _ENGINE

    monkeypatch.setattr(service, "draft_engine", ready)


async def _start(
    db: AsyncSession,
    pid: UUID,
    body: str = "Does X help adults with Y?",
    user: UUID = _USER,
) -> UUID:
    draft_id = await _ask(db, pid, uuid4(), body, user)
    assert draft_id is not None
    return draft_id


async def _ask(
    db: AsyncSession,
    pid: UUID,
    request_id: UUID,
    body: str = "my words",
    user: UUID = _USER,
    **more: Any,
) -> UUID | None:
    return await service.start_draft(
        db, pid, user_id=user, request_id=request_id, text=body, engine=_ENGINE, **more
    )


async def _rows(db: AsyncSession, pid: UUID) -> list[Any]:
    result = await db.execute(
        text(
            "SELECT *, extract(epoch FROM deadline - created_at) AS queue_seconds "
            "FROM public.protocol_drafts WHERE project_id = :p ORDER BY created_at"
        ),
        {"p": str(pid)},
    )
    return list(result.mappings())


async def _expire(db: AsyncSession, draft_id: UUID) -> None:
    await db.execute(
        text(
            "UPDATE public.protocol_drafts SET deadline = clock_timestamp() - interval '1 second' "
            "WHERE id = :id"
        ),
        {"id": str(draft_id)},
    )


async def _add_version(
    db: AsyncSession,
    pid: UUID,
    number: int,
    *,
    ago: timedelta = timedelta(0),
    changed: Sequence[str] = ("review_title",),
) -> None:
    """A colleague's save, as far as a draft sees one: a newer version number, ``ago`` old,
    that changed the fields of ``changed``. Number 1 is the baseline, which changed none.

    The date is set at the insert: a trigger refuses to update ``protocol_versions``.
    """
    await db.execute(
        text(
            "INSERT INTO public.protocol_versions (id, project_id, number, origin, author_id, "
            "protocol_revision, snapshot, changed_fields, created_at) VALUES (gen_random_uuid(), "
            ":p, :n, :origin, :author, 1, '{}'::jsonb, CAST(:changed AS text[]), "
            "clock_timestamp() - CAST(:ago AS interval))"
        ),
        {
            "p": str(pid),
            "n": number,
            "origin": "baseline" if number == 1 else "edit",
            "author": None if number == 1 else str(_OTHER),
            "ago": ago,
            "changed": [] if number == 1 else list(changed),
        },
    )


async def _finish(db: AsyncSession, pid: UUID, draft_id: UUID, outcome: str, seen: int = 0) -> bool:
    values: dict[str, Any] = {"outcome": outcome, "seen_version": seen}
    if outcome == "failed":
        values["error_code"] = "TIMEOUT"
    else:
        values["result"] = {
            "values": {"review_title": "T"},
            "skipped": [{"key": "condition_studied", "reason": "too_long"}],
        }
        values["snapshot"] = {"usage": {}}
    if outcome == "done":
        values["filled"] = ["review_title"]
    return await ProtocolDraftRepository(db).finish(pid, draft_id, **values)


async def _read(db: AsyncSession, pid: UUID, user: UUID = _USER) -> ProtocolDraftRead | None:
    return (await service.draft_state(db, pid, user_id=user)).draft


async def _kept(db: AsyncSession, pid: UUID, user: UUID = _USER) -> ProtocolDraftRead | None:
    return (await service.draft_state(db, pid, user_id=user)).kept


async def _ended(db: AsyncSession, pid: UUID, how: str, body: str = "my words") -> UUID:
    """A draft of ``_USER`` that gave back nothing: ``failed``, ``nothing`` or ``expired``."""
    draft_id = await _start(db, pid, body)
    if how == "expired":
        await _expire(db, draft_id)
    else:
        assert await _finish(db, pid, draft_id, how)
    return draft_id


async def _age(db: AsyncSession, draft_id: UUID, ago: timedelta) -> None:
    """Put the draft's deadline ``ago`` in the past."""
    await db.execute(
        text(
            "UPDATE public.protocol_drafts "
            "SET deadline = clock_timestamp() - CAST(:ago AS interval) WHERE id = :id"
        ),
        {"id": str(draft_id), "ago": ago},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "source"), [("a question", "idea"), ("word " * 300, "protocol")], ids=["idea", "long"]
)
async def test_a_start_stores_the_text_the_engine_and_the_prompt(
    db_session: AsyncSession, body: str, source: str
) -> None:
    pid = await make_project(db_session)
    await _add_version(db_session, pid, 1)

    draft_id = await _start(db_session, pid, body)

    [row] = await _rows(db_session, pid)
    assert row["id"] == draft_id
    assert (row["created_by"], row["source"], row["input_text"]) == (_USER, source, body)
    assert row["engine"] == _ENGINE.target.model_dump(mode="json")
    assert row["prompt"] == {
        "name": prompt.NAME,
        "version": prompt.VERSION,
        "system_prompt": prompt.system_prompt(source),  # type: ignore[arg-type]
    }
    assert row["seen_version"] == 1
    assert 300 <= row["queue_seconds"] < 310
    assert (row["claimed_at"], row["finished_at"], row["outcome"]) == (None, None, None)


def test_nul_characters_are_removed_and_blank_or_long_text_is_refused() -> None:
    assert ProtocolDraftStart(text=" \x00a\x00 b\x00 ", request_id=uuid4()).text == "a b"
    longest = ProtocolDraftStart(text=f" \x00{'x' * 60_000}\x00 ", request_id=uuid4())
    assert longest.text == "x" * 60_000
    for refused in ("", "  \x00 \n", "x" * 60_001, _MARKER * 4_000):
        with pytest.raises(ValidationError) as raised:
            ProtocolDraftStart(text=refused, request_id=uuid4())
        assert _MARKER not in str(raised.value)
    with pytest.raises(ValidationError):
        ProtocolDraftStart(text="a", request_id=uuid4(), source="protocol")  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        ProtocolDraftStart(text="a")  # type: ignore[call-arg]


@pytest.mark.asyncio
async def test_a_second_start_is_refused_while_one_runs(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _start(db_session, pid)

    with pytest.raises(AppError) as raised:
        await _start(db_session, pid)

    assert (raised.value.status_code, raised.value.code) == (409, "PROTOCOL_DRAFT_ACTIVE")
    assert len(await _rows(db_session, pid)) == 1


@pytest.mark.asyncio
async def test_two_starts_at_once_leave_one_draft(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
) -> None:
    refused: list[str] = []

    async def first(db: AsyncSession) -> None:
        await _start(db, project_id)

    async def second(db: AsyncSession) -> None:
        try:
            await _start(db, project_id)
        except AppError as error:
            refused.append(error.code)

    await race(session_factory, first, second)

    assert refused == ["PROTOCOL_DRAFT_ACTIVE"]
    async with session_factory() as db:
        assert len(await _rows(db, project_id)) == 1


@pytest.mark.asyncio
async def test_two_identical_posts_at_once_start_one_run(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
) -> None:
    request_id = uuid4()
    started: list[UUID | None] = []

    async def post(db: AsyncSession) -> None:
        started.append(await _ask(db, project_id, request_id))

    await race(session_factory, post, post)

    async with session_factory() as db:
        [row] = await _rows(db, project_id)
    # Both may queue it: the worker takes a draft once.
    assert started == [row["id"], row["id"]]
    assert row["request_id"] == request_id


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["claimed", "done", *_GAVE_NOTHING])
async def test_a_repeated_request_starts_nothing_whatever_came_of_its_draft(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    pid = await make_project(db_session)
    request_id = uuid4()
    draft_id = await _ask(db_session, pid, request_id)
    assert draft_id is not None
    if state == "expired":
        await _expire(db_session, draft_id)
    elif state == "claimed":
        assert await ProtocolDraftRepository(db_session).claim(draft_id, 300) is not None
    else:
        await _finish(db_session, pid, draft_id, state)
    [before] = await _rows(db_session, pid)
    # Its answer needs no queue: nothing is enqueued.
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)

    assert await _ask(db_session, pid, request_id, "another text") is None

    assert await _rows(db_session, pid) == [before]


@pytest.mark.asyncio
async def test_a_repeated_request_queues_the_draft_no_worker_took(db_session: AsyncSession) -> None:
    """Its first message may be lost: the same draft again, not another one."""
    pid = await make_project(db_session)
    request_id = uuid4()
    draft_id = await _ask(db_session, pid, request_id)
    [before] = await _rows(db_session, pid)

    assert await _ask(db_session, pid, request_id, "another text") == draft_id

    assert await _rows(db_session, pid) == [before]


@pytest.mark.asyncio
async def test_the_same_id_of_another_person_or_project_is_another_request(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    request_id = uuid4()
    mine = await _ask(db_session, pid, request_id)
    assert mine is not None

    assert await _ask(db_session, other, request_id) is not None
    with pytest.raises(AppError) as raised:
        await _ask(db_session, pid, request_id, user=_OTHER)
    assert raised.value.code == "PROTOCOL_DRAFT_ACTIVE"
    await _finish(db_session, pid, mine, "done")
    assert await _ask(db_session, pid, request_id, user=_OTHER) is not None


@pytest.mark.asyncio
async def test_the_request_id_is_read_by_its_author_alone(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    first, second = uuid4(), uuid4()
    draft_id = await _ask(db_session, pid, first)
    assert draft_id is not None
    await _finish(db_session, pid, draft_id, "failed")
    await _ask(db_session, pid, second, "their words", _OTHER)

    draft, kept = await _read(db_session, pid), await _kept(db_session, pid)
    theirs = await _read(db_session, pid, _OTHER)

    assert draft is not None and kept is not None and theirs is not None
    assert (draft.request_id, kept.request_id, theirs.request_id) == (None, first, second)


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["done", "failed"])
async def test_the_answer_to_a_start_shows_its_draft_also_when_the_page_moved_on(
    db_session: AsyncSession, outcome: str
) -> None:
    pid = await make_project(db_session)
    request_id = uuid4()
    draft_id = await _ask(db_session, pid, request_id)
    assert draft_id is not None
    await _finish(db_session, pid, draft_id, outcome)
    newer = await _start(db_session, pid, "new words")
    await _add_version(db_session, pid, 1)

    state = await service.draft_state(db_session, pid, user_id=_USER, request_id=request_id)

    assert state.draft is not None and state.draft.id == newer
    assert state.kept is not None
    assert (state.kept.request_id, state.kept.status) == (request_id, outcome)
    assert state.kept.input_text == (None if outcome == "done" else "my words")
    shown_once = await service.draft_state(
        db_session, pid, user_id=_USER, request_id=state.draft.request_id
    )
    assert shown_once.kept is None


@pytest.mark.asyncio
async def test_a_start_after_the_deadline_closes_the_old_one_as_stopped(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    old_id = await _start(db_session, pid, "old")
    await _expire(db_session, old_id)
    await _add_version(db_session, pid, 1)

    new_id = await _start(db_session, pid, "new")

    old, new = await _rows(db_session, pid)
    assert (old["id"], old["outcome"], old["error_code"]) == (old_id, "failed", "STOPPED")
    assert old["finished_at"] is not None and old["seen_version"] == 1
    assert (new["id"], new["outcome"]) == (new_id, None)


@pytest.mark.asyncio
async def test_a_dead_queue_writes_nothing(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)

    with pytest.raises(QueueUnavailableError):
        await _start(db_session, pid)

    assert await _rows(db_session, pid) == []


@pytest.mark.asyncio
async def test_an_expired_draft_reads_as_failed_stopped_before_anything_writes_it(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid, "my words")
    await _expire(db_session, draft_id)
    # A save during the dead run must not take the author's text away: nothing finished it.
    await _add_version(db_session, pid, 1)

    read = await _read(db_session, pid)

    assert read is not None
    assert (read.status, read.error_code, read.input_text) == ("failed", "STOPPED", "my words")
    [row] = await _rows(db_session, pid)
    assert row["outcome"] is None


@pytest.mark.asyncio
async def test_a_field_left_out_says_why_and_a_stored_one_without_a_reason_still_reads(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid, "my words")
    stored = [
        {"key": "condition_studied", "reason": "too_long"},
        {"key": "review_keywords", "reason": "invalid"},
        {"key": "protocol_metadata.country", "reason": "not_in_text"},
        {"key": "review_title"},
    ]
    assert await ProtocolDraftRepository(db_session).finish(
        pid,
        draft_id,
        outcome="nothing",
        seen_version=0,
        result={"values": {}, "skipped": stored},
        snapshot={},
    )

    read = await _read(db_session, pid)

    assert read is not None
    assert read.model_dump(mode="json")["skipped"] == [*stored[:3], {**stored[3], "reason": None}]


@pytest.mark.asyncio
async def test_only_the_author_gets_the_text_back_and_only_after_failed_or_nothing(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    assert await _read(db_session, pid) is None

    for outcome in ("failed", "nothing", "done"):
        draft_id = await _start(db_session, pid, "my words")
        running = await _read(db_session, pid)
        assert running is not None
        assert (running.status, running.mine, running.input_text) == ("running", True, None)

        assert await _finish(db_session, pid, draft_id, outcome)

        mine = await _read(db_session, pid)
        theirs = await _read(db_session, pid, _OTHER)
        assert mine is not None and theirs is not None
        assert (mine.id, mine.status, mine.mine, theirs.mine) == (draft_id, outcome, True, False)
        assert mine.input_text == (None if outcome == "done" else "my words")
        assert theirs.input_text is None

    assert (mine.version, mine.filled) == (0, ["review_title"])
    assert [item.model_dump() for item in mine.skipped] == [
        {"key": "condition_studied", "reason": "too_long"}
    ]
    assert (mine.source, mine.error_code) == ("idea", None)
    name = await db_session.execute(
        text("SELECT full_name FROM public.profiles WHERE id = :id"), {"id": str(_USER)}
    )
    assert theirs.author_name == name.scalar_one()


@pytest.mark.asyncio
async def test_a_finish_counts_once(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)

    assert await _finish(db_session, pid, draft_id, "failed")
    assert not await _finish(db_session, pid, draft_id, "done")

    [row] = await _rows(db_session, pid)
    assert (row["outcome"], row["result"], row["filled"]) == ("failed", None, [])


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["done", "nothing", "failed", "expired"])
async def test_for_everybody_else_an_ended_draft_goes_once_a_newer_version_exists(
    db_session: AsyncSession, outcome: str
) -> None:
    pid = await make_project(db_session)
    await _add_version(db_session, pid, 1)
    draft_id = await _start(db_session, pid, "my words")
    if outcome == "expired":
        await _expire(db_session, draft_id)
    else:
        await _finish(db_session, pid, draft_id, outcome, seen=1)

    read = await _read(db_session, pid, _OTHER)
    assert read is not None and (read.mine, read.input_text) == (False, None)
    assert read.version == (1 if outcome == "done" else None)
    assert await _kept(db_session, pid, _OTHER) is None

    await _add_version(db_session, pid, 2)

    assert await _read(db_session, pid, _OTHER) is None
    assert await _kept(db_session, pid, _OTHER) is None


@pytest.mark.asyncio
async def test_a_done_draft_goes_for_its_author_once_a_newer_version_exists(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)
    await _add_version(db_session, pid, 1)
    await _finish(db_session, pid, draft_id, "done", seen=1)
    read = await _read(db_session, pid)
    assert read is not None and read.version == 1

    await _add_version(db_session, pid, 2)

    assert await _read(db_session, pid) is None
    assert await _kept(db_session, pid) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("how", _GAVE_NOTHING)
async def test_the_author_keeps_the_text_after_newer_versions(
    db_session: AsyncSession, how: str
) -> None:
    pid = await make_project(db_session)
    draft_id = await _ended(db_session, pid, how)
    await _add_version(db_session, pid, 1)
    await _add_version(db_session, pid, 2)

    read = await _read(db_session, pid)

    assert read is not None
    assert (read.id, read.mine, read.input_text) == (draft_id, True, "my words")
    assert read.status == ("nothing" if how == "nothing" else "failed")
    assert await _kept(db_session, pid) is None  # said once


@pytest.mark.asyncio
@pytest.mark.parametrize("how", _GAVE_NOTHING)
async def test_a_colleagues_draft_shows_and_the_authors_text_stays_beside_it(
    db_session: AsyncSession, how: str
) -> None:
    pid = await make_project(db_session)
    mine_id = await _ended(db_session, pid, how)
    theirs_id = await _start(db_session, pid, "their words", _OTHER)

    for outcome in (None, "failed"):
        if outcome:
            await _finish(db_session, pid, theirs_id, outcome)
        draft, kept = await _read(db_session, pid), await _kept(db_session, pid)
        assert draft is not None and kept is not None
        assert (draft.id, draft.mine, draft.input_text) == (theirs_id, False, None)
        assert draft.status == (outcome or "running")
        assert (kept.id, kept.mine, kept.input_text) == (mine_id, True, "my words")
        theirs = await _read(db_session, pid, _OTHER)
        assert theirs is not None and theirs.id == theirs_id
        assert theirs.input_text == ("their words" if outcome else None)
        assert await _kept(db_session, pid, _OTHER) is None

    # Theirs is old news once the protocol moves on; my text is not.
    await _add_version(db_session, pid, 1)
    assert await _read(db_session, pid) is None
    kept = await _kept(db_session, pid)
    assert kept is not None and kept.input_text == "my words"


@pytest.mark.asyncio
async def test_a_done_draft_of_mine_is_not_kept_beside_a_colleagues(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _finish(db_session, pid, await _start(db_session, pid), "done")
    await _start(db_session, pid, "their words", _OTHER)

    assert await _kept(db_session, pid) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("how", _GAVE_NOTHING)
async def test_starting_another_ends_the_keeping_of_the_old_text(
    db_session: AsyncSession, how: str
) -> None:
    pid = await make_project(db_session)
    await _ended(db_session, pid, how)

    new_id = await _start(db_session, pid, "new words")

    read = await _read(db_session, pid)
    assert read is not None and (read.id, read.status, read.input_text) == (new_id, "running", None)
    assert await _kept(db_session, pid) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("ago", "kept"),
    [(timedelta(days=7, minutes=-1), True), (timedelta(days=7, minutes=1), False)],
    ids=["in", "out"],
)
@pytest.mark.parametrize("beside_a_colleagues", [False, True], ids=["alone", "beside"])
@pytest.mark.parametrize("how", _GAVE_NOTHING)
async def test_the_text_is_kept_seven_days_after_the_deadline(
    db_session: AsyncSession, how: str, beside_a_colleagues: bool, ago: timedelta, kept: bool
) -> None:
    pid = await make_project(db_session)
    draft_id = await _ended(db_session, pid, how)
    if beside_a_colleagues:
        await _start(db_session, pid, "their words", _OTHER)
    await _age(db_session, draft_id, ago)

    read = await (_kept if beside_a_colleagues else _read)(db_session, pid)

    assert (read is not None and read.input_text == "my words") is kept
    assert kept or read is None


@pytest.mark.asyncio
async def test_a_poll_loads_the_text_only_when_it_returns_it(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid, "my words")
    statements: list[str] = []
    connection = (await db_session.connection()).sync_connection

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        statements.append(statement)

    async def poll(user: UUID) -> str:
        statements.clear()
        await service.draft_state(db_session, pid, user_id=user)
        return " ".join(statements)

    event.listen(connection, "before_cursor_execute", record)
    try:
        running = await poll(_USER)
        await _finish(db_session, pid, draft_id, "nothing")
        theirs = await poll(_OTHER)
        mine = await poll(_USER)
        asked_id = await _asked(db_session, pid)
        theirs_of_asked = await poll(_OTHER)
        await _choose(db_session, pid, asked_id)
        choosing = await poll(_USER)
    finally:
        event.remove(connection, "before_cursor_execute", record)

    others = running + theirs + theirs_of_asked + choosing
    for unread in (
        "prompt",
        "generation_snapshot",
        "engine",
        "result,",
        "result AS",
        "question,",
        "question AS",
        "question ->",
        "choice,",
        "choice AS",
    ):
        assert f"protocol_drafts.{unread}" not in others + mine, unread
    assert "protocol_drafts.question IS NULL" in running
    assert "protocol_drafts.input_text" not in others
    assert "protocol_drafts.input_text" in mine


@pytest.mark.asyncio
async def test_a_project_that_is_gone_is_not_found(db_session: AsyncSession) -> None:
    with pytest.raises(NotFoundError):
        await _start(db_session, uuid4())


@pytest.mark.parametrize("surrogate", ["\\ud800", "\\udc00"], ids=["high", "low"])
def test_a_lone_surrogate_answers_422_without_the_text(surrogate: str) -> None:
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, request_validation_error_handler)

    @app.post("/draft")
    def start(_body: ProtocolDraftStart) -> None:
        return None

    with capture_logs() as logs:
        answer = TestClient(app).post(
            "/draft",
            content=f'{{"text": "{_MARKER} {surrogate}", "request_id": "{uuid4()}"}}',
            headers={"content-type": "application/json"},
        )

    assert answer.status_code == 422
    assert _MARKER not in answer.text + repr(logs)


@pytest.mark.asyncio
async def test_a_running_draft_stays_visible_after_a_colleague_saves(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _start(db_session, pid)
    await _add_version(db_session, pid, 1)

    read = await _read(db_session, pid)

    assert read is not None and read.status == "running"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "problem"),
    [
        (MissingCredentialError("openai"), "MISSING_API_KEY"),
        (EngineRetiredError("gone"), "ENGINE_RETIRED"),
        (EngineRetiredError("gone", own=True), "OWN_ENGINE_RETIRED"),
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
        (None, None),
    ],
    ids=["key", "retired", "own_retired", "connection", "ready"],
)
async def test_the_state_names_the_engine_problem_of_this_caller(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception | None,
    problem: str | None,
) -> None:
    pid = await make_project(db_session)
    asked: list[tuple[UUID, UUID]] = []

    async def precheck(_db: AsyncSession, **who: UUID) -> DraftEngine:
        asked.append((who["project_id"], who["user_id"]))
        if error is not None:
            raise error
        return _ENGINE

    monkeypatch.setattr(service, "draft_engine", precheck)

    state = await service.draft_state(db_session, pid, user_id=_OTHER)

    assert (state.engine_problem, state.draft) == (problem, None)
    assert asked == [(pid, _OTHER)]


@pytest.mark.asyncio
async def test_another_error_of_the_precheck_is_raised(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)

    async def broken(*_args: Any, **_kwargs: Any) -> DraftEngine:
        raise AppError(code="SOMETHING_ELSE", message="no", status_code=409)

    monkeypatch.setattr(service, "draft_engine", broken)

    with pytest.raises(AppError, match="no"):
        await service.draft_state(db_session, pid, user_id=_USER)


@pytest.mark.asyncio
async def test_closing_an_unqueued_draft_needs_its_project_and_an_unclaimed_row(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    draft_id = await _start(db_session, pid)

    await service.close_unqueued(db_session, other, draft_id)
    assert (await _rows(db_session, pid))[0]["outcome"] is None

    await db_session.execute(
        text("UPDATE public.protocol_drafts SET claimed_at = clock_timestamp() WHERE id = :id"),
        {"id": str(draft_id)},
    )
    await service.close_unqueued(db_session, pid, draft_id)
    assert (await _rows(db_session, pid))[0]["outcome"] is None

    await db_session.execute(
        text("UPDATE public.protocol_drafts SET claimed_at = NULL WHERE id = :id"),
        {"id": str(draft_id)},
    )
    await service.close_unqueued(db_session, pid, draft_id)
    [row] = await _rows(db_session, pid)
    assert (row["outcome"], row["error_code"]) == ("failed", "STOPPED")


@pytest.mark.asyncio
async def test_a_start_that_loses_to_the_index_answers_409(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)
    await _start(db_session, pid)

    async def sees_none(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(ProtocolDraftRepository, "latest", sees_none)

    with pytest.raises(AppError) as raised:
        await _start(db_session, pid)

    assert (raised.value.status_code, raised.value.code) == (409, "PROTOCOL_DRAFT_ACTIVE")


@pytest.mark.asyncio
@pytest.mark.parametrize("break_it", ["check_violation", "statement_error"])
async def test_a_failed_insert_puts_no_text_in_the_log_or_the_answer(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, break_it: str
) -> None:
    pid = await make_project(db_session)
    add = ProtocolDraftRepository.add

    async def broken(self: ProtocolDraftRepository, **values: Any) -> Any:
        if break_it == "check_violation":
            # Postgres puts "Failing row contains (...)" in the error's DETAIL.
            return await add(self, **{**values, "source": "email"})
        raise DBAPIError("INSERT INTO protocol_drafts", values, Exception(f"bad {values}"))

    monkeypatch.setattr(ProtocolDraftRepository, "add", broken)
    request = MagicMock()
    request.state.trace_id = "trace"
    request.url.path = "/draft"

    with capture_logs() as logs:
        with pytest.raises(AppError) as raised:
            await _start(db_session, pid, f"{_MARKER} a private protocol")
        answer = await generic_exception_handler(request, raised.value)

    assert (raised.value.status_code, raised.value.code) == (500, "UNEXPECTED_ERROR")
    assert [entry["event"] for entry in logs] == [
        "protocol_draft_insert_failed",
        "unhandled_exception",
    ]
    assert _MARKER not in repr(logs)
    # ``exc_info=True`` renders this traceback.
    assert _MARKER not in "".join(traceback.format_exception(raised.value))
    assert _MARKER.encode() not in bytes(answer.body)


_CANDIDATES = [
    {
        "question": f"Does walking help adults with {noun}?",
        "review_type": "interventional",
        "choose_if": "whether walking helps",
        "assumes": "That you want to test an action.",
        "condition": noun,
        "keywords": ["walking"],
    }
    for noun in ("stroke", "diabetes")
]
_GONE = "Those questions are no longer there."


async def _asked(
    db: AsyncSession, pid: UUID, user: UUID = _USER, body: str = "a vague idea"
) -> UUID:
    """A draft of ``user`` that ended with two questions to choose from."""
    draft_id = await _ask(db, pid, uuid4(), body, user, kind="ask")
    assert draft_id is not None
    await db.execute(
        text(
            "UPDATE public.protocol_drafts SET claimed_at = clock_timestamp(), "
            "finished_at = clock_timestamp(), outcome = 'asked', "
            "question = CAST(:q AS jsonb) WHERE id = :id"
        ),
        {"id": str(draft_id), "q": json.dumps({"ending": "vague", "candidates": _CANDIDATES})},
    )
    return draft_id


async def _choose(
    db: AsyncSession,
    pid: UUID,
    asked_id: UUID,
    index: int = 0,
    *,
    request_id: UUID | None = None,
    user: UUID = _USER,
    engine: DraftEngine = _ENGINE,
) -> UUID | None:
    return await service.start_draft(
        db,
        pid,
        user_id=user,
        request_id=request_id or uuid4(),
        text=None,
        engine=engine,
        choice=ProtocolDraftChoice(draft_id=asked_id, index=index),
    )


async def _without_choice(db: AsyncSession, draft_id: UUID) -> bool:
    """SQL NULL, not a stored JSON ``null``."""
    return await db.scalar(
        text("SELECT choice IS NULL FROM public.protocol_drafts WHERE id = :id"),
        {"id": str(draft_id)},
    )


@pytest.mark.asyncio
async def test_a_start_that_says_nothing_is_a_draft(db_session: AsyncSession) -> None:
    """The page and the agents of before send neither a kind nor a choice."""
    pid = await make_project(db_session)

    draft_id = await _start(db_session, pid)

    [row] = await _rows(db_session, pid)
    assert row["kind"] == "draft"
    assert await _without_choice(db_session, draft_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("body", ["a question", "word " * 300], ids=["idea", "long"])
async def test_an_ask_keeps_its_kind(db_session: AsyncSession, body: str) -> None:
    pid = await make_project(db_session)

    draft_id = await _ask(db_session, pid, uuid4(), body, kind="ask")

    assert draft_id is not None
    [row] = await _rows(db_session, pid)
    assert row["kind"] == "ask"
    assert await _without_choice(db_session, draft_id)


@pytest.mark.asyncio
async def test_a_choice_reads_the_stored_idea_and_question(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    idea = "word " * 300  # long enough to read as a protocol, but it was asked as an idea
    asked_id = await _asked(db_session, pid, body=idea)
    [before] = await _rows(db_session, pid)

    draft_id = await _choose(db_session, pid, asked_id, 1)

    asked, row = await _rows(db_session, pid)
    assert asked == before
    assert row["id"] == draft_id
    assert (row["kind"], row["source"], row["input_text"]) == ("draft", "idea", idea)
    assert row["choice"] == {
        "draft_id": str(asked_id),
        "index": 1,
        "candidate": _CANDIDATES[1],
    }
    assert row["prompt"]["system_prompt"] == prompt.system_prompt("idea", chosen=True)
    assert row["prompt"]["system_prompt"] != prompt.system_prompt("idea")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case", ["missing", "other_project", "other_manager", "not_asked", "past_the_last"]
)
async def test_a_choice_that_is_not_the_callers_is_not_found(
    db_session: AsyncSession, case: str
) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    asked_id, index = uuid4(), 0
    if case == "other_project":
        asked_id = await _asked(db_session, other)
    elif case == "other_manager":
        asked_id = await _asked(db_session, pid, _OTHER)
    elif case == "not_asked":
        asked_id = await _ended(db_session, pid, "nothing")
    elif case == "past_the_last":
        asked_id, index = await _asked(db_session, pid), 2
    before = await _rows(db_session, pid)

    with pytest.raises(NotFoundError) as raised:
        await _choose(db_session, pid, asked_id, index)

    assert (raised.value.status_code, raised.value.message) == (404, _GONE)
    assert raised.value.details == {"resource": "Questions", "id": None}
    assert await _rows(db_session, pid) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["running", "limit", "no_worker"])
async def test_a_refused_choice_leaves_the_questions(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    engine = _ENGINE
    if why == "running":
        await _start(db_session, pid, "their words", _OTHER)
    elif why == "limit":
        engine = replace(_ENGINE, deployment_key=True)
        monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 1)
        await ProtocolDraftUseRepository(db_session).add(_USER, uuid4(), kind="draft")
    else:
        monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)
    before = await _rows(db_session, pid)

    with pytest.raises((AppError, QueueUnavailableError)) as raised:
        await _choose(db_session, pid, asked_id, engine=engine)

    refusal = getattr(raised.value, "code", type(raised.value).__name__)
    assert (
        refusal
        == {
            "running": "PROTOCOL_DRAFT_ACTIVE",
            "limit": "PROTOCOL_DRAFT_LIMIT",
            "no_worker": "QueueUnavailableError",
        }[why]
    )
    assert await _rows(db_session, pid) == before


@pytest.mark.asyncio
async def test_a_choice_after_a_save_still_starts(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    await _add_version(db_session, pid, 1)

    draft_id = await _choose(db_session, pid, asked_id)

    _, row = await _rows(db_session, pid)
    assert (row["id"], row["outcome"], row["seen_version"]) == (draft_id, None, 1)


@pytest.mark.asyncio
async def test_a_repeated_choice_makes_one_draft_and_one_use(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    engine, request_id = replace(_ENGINE, deployment_key=True), uuid4()
    count = text("SELECT count(*) FROM public.protocol_draft_uses WHERE user_id = :u")
    before = await db_session.scalar(count, {"u": str(_USER)})

    first = await _choose(db_session, pid, asked_id, request_id=request_id, engine=engine)
    again = await _choose(db_session, pid, asked_id, request_id=request_id, engine=engine)
    # A repeat never depends on the choice: its draft answers also when the questions are gone.
    gone = await _choose(db_session, pid, uuid4(), request_id=request_id, engine=engine)

    assert first is not None and (again, gone) == (first, first)
    assert len(await _rows(db_session, pid)) == 2
    assert await db_session.scalar(count, {"u": str(_USER)}) == before + 1


@pytest.mark.asyncio
async def test_two_choices_at_once_make_one_draft(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
) -> None:
    async with session_factory() as db:
        asked_id = await _asked(db, project_id)
        await db.commit()
    refused: list[str] = []

    # Without the project lock the one-open index refuses the second with the same code, but
    # only at its insert: its session is then unable to commit, and ``race`` fails there.
    async def first(db: AsyncSession) -> None:
        await _choose(db, project_id, asked_id, 0)

    async def second(db: AsyncSession) -> None:
        try:
            await _choose(db, project_id, asked_id, 1)
        except AppError as error:
            refused.append(error.code)

    await race(session_factory, first, second)

    assert refused == ["PROTOCOL_DRAFT_ACTIVE"]
    async with session_factory() as db:
        assert [row["kind"] for row in await _rows(db, project_id)] == ["ask", "draft"]


# =================== THE QUESTIONS ON THE STATE READ ===================

_IDEA = "a vague idea"
_DAY = timedelta(days=1)


async def _state(db: AsyncSession, pid: UUID, user: UUID = _USER) -> Any:
    return await service.draft_state(db, pid, user_id=user)


def _offered(asked_id: UUID, version: int) -> dict[str, Any]:
    return {"draft_id": asked_id, "candidates": _CANDIDATES, "version": version}


def _shown(read: ProtocolDraftRead | None) -> tuple[Any, ...]:
    assert read is not None
    ask = None if read.ask is None else read.ask.model_dump()
    return read.status, read.error_code, read.input_text, ask


async def _save_as(db: AsyncSession, pid: UUID, user: UUID, origin: str) -> None:
    """A real save: the writer of ``origin`` changes the title, which cuts a version."""
    agent = {"agent_connection_id": uuid4(), "agent_name": "Agent"} if origin == "agent" else {}

    async def write() -> None:
        project = await ProjectRepository(db).lock_for_update(pid)
        assert project is not None
        await write_project_columns(db, project, columns={"review_title": "Saved"})

    actor = VersionActor(user_id=user, origin=origin, **agent)  # type: ignore[arg-type]
    await versioned_write(db, pid, actor=actor, write=write)


@pytest.mark.asyncio
async def test_the_author_reads_the_questions_until_a_save(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _add_version(db_session, pid, 1)
    asked_id = await _asked(db_session, pid)

    for age in (timedelta(0), 8 * _DAY):
        await _age(db_session, asked_id, age)
        state = await _state(db_session, pid)

        assert state.asks is True
        assert _shown(state.draft) == ("asked", None, _IDEA, _offered(asked_id, 1))
        assert (state.draft.id, state.draft.kind, state.draft.reading) == (asked_id, "ask", False)
        assert state.kept is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("user", "origin"),
    [(_USER, "edit"), (_OTHER, "edit"), (_OTHER, "ai_draft"), (_USER, "agent")],
    ids=["own", "colleague", "colleagues_draft", "agent"],
)
async def test_a_save_ends_them_and_gives_the_idea_back(
    db_session: AsyncSession, user: UUID, origin: str
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    assert await _read(db_session, pid, _OTHER) is None

    await _save_as(db_session, pid, user, origin)

    read = await _read(db_session, pid)
    assert _shown(read) == ("asked", None, _IDEA, None)
    assert read is not None and read.id == asked_id
    assert await _read(db_session, pid, _OTHER) is None
    assert await _kept(db_session, pid, _OTHER) is None


@pytest.mark.asyncio
async def test_a_save_of_the_search_part_keeps_the_questions(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _add_version(db_session, pid, 1)
    asked_id = await _asked(db_session, pid)

    await _add_version(db_session, pid, 2, changed=["protocol_metadata.databases"])

    read = await _read(db_session, pid)
    assert _shown(read) == ("asked", None, _IDEA, _offered(asked_id, 2))

    await _add_version(db_session, pid, 3)

    assert _shown(await _read(db_session, pid)) == ("asked", None, _IDEA, None)


@pytest.mark.asyncio
async def test_a_first_save_of_the_search_part_keeps_the_questions(
    db_session: AsyncSession,
) -> None:
    """The first save writes a baseline, which changed nothing, beside its own version."""
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)

    async def write() -> None:
        project = await ProjectRepository(db_session).lock_for_update(pid)
        assert project is not None
        await write_project_columns(
            db_session, project, columns={"protocol_metadata": {"databases": ["PubMed"]}}
        )

    await versioned_write(db_session, pid, actor=VersionActor(user_id=_USER), write=write)

    read = await _read(db_session, pid)
    assert _shown(read) == ("asked", None, _IDEA, _offered(asked_id, 2))


@pytest.mark.asyncio
async def test_a_restore_ends_them_and_gives_the_idea_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save_as(db_session, pid, _USER, "edit")  # versions 1 (baseline) and 2
    asked_id = await _asked(db_session, pid)
    offered = await _read(db_session, pid)
    assert offered is not None and offered.ask is not None
    base = (await read_protocol(db_session, pid, can_edit=True)).base_version

    await restore_version(db_session, pid, number=1, user_id=_OTHER, base_version=base)

    newest = text(
        "SELECT origin FROM public.protocol_versions WHERE project_id = :p "
        "ORDER BY number DESC LIMIT 1"
    )
    assert await db_session.scalar(newest, {"p": str(pid)}) == "restore"
    read = await _read(db_session, pid)
    assert _shown(read) == ("asked", None, _IDEA, None)
    assert read is not None and read.id == asked_id
    assert await _read(db_session, pid, _OTHER) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("saved", "kept"), [(6 * _DAY, True), (8 * _DAY, False)], ids=["6_days", "8_days"]
)
@pytest.mark.parametrize("beside_a_colleagues", [False, True], ids=["alone", "beside"])
async def test_the_seven_days_begin_at_the_save(
    db_session: AsyncSession, saved: timedelta, kept: bool, beside_a_colleagues: bool
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    if beside_a_colleagues:
        await _start(db_session, pid, "their words", _OTHER)
    await _age(db_session, asked_id, 30 * _DAY)
    await _add_version(db_session, pid, 1, ago=saved)
    await _add_version(db_session, pid, 2, ago=saved)

    for later_save in (False, True):
        if later_save:  # moves nothing: the days count from the first
            await _add_version(db_session, pid, 3)

        read = await (_kept if beside_a_colleagues else _read)(db_session, pid)

        if kept:
            assert _shown(read) == ("asked", None, _IDEA, None)
        else:
            assert read is None


@pytest.mark.asyncio
async def test_the_seven_days_do_not_begin_at_a_save_of_the_search_part(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    await _age(db_session, asked_id, 30 * _DAY)
    await _add_version(db_session, pid, 1, ago=8 * _DAY)
    await _add_version(db_session, pid, 2, ago=8 * _DAY, changed=["protocol_metadata.databases"])
    await _add_version(db_session, pid, 3)

    assert _shown(await _read(db_session, pid)) == ("asked", None, _IDEA, None)


@pytest.mark.asyncio
async def test_the_answer_to_a_repeated_ask_follows_the_same_rules(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    request_id = uuid4()
    asked_id = await _asked(db_session, pid)
    await db_session.execute(
        text("UPDATE public.protocol_drafts SET request_id = :r WHERE id = :id"),
        {"r": str(request_id), "id": str(asked_id)},
    )
    await _add_version(db_session, pid, 1, ago=8 * _DAY)
    await _add_version(db_session, pid, 2, ago=8 * _DAY)

    state = await service.draft_state(db_session, pid, user_id=_USER, request_id=request_id)

    assert state.draft is None
    assert _shown(state.kept) == ("asked", None, None, None)


@pytest.mark.asyncio
async def test_a_new_start_of_the_author_ends_them(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _asked(db_session, pid)

    new_id = await _start(db_session, pid, "new words")

    for outcome in (None, "failed"):
        if outcome:
            await _finish(db_session, pid, new_id, outcome)
        state = await _state(db_session, pid)
        assert state.draft is not None and state.draft.id == new_id
        assert (state.draft.ask, state.kept) == (None, None)


async def _end(db: AsyncSession, pid: UUID, draft_id: UUID, outcome: str) -> None:
    """``failed``, ``nothing``, or ``expired`` in the queue."""
    if outcome == "expired":
        await _expire(db, draft_id)
    else:
        assert await _finish(db, pid, draft_id, outcome)


_ENDINGS = {
    "failed": ("failed", "TIMEOUT"),
    "nothing": ("nothing", None),
    "expired": ("failed", "STOPPED"),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("beside_a_colleagues", [False, True], ids=["latest", "kept"])
@pytest.mark.parametrize("outcome", _GAVE_NOTHING)
async def test_a_failed_choice_brings_them_back(
    db_session: AsyncSession, outcome: str, beside_a_colleagues: bool
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    uses = text(
        "SELECT count(*) FROM public.protocol_draft_uses WHERE user_id = :u AND kind = 'question'"
    )
    questions = await db_session.scalar(uses, {"u": str(_USER)})
    engine = replace(_ENGINE, deployment_key=True)
    draft_id = await _choose(db_session, pid, asked_id, engine=engine)
    assert draft_id is not None
    running = await _state(db_session, pid)
    assert _shown(running.draft) == ("running", None, None, None)
    assert (running.draft.reading, running.kept) == (False, None)

    await _end(db_session, pid, draft_id, outcome)
    if beside_a_colleagues:
        await _start(db_session, pid, "their words", _OTHER)

    for age in (timedelta(0), 8 * _DAY):
        await _age(db_session, draft_id, age)
        read = await (_kept if beside_a_colleagues else _read)(db_session, pid)

        assert _shown(read) == (*_ENDINGS[outcome], _IDEA, _offered(asked_id, 0))
        assert read is not None and (read.id, read.kind) == (draft_id, "draft")
    assert await db_session.scalar(uses, {"u": str(_USER)}) == questions


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("saved", "deadline", "kept"),
    [
        (timedelta(0), 8 * _DAY, True),
        (8 * _DAY, _DAY, True),
        (8 * _DAY, 8 * _DAY, False),
    ],
    ids=["the_save_is_later", "the_deadline_is_later", "both_over"],
)
@pytest.mark.parametrize("outcome", _GAVE_NOTHING)
async def test_a_failed_choice_after_a_save_gives_the_idea_only(
    db_session: AsyncSession,
    outcome: str,
    saved: timedelta,
    deadline: timedelta,
    kept: bool,
) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    draft_id = await _choose(db_session, pid, asked_id)
    assert draft_id is not None
    await _end(db_session, pid, draft_id, outcome)
    await _age(db_session, draft_id, deadline)
    await _add_version(db_session, pid, 1, ago=saved)
    await _add_version(db_session, pid, 2, ago=saved)

    read = await _read(db_session, pid)

    if kept:
        assert _shown(read) == (*_ENDINGS[outcome], _IDEA, None)
    else:
        assert read is None


@pytest.mark.asyncio
async def test_mine_wait_beside_a_colleagues_failed_draft(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    asked_id = await _asked(db_session, pid)
    theirs_id = await _start(db_session, pid, "their words", _OTHER)

    for outcome in (None, "failed"):
        if outcome:
            await _finish(db_session, pid, theirs_id, outcome)
        mine, theirs = await _state(db_session, pid), await _state(db_session, pid, _OTHER)

        assert mine.draft is not None and mine.kept is not None
        assert (mine.draft.id, mine.draft.ask, mine.draft.input_text) == (theirs_id, None, None)
        assert _shown(mine.kept) == ("asked", None, _IDEA, _offered(asked_id, 0))
        assert theirs.draft is not None and (theirs.draft.id, theirs.kept) == (theirs_id, None)


@pytest.mark.asyncio
async def test_reading_is_over_when_the_question_is(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _ask(db_session, pid, uuid4(), _IDEA, kind="ask")
    assert draft_id is not None

    mine, theirs = await _read(db_session, pid), await _read(db_session, pid, _OTHER)
    assert mine is not None and theirs is not None
    assert (mine.status, mine.kind, mine.reading) == ("running", "ask", True)
    assert (theirs.status, theirs.kind, theirs.reading) == ("running", "ask", False)

    assert await ProtocolDraftRepository(db_session).keep_question(
        pid, draft_id, {"ending": "clear"}
    )

    read = await _read(db_session, pid)
    assert read is not None and (read.status, read.reading) == ("running", False)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["draft", "long_text", "expired"])
async def test_nothing_else_is_reading(db_session: AsyncSession, case: str) -> None:
    pid = await make_project(db_session)
    kind = "draft" if case == "draft" else "ask"
    body = "word " * 300 if case == "long_text" else _IDEA
    draft_id = await _ask(db_session, pid, uuid4(), body, kind=kind)
    assert draft_id is not None
    if case == "expired":
        await _expire(db_session, draft_id)

    read = await _read(db_session, pid)

    assert read is not None and (read.kind, read.reading) == (kind, False)


async def _uses_of(db: AsyncSession, user: UUID = _USER) -> int:
    count = text("SELECT count(*) FROM public.protocol_draft_uses WHERE user_id = :u")
    return int(await db.scalar(count, {"u": str(user)}))


async def _save_question(db: AsyncSession, pid: UUID) -> None:
    project = await ProjectRepository(db).get_fresh(pid)
    assert project is not None
    metadata = {**project.protocol_metadata, "review_question": "Another question?"}

    async def write() -> None:
        locked = await ProjectRepository(db).lock_for_update(pid)
        assert locked is not None
        await write_project_columns(db, locked, columns={"protocol_metadata": metadata})

    await versioned_write(db, pid, actor=VersionActor(user_id=_USER), write=write)


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["text", "choice"])
async def test_a_start_that_names_the_draft_may_replace(db_session: AsyncSession, how: str) -> None:
    pid = await make_project(db_session)
    before = await drafted(db_session, pid)

    if how == "text":
        draft_id = await _ask(db_session, pid, uuid4(), "my own words", again=before)
    else:
        # Questions asked since: they write nothing, so the offer stands.
        asked_id = await _asked(db_session, pid)
        draft_id = await service.start_draft(
            db_session,
            pid,
            user_id=_USER,
            request_id=uuid4(),
            text=None,
            engine=_ENGINE,
            choice=ProtocolDraftChoice(draft_id=asked_id, index=1),
            again=before,
        )

    rows = await _rows(db_session, pid)
    assert (rows[-1]["id"], rows[-1]["may_replace"], rows[-1]["kind"]) == (draft_id, True, "draft")


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["text", "choice", "ask"])
async def test_any_other_start_may_not(db_session: AsyncSession, how: str) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)

    if how == "choice":
        draft_id = await _choose(db_session, pid, await _asked(db_session, pid))
    else:
        kind = "ask" if how == "ask" else "draft"
        draft_id = await _ask(db_session, pid, uuid4(), "my own words", kind=kind)

    rows = await _rows(db_session, pid)
    assert (rows[-1]["id"], rows[-1]["may_replace"]) == (draft_id, False)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["draft", "suggest"])
@pytest.mark.parametrize(
    "code", ["DRAFTED_AGAIN", "QUESTION_CHANGED", "SCREENING_BEGUN", "PROTOCOL_FINAL"]
)
async def test_a_refused_start_stores_nothing_and_takes_no_use(
    db_session: AsyncSession, code: str, kind: str
) -> None:
    pid = await make_project(db_session)
    before = await drafted(db_session, pid)
    named = before
    if code == "DRAFTED_AGAIN":
        named = uuid4()
    elif code == "QUESTION_CHANGED":
        await _save_question(db_session, pid)
    elif code == "SCREENING_BEGUN":
        await set_policy(db_session, pid, title_abstract="one_person")
    else:
        await marked(db_session, pid)
    rows, uses = len(await _rows(db_session, pid)), await _uses_of(db_session)

    with pytest.raises(AppError) as refused:
        await service.start_draft(
            db_session,
            pid,
            user_id=_USER,
            request_id=uuid4(),
            text="my own words",
            engine=replace(_ENGINE, deployment_key=True),
            kind=kind,
            again=named,
        )

    error = refused.value
    assert (error.code, error.status_code, error.details) == (code, 409, None)
    assert (len(await _rows(db_session, pid)), await _uses_of(db_session)) == (rows, uses)
    if code == "PROTOCOL_FINAL":
        assert error.message == "The protocol is marked as final."


@pytest.mark.asyncio
async def test_an_ordinary_draft_still_fills_empty_fields_when_final(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid, reply={"review_title": "Mine"})
    await marked(db_session, pid)

    draft_id = await started(db_session, pid, again=None)
    await ran(db_session, draft_id, RecordedLlm(draft=REPLY))

    page = await read_protocol(db_session, pid, can_edit=True)
    assert (page.document.review_title, page.document.condition_studied) == ("Mine", "Stroke")
    assert page.marks is not None and page.marks.final is not None
    assert "condition_studied" in page.marks.final.changed


@pytest.mark.asyncio
async def test_the_offer_is_looked_at_before_the_choice(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)

    with pytest.raises(AppError) as refused:
        await service.start_draft(
            db_session,
            pid,
            user_id=_USER,
            request_id=uuid4(),
            text=None,
            engine=_ENGINE,
            choice=ProtocolDraftChoice(draft_id=uuid4(), index=0),
            again=uuid4(),
        )

    assert refused.value.code == "DRAFTED_AGAIN"


@pytest.mark.asyncio
async def test_the_same_request_again_answers_even_when_the_offer_is_gone(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    before, request_id = await drafted(db_session, pid), uuid4()
    draft_id = await _ask(db_session, pid, request_id, "my own words", again=before)
    await set_policy(db_session, pid, title_abstract="one_person")

    assert await _ask(db_session, pid, request_id, "my own words", again=before) == draft_id


@pytest.mark.asyncio
async def test_an_older_draft_named_by_a_second_tab_is_refused(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    first = await drafted(db_session, pid)
    await _clear_title(db_session, pid)  # so the second draft has something to write
    second = await drafted(db_session, pid)
    assert second != first

    with pytest.raises(AppError) as refused:
        await _ask(db_session, pid, uuid4(), "my own words", again=first)

    assert refused.value.code == "DRAFTED_AGAIN"
    assert await _ask(db_session, pid, uuid4(), "my own words", again=second) is not None


async def _clear_title(db: AsyncSession, pid: UUID) -> None:
    async def write() -> None:
        project = await ProjectRepository(db).lock_for_update(pid)
        assert project is not None
        await write_project_columns(db, project, columns={"review_title": ""})

    await versioned_write(db, pid, actor=VersionActor(user_id=_USER), write=write)


@pytest.mark.asyncio
async def test_a_suggestion_is_stored_with_no_system_prompt_and_repeats_as_one(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    before, request_id = await drafted(db_session, pid), uuid4()

    async def suggest() -> UUID | None:
        return await _ask(db_session, pid, request_id, "my own words", kind="suggest", again=before)

    draft_id = await suggest()

    assert await suggest() == draft_id
    row = (await _rows(db_session, pid))[-1]
    assert (row["id"], row["kind"], row["choice"]) == (draft_id, "suggest", None)
    assert row["prompt"] == {
        "name": question_prompt.NAME,
        "version": question_prompt.SUGGEST_VERSION,
    }
