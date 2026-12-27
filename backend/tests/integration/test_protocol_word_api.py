"""GET /api/v1/projects/{id}/protocol/word: the saved protocol as a Word file."""

from __future__ import annotations

import asyncio
import io
import logging
import zipfile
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
from app.repositories.protocol_draft_repository import ProtocolDraftRepository, WrittenBy
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.project_details import ProjectDetailsExpected as E
from app.schemas.project_details import ProjectDetailsFields as F
from app.schemas.protocol import ProtocolFieldsWrite, ProtocolSearchSave
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.services.exports.protocol.docx_file import render
from app.services.project_details_service import update_details
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_page_service import (
    live_state,
    read_protocol,
    restore_version,
    save_protocol,
)
from app.services.protocol_version_service import VersionActor, versioned_write
from app.services.protocol_word_service import WordFile, protocol_word
from app.services.search.protocol_save import save_to_protocol
from app.services.search.strategy import save_strategy
from app.worker import queue_health
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.protocol_drafted import PASTED, REPLY, drafted, ran, started
from tests.integration.helpers.protocol_search import freeze, set_text
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_strategy import document, text_mode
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


async def _mark(
    db: AsyncSession, pid: UUID, kind: str, last: int | None, reason: str | None = None
) -> int:
    """Mark the live text; the version it is at."""
    base = (await live_state(db, pid)).base_version
    body = ProtocolMarkRequest(kind=kind, base_version=base, last_mark=last, reason=reason)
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


async def _write_as(db: AsyncSession, pid: UUID, actor: VersionActor, **fields: str) -> None:
    """Fields written one by one over what is stored, as ``actor``."""
    stored = (await live_state(db, pid)).snapshot
    await versioned_write(
        db,
        pid,
        actor=actor,
        write=lambda: update_details(
            db,
            project_id=pid,
            fields=F(**fields),
            expected=E(**{key: stored[key] for key in fields}),
        ),
    )


async def _day(db: AsyncSession, pid: UUID, number: int) -> str:
    """The UTC date of version ``number``, as the file writes it."""
    version = next(v for v in await versions_of(db, pid) if v["number"] == number)
    created = version["created_at"].astimezone(UTC)
    return f"{created.day} {created:%B %Y}"


def _how(paragraphs: list[str]) -> list[str]:
    start = paragraphs.index("How this text was drafted")
    return paragraphs[start + 1 : paragraphs.index("Amendments")]


async def _download(db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile) -> bytes:
    response = await _get(db, pid, profile)
    assert response.status_code == 200, response.text
    return response.content


_FILLED = "Review question; Review type; Condition; Population: Include"


@pytest.mark.asyncio
async def test_drafted_then_edited_through_the_real_writes(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)  # version 1 is the baseline, 2 the draft
    await _write_as(db_session, pid, _PERSON, review_title="A person's title")  # 3
    agent = VersionActor(
        user_id=SEED.primary_profile,
        origin="agent",
        agent_connection_id=uuid4(),
        agent_name="zz-agent-name",
    )
    await _write_as(db_session, pid, agent, condition_studied="The agent's condition")  # 4
    await _write_as(db_session, pid, _PERSON, condition_studied="A person's condition")  # 5
    base = (await read_protocol(db_session, pid, can_edit=True)).base_version
    await restore_version(  # 6: the agent's condition again
        db_session, pid, number=4, user_id=SEED.primary_profile, base_version=base
    )
    day = await _day(db_session, pid, 2)

    body = await _download(db_session, pid)

    assert _how(_paragraphs(body)) == [
        "Drafted by AI:",
        f"gpt-test, {day}, version 2: Review question; Review type; Population: Include",
        "a connected agent, whose model is not recorded, "
        f"{await _day(db_session, pid, 4)}, version 4: Condition",
        "Drafted by AI, then edited by a person:",
        f"gpt-test, {day}, version 2: Title",
    ]
    assert "zz-agent-name" not in _xml(body)


def _xml(body: bytes) -> str:
    """Everything the file holds, its properties and comments too."""
    with zipfile.ZipFile(io.BytesIO(body)) as parts:
        return "".join(parts.read(name).decode("utf-8", "replace") for name in parts.namelist())


@pytest.mark.asyncio
async def test_a_redraw_names_its_own_model(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid, model="first-model")  # 2
    redrawn = {**REPLY, "review_title": "Gait after stroke: a systematic review"}
    redraw = await started(db_session, pid, again=basis, model="second-model")
    await ran(db_session, redraw, RecordedLlm(draft=redrawn))  # 3
    # A draft that failed ended at version 3 too, and wrote none of it.
    failed = await started(db_session, pid, again=redraw, model="failed-model")

    async def broken(**_kwargs: object) -> None:
        raise RuntimeError("the provider failed")

    await ran(db_session, failed, broken)
    stored = await db_session.execute(
        text("SELECT outcome, seen_version FROM public.protocol_drafts WHERE id = :id"),
        {"id": str(failed)},
    )
    assert tuple(stored.one()) == ("failed", 3)

    written = await ProtocolDraftRepository(db_session).written_by(pid)
    body = await _download(db_session, pid)

    assert sorted(written, key=lambda w: w.version) == [
        WrittenBy(version=2, model="first-model", source="idea"),
        WrittenBy(version=3, model="second-model", source="idea"),
    ]
    assert _how(_paragraphs(body))[:3] == [
        "Drafted by AI:",
        f"first-model, {await _day(db_session, pid, 2)}, version 2: {_FILLED}",
        f"second-model, {await _day(db_session, pid, 3)}, version 3: Title",
    ]


@pytest.mark.asyncio
async def test_another_project_with_the_same_numbers_stays_out(db_session: AsyncSession) -> None:
    mine, other = await make_project(db_session), await make_project(db_session)
    await drafted(db_session, mine, model="my-model", reply={**REPLY, "review_title": "My title"})
    await drafted(
        db_session, other, model="other-model", reply={**REPLY, "review_title": "Other title"}
    )
    await _mark(db_session, mine, "final", None)

    for pid, model, title, status, foreign in (
        (mine, "my-model", "My title", "Final since ", ("other-model", "Other title")),
        (other, "other-model", "Other title", "Draft, version 2, ", ("my-model", "My title")),
    ):
        written = await ProtocolDraftRepository(db_session).written_by(pid)
        body = await _download(db_session, pid)
        paragraphs = _paragraphs(body)

        snapshots = await ProtocolVersionRepository(db_session).snapshots(pid, [1, 2])

        assert sorted(snapshots) == [1, 2]
        assert snapshots[2]["review_title"] == title
        assert written == [WrittenBy(version=2, model=model, source="idea")]
        assert paragraphs[0] == title
        assert paragraphs[1].startswith(status)
        assert _how(paragraphs)[1].startswith(f"{model}, ")
        for marker in foreign:
            assert marker not in _xml(body)


@pytest.mark.asyncio
async def test_a_drafts_private_text_is_in_no_file(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    colleague = await add_member(db_session, pid, "reviewer")
    await _set_title(db_session, pid, None, "A person's title")
    reply = {
        **REPLY,
        "review_title": "zz-kept-out",  # a person's title stands
        "protocol_metadata__funding": "zz-skipped",  # a fact the pasted text does not say
    }
    draft = await drafted(db_session, pid, body=f"{PASTED} zz-pasted", reply=reply)
    result = await db_session.scalar(
        text("SELECT result::text FROM public.protocol_drafts WHERE id = :id"), {"id": str(draft)}
    )
    assert "zz-kept-out" in result and "not_in_text" in result  # one kept out, one skipped

    body = await _download(db_session, pid, colleague)

    assert "from a text a person pasted" in _xml(body)
    for marker in ("zz-pasted", "zz-kept-out", "zz-skipped"):
        assert marker not in _xml(body)


@pytest.mark.asyncio
async def test_an_outside_change_reaches_the_file(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Changed by SQL' WHERE id = :pid"),
        {"pid": str(pid)},
    )

    paragraphs = _paragraphs(await _download(db_session, pid))

    assert paragraphs[1].endswith("The text also has changes made outside prumo's versions.")
    assert _how(paragraphs)[2:4] == [
        "Drafted by AI, then changed outside prumo. Who changed it is not recorded:",
        f"gpt-test, {await _day(db_session, pid, 2)}, version 2: Title",
    ]


async def _save_query(
    db: AsyncSession, pid: UUID, query: str, row_version: int | None = None
) -> None:
    await save_strategy(
        db,
        project_id=pid,
        user_id=SEED.primary_profile,
        row_version=row_version,
        document=document(text_mode(query)),
    )


def _lines(body: bytes) -> list[str]:
    return "\n".join(_paragraphs(body)).split("\n")


@pytest.mark.asyncio
async def test_the_file_prints_one_query_after_append(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await set_text(db_session, pid, "A typed note.")
    await _save_query(db_session, pid, "stroke[tiab]")
    body = ProtocolSearchSave.model_validate(
        {
            "base_version": (await live_state(db_session, pid)).base_version,
            "fields": {},
            "strategy_version": 1,
            "placement": "append",
        }
    )
    await save_to_protocol(db_session, pid, user_id=SEED.primary_profile, body=body)

    lines = _lines(await _download(db_session, pid))

    assert "A typed note." in lines
    assert "\n".join(lines).count("stroke[tiab]") == 1
    assert not [line for line in lines if line.startswith("Working strategy")]


@pytest.mark.asyncio
async def test_a_working_query_beside_the_protocols_is_printed_once(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    first, second = "stroke[tiab]", "asthma[tiab]"
    await freeze(db_session, pid, text_mode(first), 1)
    await freeze(db_session, pid, text_mode(second), 2)
    await set_text(db_session, pid, f"{second}\n\n{first}")
    await _save_query(db_session, pid, first)

    lines = _lines(await _download(db_session, pid))

    assert "\n".join(lines).count(first) == 1
    assert not [line for line in lines if line.startswith("Working strategy")]


@pytest.mark.asyncio
async def test_a_working_query_inside_a_longer_one_is_printed(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    longer = "asthma\nAND child"
    await freeze(db_session, pid, text_mode(longer), 1)
    await set_text(db_session, pid, longer)
    await _save_query(db_session, pid, "asthma")

    lines = _lines(await _download(db_session, pid))

    at = lines.index("Working strategy, not in the protocol (PubMed, version 1):")
    assert lines[at + 1] == "asthma"


@pytest.mark.asyncio
async def test_the_saved_query_is_printed_and_never_logged(
    traced: AsyncClient,
    db_session: AsyncSession,
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "A title")
    query = f"{_MARKER}[tiab] OR stroke[tiab]"
    await _save_query(db_session, pid, query)
    capfire.exporter.clear()
    caplog.set_level(logging.DEBUG)

    with capture_logs() as logs:
        response = await traced.get(_URL.format(pid=pid))

    assert response.status_code == 200, response.text
    paragraphs = _paragraphs(response.content)
    at = paragraphs.index("Working strategy, not in the protocol (PubMed, version 1):")
    assert paragraphs[at - 1 : at + 2] == [
        "Search strategy",
        "Working strategy, not in the protocol (PubMed, version 1):",
        query,
    ]
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and any(line["event"] == "protocol_word_made" for line in logs)
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text + repr(response.headers)


@pytest.mark.asyncio
async def test_a_query_from_a_newer_prumo_does_not_stop_the_file(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "A title")
    await _save_query(db_session, pid, "stroke[tiab]")
    await db_session.execute(
        text(
            "UPDATE public.search_strategies SET document = '{\"version\": 99}' "
            "WHERE project_id = :pid"
        ),
        {"pid": str(pid)},
    )

    paragraphs = _paragraphs(await _download(db_session, pid))

    assert "The query saved in Search could not be read when this file was made." in paragraphs
    assert "stroke[tiab]" not in paragraphs


@pytest.mark.asyncio
async def test_a_field_the_ai_emptied_is_not_listed(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)  # 2 fills Population: Include
    redraw = await started(db_session, pid, again=basis)
    emptied = {k: v for k, v in REPLY.items() if k != "picots__population__inclusion"}
    await ran(db_session, redraw, RecordedLlm(draft=emptied))  # 3 empties it
    base = (await read_protocol(db_session, pid, can_edit=True)).base_version
    await save_protocol(  # 4: a person's own criteria
        db_session,
        pid,
        user_id=SEED.primary_profile,
        base_version=base,
        fields=ProtocolFieldsWrite.model_validate(
            {"picots": {"population": {"inclusion": ["A person's criterion"]}}}
        ),
        note=None,
        keep=[],
    )
    await _write_as(db_session, pid, _PERSON, review_rationale="A person's")  # 5
    agent = VersionActor(
        user_id=SEED.primary_profile, origin="agent", agent_connection_id=uuid4(), agent_name="A"
    )
    await _write_as(db_session, pid, agent, review_rationale="")  # 6: an agent clears it
    await _write_as(db_session, pid, _PERSON, review_rationale="A person's again")  # 7
    changed = {v["number"]: v["changed_fields"] for v in await versions_of(db_session, pid)}
    assert "picots.population.inclusion" in changed[3]  # the redraw did empty it
    assert changed[6] == ["review_rationale"]

    body = await _download(db_session, pid)
    paragraphs = _paragraphs(body)

    assert "A person's criterion" in _xml(body)  # in a table cell
    how = "\n".join(_how(paragraphs))
    assert "Title" in how  # what the draft did write is still listed
    assert "Population: Include" not in how
    assert "Rationale" not in how and "a connected agent" not in how


@pytest.mark.asyncio
@pytest.mark.parametrize("before", ["nothing", "text"])
async def test_the_unrecorded_sentence_needs_text_before_the_history(
    before: str, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    if before == "text":
        await db_session.execute(
            text("UPDATE public.projects SET review_rationale = 'Old' WHERE id = :pid"),
            {"pid": str(pid)},
        )
    await _set_title(db_session, pid, None, "A title")
    first = (await versions_of(db_session, pid))[0]
    assert first["origin"] == "baseline"

    paragraphs = _paragraphs(await _download(db_session, pid))

    said = [line for line in paragraphs if line.endswith("were not recorded.")]
    if before == "text":
        assert said == [f"Changes made before {await _day(db_session, pid, 1)} were not recorded."]
    else:
        assert said == []


def _amendments_of(body: bytes) -> tuple[list[str], list[list[str]]]:
    """Section 8 as it is in the file: its sentences, and the rows under the header."""
    document = docx.Document(io.BytesIO(body))
    texts = [p.text for p in document.paragraphs]
    after = texts[texts.index("Amendments") + 1 :]
    registration = "Registration and administrative information"
    if registration in after:
        after = after[: after.index(registration)]
    rows = [
        [cell.text for cell in row.cells]
        for table in document.tables
        if len(table.columns) == 7
        for row in table.rows[1:]
    ]
    return [line for line in after if line], rows


@pytest.mark.asyncio
async def test_the_table_after_real_marks(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _date_the_marks(monkeypatch, 1, 5, 9)
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First")
    await _mark(db_session, pid, "final", None)
    await _set_title(db_session, pid, "First", "Second")
    await _mark(db_session, pid, "amendment", 1, "New evidence")
    await _write_as(db_session, pid, _PERSON, review_rationale="Why")
    await _set_title(db_session, pid, "Second", "Third")
    await _mark(db_session, pid, "amendment", 2)

    body = await _download(db_session, pid)

    assert _amendments_of(body) == (
        [],
        [
            ["1", "5 December 2026", "Title", "First", "Second", "New evidence", "No"],
            ["2", "9 December 2026", "Title", "Second", "Third", "Reason not given", "No"],
            [
                "2",
                "9 December 2026",
                "Rationale",
                "Not yet decided",
                "Why",
                "Reason not given",
                "No",
            ],
        ],
    )


@pytest.mark.asyncio
async def test_screening_began_before_the_first_mark(db_session: AsyncSession) -> None:
    # Real clocks: versions, the choice and the mark each take ``clock_timestamp()``.
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "A title")
    await ScreeningPolicyRepository(db_session).add(
        project_id=pid, phase="title_abstract", decides="two_people", set_by=SEED.primary_profile
    )
    await _write_as(db_session, pid, _PERSON, review_rationale="Why")
    version = await _mark(db_session, pid, "final", None)
    day = await _day(db_session, pid, version)

    body = await _download(db_session, pid)

    assert _amendments_of(body) == (
        [
            f"Screening began on {day}, before the protocol was marked as final. "
            "The first rows are the changes made in between.",
            "No amendments.",
        ],
        [["Before final", day, "Rationale", "Not yet decided", "Why", "Reason not given", "Yes"]],
    )


@pytest.mark.asyncio
async def test_a_change_after_the_last_mark_is_in_the_status_line_only(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First")
    await _mark(db_session, pid, "final", None)
    await _set_title(db_session, pid, "First", "Second")

    body = await _download(db_session, pid)

    assert _paragraphs(body)[1].endswith("not recorded as an amendment: Title.")
    assert _amendments_of(body) == (["No amendments."], [])


@pytest.mark.asyncio
async def test_an_outside_change_before_an_amendment(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "First")
    await _mark(db_session, pid, "final", None)
    await db_session.execute(
        text("UPDATE public.projects SET review_title = 'Changed by SQL' WHERE id = :pid"),
        {"pid": str(pid)},
    )
    version = await _mark(db_session, pid, "amendment", 1)
    assert (await versions_of(db_session, pid))[version - 1]["origin"] == "external"

    body = await _download(db_session, pid)

    sentences, rows = _amendments_of(body)
    assert sentences == []
    assert [row[2:5] for row in rows] == [["Title", "First", "Changed by SQL"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("before", ["nothing", "text"])
async def test_screening_began_before_the_history(before: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await ScreeningPolicyRepository(db_session).add(
        project_id=pid, phase="title_abstract", decides="two_people", set_by=SEED.primary_profile
    )
    if before == "text":
        await db_session.execute(
            text("UPDATE public.projects SET review_rationale = 'Old' WHERE id = :pid"),
            {"pid": str(pid)},
        )
    await _set_title(db_session, pid, None, "A title")
    await _mark(db_session, pid, "final", None)

    sentences, rows = _amendments_of(await _download(db_session, pid))

    unrecorded = [f"Changes made before {await _day(db_session, pid, 1)} were not recorded."]
    assert sentences[1:] == ["No amendments.", *(unrecorded if before == "text" else [])]
    assert sentences[0].startswith("Screening began on ")
    assert [row[2:5] for row in rows] == [["Title", "Not yet decided", "A title"]]


@pytest.mark.asyncio
async def test_not_final_with_a_change_made_outside_prumo(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _set_title(db_session, pid, None, "A title")
    await ScreeningPolicyRepository(db_session).add(
        project_id=pid, phase="title_abstract", decides="two_people", set_by=SEED.primary_profile
    )
    await _write_as(db_session, pid, _PERSON, review_rationale="Why")
    await db_session.execute(
        text("UPDATE public.projects SET condition_studied = 'By SQL' WHERE id = :pid"),
        {"pid": str(pid)},
    )
    day = await _day(db_session, pid, (await versions_of(db_session, pid))[-1]["number"])

    sentences, rows = _amendments_of(await _download(db_session, pid))

    assert sentences == [
        f"Screening began on {day} and the protocol is not marked as final. "
        "The rows are the changes made since.",
        "A change whose date is not recorded was made outside prumo and may be older than "
        "the start of screening.",
    ]
    assert sorted(row[:5] for row in rows) == [
        ["Not final", day, "Rationale", "Not yet decided", "Why"],
        ["Not final", "Not recorded", "Condition", "Not yet decided", "By SQL"],
    ]
