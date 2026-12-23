"""Starting an AI protocol draft, reading its state and closing one that was never queued."""

from __future__ import annotations

import traceback
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.core.error_handler import AppError, generic_exception_handler
from app.llm.prompts import protocol_draft as prompt
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import ProtocolDraftRead, ProtocolDraftStart
from app.services import protocol_draft_service as service
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError
from tests.integration.conftest import SEED
from tests.integration.helpers.committed_project import (  # noqa: F401 - fixtures
    project_id,
    race,
    session_factory,
)
from tests.integration.helpers.shared_fixtures import make_project

_ENGINE = LlmTarget(provider="openai", model="gpt-test")
_USER = SEED.primary_profile
_OTHER = SEED.reviewer_profile
_MARKER = "PASTED-MARKER-7f3a"


@pytest.fixture(autouse=True)
def _ready(monkeypatch: pytest.MonkeyPatch) -> None:
    """The queue answers and the engine is ready, unless a test says otherwise."""
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)

    async def ready(*_args: Any, **_kwargs: Any) -> LlmTarget:
        return _ENGINE

    monkeypatch.setattr(service, "assert_engine_ready", ready)


async def _start(db: AsyncSession, pid: UUID, body: str = "Does X help adults with Y?") -> UUID:
    return await service.start_draft(db, pid, user_id=_USER, text=body, engine=_ENGINE)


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


async def _add_version(db: AsyncSession, pid: UUID, number: int) -> None:
    """A colleague's save, as far as a draft sees one: a newer version number."""
    await db.execute(
        text(
            "INSERT INTO public.protocol_versions (id, project_id, number, origin, author_id, "
            "protocol_revision, snapshot, changed_fields) VALUES (gen_random_uuid(), :p, :n, "
            ":origin, :author, 1, '{}'::jsonb, '{}')"
        ),
        {
            "p": str(pid),
            "n": number,
            "origin": "baseline" if number == 1 else "edit",
            "author": None if number == 1 else str(_OTHER),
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
    assert row["engine"] == _ENGINE.model_dump(mode="json")
    assert row["prompt"] == {
        "name": prompt.NAME,
        "version": prompt.VERSION,
        "system_prompt": prompt.system_prompt(source),  # type: ignore[arg-type]
    }
    assert row["seen_version"] == 1
    assert 300 <= row["queue_seconds"] < 310
    assert (row["claimed_at"], row["finished_at"], row["outcome"]) == (None, None, None)


def test_nul_characters_are_removed_and_blank_or_long_text_is_refused() -> None:
    assert ProtocolDraftStart(text=" \x00a\x00 b\x00 ").text == "a b"
    assert ProtocolDraftStart(text=f" \x00{'x' * 60_000}\x00 ").text == "x" * 60_000
    for refused in ("", "  \x00 \n", "x" * 60_001, _MARKER * 4_000):
        with pytest.raises(ValidationError) as raised:
            ProtocolDraftStart(text=refused)
        assert _MARKER not in str(raised.value)
    with pytest.raises(ValidationError):
        ProtocolDraftStart.model_validate({"text": "a", "source": "protocol"})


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
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)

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

    assert (mine.version, mine.filled, mine.skipped) == (0, ["review_title"], ["condition_studied"])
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
@pytest.mark.parametrize("outcome", ["done", "nothing", "failed"])
async def test_a_finished_draft_goes_once_a_newer_version_exists(
    db_session: AsyncSession, outcome: str
) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)
    await _add_version(db_session, pid, 1)
    await _finish(db_session, pid, draft_id, outcome, seen=1)

    read = await _read(db_session, pid)
    assert read is not None and read.version == (1 if outcome == "done" else None)

    await _add_version(db_session, pid, 2)

    assert await _read(db_session, pid) is None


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
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
        (None, None),
    ],
    ids=["key", "retired", "connection", "ready"],
)
async def test_the_state_names_the_engine_problem_of_this_caller(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception | None,
    problem: str | None,
) -> None:
    pid = await make_project(db_session)
    asked: list[tuple[UUID, UUID]] = []

    async def precheck(_db: AsyncSession, **who: UUID) -> LlmTarget:
        asked.append((who["project_id"], who["user_id"]))
        if error is not None:
            raise error
        return _ENGINE

    monkeypatch.setattr(service, "assert_engine_ready", precheck)

    state = await service.draft_state(db_session, pid, user_id=_OTHER)

    assert (state.engine_problem, state.draft) == (problem, None)
    assert asked == [(pid, _OTHER)]


@pytest.mark.asyncio
async def test_another_error_of_the_precheck_is_raised(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)

    async def broken(*_args: Any, **_kwargs: Any) -> LlmTarget:
        raise AppError(code="SOMETHING_ELSE", message="no", status_code=409)

    monkeypatch.setattr(service, "assert_engine_ready", broken)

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

    async def sees_none(*_args: Any) -> None:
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
