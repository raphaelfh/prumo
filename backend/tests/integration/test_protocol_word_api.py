"""GET /api/v1/projects/{id}/protocol/word: the saved protocol as a Word file."""

from __future__ import annotations

import asyncio
import io
import logging
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import docx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response
from logfire.testing import CaptureLogfire
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.core.deps import get_db
from app.core.error_handler import AppError
from app.core.security import TokenPayload, get_current_user
from app.llm.observability import instrument_api
from app.main import app, create_app
from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.schemas.project_details import ProjectDetailsExpected as E
from app.schemas.project_details import ProjectDetailsFields as F
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.services.exports.protocol.docx_file import render
from app.services.project_details_service import update_details
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_page_service import live_state
from app.services.protocol_version_service import VersionActor, versioned_write
from app.services.protocol_word_service import WordFile, protocol_word
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

client_as_outsider = engine_setup.client_as_outsider
session_factory = committed_project.session_factory
project_id = committed_project.project_id

_URL = "/api/v1/projects/{pid}/protocol/word"
_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_PERSON = VersionActor(user_id=SEED.primary_profile)
_NOW = datetime(2027, 1, 10, tzinfo=UTC)


async def _get(db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile) -> Response:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.get(_URL.format(pid=pid))
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _set_title(db: AsyncSession, pid: UUID, old: str | None, new: str) -> None:
    await versioned_write(
        db,
        pid,
        actor=_PERSON,
        write=lambda: update_details(
            db, project_id=pid, fields=F(review_title=new), expected=E(review_title=old)
        ),
    )


def _paragraphs(body: bytes) -> list[str]:
    return [p.text for p in docx.Document(io.BytesIO(body)).paragraphs]


def _of(word: WordFile) -> list[str]:
    return _paragraphs(render(word.title, word.blocks, now=_NOW))


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["manager", "reviewer", "viewer", "consensus"])
async def test_every_member_downloads(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "Old title")
    version = (await ProtocolVersionRepository(db_session).latest(pid)).number
    profile = SEED.primary_profile if role == "manager" else await add_member(db_session, pid, role)

    response = await _get(db_session, pid, profile)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == _DOCX
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-disposition"] == (
        f'attachment; filename="protocol-v{version}.docx"'
    )
    assert _paragraphs(response.content)[0] == "Old title"


@pytest.mark.asyncio
async def test_the_file_holds_the_saved_state(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First title")
    first = await _get(db_session, pid)
    await _set_title(db_session, pid, "First title", "Second title")
    second = await _get(db_session, pid)

    assert _paragraphs(first.content)[0] == "First title"
    assert _paragraphs(second.content)[0] == "Second title"
    assert first.headers["content-disposition"] != second.headers["content-disposition"]


@pytest.mark.asyncio
async def test_an_outsider_and_a_missing_project_are_one_answer(
    db_session: AsyncSession, client_as_outsider: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "Secret")

    real = await client_as_outsider.get(_URL.format(pid=pid))
    missing = await client_as_outsider.get(_URL.format(pid=uuid4()))

    assert real.status_code == missing.status_code == 403
    assert real.json()["error"] == missing.json()["error"]
    assert "content-disposition" not in real.headers
    app.dependency_overrides.clear()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anonymous:
        assert (await anonymous.get(_URL.format(pid=pid))).status_code == 401


@pytest.mark.asyncio
async def test_an_empty_protocol_is_refused(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    response = await _get(db_session, pid)

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (
        "PROTOCOL_EMPTY",
        "The protocol has no text yet.",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("what", ["save", "mark"])
async def test_a_save_or_a_mark_during_the_read_waits(
    what: str,
    session_factory: async_sessionmaker[AsyncSession],
    project_id: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO public.project_members (id, project_id, user_id, role) "
                "VALUES (gen_random_uuid(), :pid, :uid, 'manager')"
            ),
            {"pid": str(project_id), "uid": str(SEED.primary_profile)},
        )
        await _set_title(db, project_id, None, "Old title")
        await db.commit()
        base = (await live_state(db, project_id)).base_version

    async def write() -> None:
        async with session_factory() as other:
            if what == "save":
                await _set_title(other, project_id, "Old title", "New title")
            else:
                await mark_protocol(
                    other,
                    project_id,
                    author_id=SEED.primary_profile,
                    body=ProtocolMarkRequest(kind="final", base_version=base, last_mark=None),
                )
            await other.commit()

    started: list[asyncio.Task[None]] = []
    facts = ProtocolVersionRepository.facts

    async def facts_then_write(self: ProtocolVersionRepository, pid: UUID):
        history = await facts(self, pid)
        if not started:
            started.append(asyncio.create_task(write()))
            await asyncio.wait(started, timeout=0.5)
            assert not started[0].done(), "the write did not wait for the read"
        return history

    monkeypatch.setattr(ProtocolVersionRepository, "facts", facts_then_write)
    async with session_factory() as db:
        before = await protocol_word(db, project_id, now=_NOW)
        await db.commit()
    await asyncio.wait_for(started[0], timeout=10)
    async with session_factory() as db:
        after = await protocol_word(db, project_id, now=_NOW)

    old, new = _of(before), _of(after)
    assert before.version == base
    assert old[0] == "Old title"
    assert old[1].startswith(f"Draft, version {base}, saved on ")
    assert "outside prumo" not in old[1]
    if what == "save":
        assert new[0] == "New title"
        assert after.version == base + 1
    else:
        assert new[1].startswith("Final since ")


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["filled", "empty"])
async def test_the_service_itself(state: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    if state == "empty":
        with pytest.raises(AppError) as refused:
            await protocol_word(db_session, pid, now=_NOW)
        assert (refused.value.status_code, refused.value.code) == (409, "PROTOCOL_EMPTY")
        return
    await _set_title(db_session, pid, None, "A title")

    word = await protocol_word(db_session, pid, now=_NOW)

    assert word.title == "A title"
    assert word.filename == f"protocol-v{word.version}.docx"
    assert _of(word)[0] == "A title"


def _date_the_marks(monkeypatch: pytest.MonkeyPatch, *days: int) -> None:
    """Give each new mark a day of December 2026: one transaction has one ``now()``."""
    add, coming = ProtocolMarkRepository.add, iter(days)

    async def dated(self: ProtocolMarkRepository, mark: ProtocolMark) -> None:
        mark.created_at = datetime(2026, 12, next(coming), 12, tzinfo=UTC)
        await add(self, mark)

    monkeypatch.setattr(ProtocolMarkRepository, "add", dated)


async def _mark(db: AsyncSession, pid: UUID, kind: str, last: int | None) -> int:
    """Mark the live text; the version it is at."""
    base = (await live_state(db, pid)).base_version
    body = ProtocolMarkRequest(kind=kind, base_version=base, last_mark=last)
    await mark_protocol(db, pid, author_id=SEED.primary_profile, body=body)
    return base


@pytest.mark.asyncio
async def test_the_status_of_an_amended_protocol(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _date_the_marks(monkeypatch, 1, 5)
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First")
    final = await _mark(db_session, pid, "final", None)
    await _set_title(db_session, pid, "First", "Second")
    amended = await _mark(db_session, pid, "amendment", 1)
    await _set_title(db_session, pid, "Second", "Third")

    word = await protocol_word(db_session, pid, now=_NOW)

    assert final != amended
    assert _of(word)[1] == (
        f"Final since 1 December 2026 (version {final}). "
        f"Amendment 1 on 5 December 2026 (version {amended}). "
        "Changed since then and not recorded as an amendment: Title."
    )


@pytest.mark.asyncio
async def test_the_status_of_a_protocol_marked_again_after_a_withdrawal(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _date_the_marks(monkeypatch, 1, 2, 3)
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First")
    first = await _mark(db_session, pid, "final", None)
    await _mark(db_session, pid, "withdrawn", 1)
    await _set_title(db_session, pid, "First", "Second")
    again = await _mark(db_session, pid, "final", 2)

    word = await protocol_word(db_session, pid, now=_NOW)

    assert first != again
    assert _of(word)[1] == f"Final since 3 December 2026 (version {again})."


@pytest.mark.asyncio
async def test_text_with_no_saved_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Stored' WHERE id = :pid"),
        {"pid": str(pid)},
    )

    word = await protocol_word(db_session, pid, now=_NOW)

    assert (word.filename, word.version) == ("protocol.docx", None)
    assert _of(word)[:2] == ["Stored", "Draft with no saved version. Not marked as final."]


_MARKER = "zz-word-marker"


@pytest_asyncio.fixture
async def traced(
    db_session: AsyncSession, capfire: CaptureLogfire
) -> AsyncGenerator[AsyncClient, None]:
    """The real app with the request tracing its lifespan installs, on the test database."""
    del capfire  # requested first: the tracing below must report to it
    real = create_app()
    real.dependency_overrides[get_db] = lambda: db_session
    real.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(SEED.primary_profile), email="t@example.com", role="authenticated", aal="aal1"
    )
    with instrument_api(real):
        transport = ASGITransport(app=real, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.mark.asyncio
async def test_the_trace_of_a_download_holds_none_of_the_text(
    traced: AsyncClient,
    db_session: AsyncSession,
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET name = :n, review_title = :m, "
            "eligibility_criteria = jsonb_build_object('inclusion', jsonb_build_array(:m ::text)) "
            "WHERE id = :pid"
        ),
        {"n": _MARKER, "m": _MARKER, "pid": str(pid)},
    )
    caplog.set_level(logging.DEBUG)

    with capture_logs() as logs:
        response = await traced.get(_URL.format(pid=pid))

    assert response.status_code == 200, response.text
    assert _MARKER in _paragraphs(response.content)[0]
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text + repr(response.headers)
