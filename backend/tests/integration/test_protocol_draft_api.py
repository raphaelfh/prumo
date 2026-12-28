"""The AI draft of a protocol over HTTP: who, what is stored, and where the text never goes."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncGenerator
from dataclasses import replace
from datetime import datetime
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response
from logfire.testing import CaptureLogfire
from pydantic_ai.models.test import TestModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.api.v1.endpoints import protocol_draft as endpoint
from app.core.config import settings
from app.core.deps import get_db
from app.core.security import TokenPayload, get_current_user
from app.llm.observability import instrument_api
from app.main import create_app
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.schemas.llm_target import LlmTarget
from app.services import protocol_draft_service
from app.services.protocol_draft_engine import DraftEngine
from app.services.protocol_draft_runner import run_protocol_draft
from app.worker import queue_health
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.protocol_drafted import drafted, ran
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

_MARKER = "PASTED-MARKER-7f3a"
_QUESTION = f"{_MARKER} Does walking help adults after a stroke?"
_ENGINE = DraftEngine(LlmTarget(provider="openai", model="gpt-test"), deployment_key=False)


@pytest_asyncio.fixture
async def project_id(db_session: AsyncSession) -> UUID:
    return await make_project(db_session)


@pytest.fixture
def kicked(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """The queue answers and keeps the draft ids; nothing runs them."""
    ids: list[UUID] = []

    async def kick(draft_id: UUID) -> bool:
        ids.append(draft_id)
        return True

    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
    monkeypatch.setattr(endpoint, "kick_protocol_draft", kick)
    return ids


def _use_engine(monkeypatch: pytest.MonkeyPatch, engine: DraftEngine) -> None:
    async def ready(*_args: Any, **_kwargs: Any) -> DraftEngine:
        return engine

    monkeypatch.setattr(endpoint, "draft_engine", ready)
    monkeypatch.setattr(protocol_draft_service, "draft_engine", ready)


@pytest.fixture
def engine_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_engine(monkeypatch, _ENGINE)


@pytest.fixture
def counted(monkeypatch: pytest.MonkeyPatch) -> None:
    """Drafts on the deployment's key: each start takes a use."""
    _use_engine(monkeypatch, replace(_ENGINE, deployment_key=True))


async def _request(
    db: AsyncSession,
    method: str,
    path: str,
    *,
    profile: UUID = SEED.primary_profile,
    **kwargs: Any,
) -> Response:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.request(method, f"/api/v1/projects/{path}", **kwargs)
    finally:
        engine_setup.app.dependency_overrides.clear()


def _body(text: str = _QUESTION, request_id: UUID | None = None) -> dict[str, str]:
    return {"text": text, "request_id": str(request_id or uuid4())}


async def _post(db: AsyncSession, pid: UUID, body: str = _QUESTION, **kwargs: Any) -> Response:
    return await _request(db, "POST", f"{pid}/protocol/draft", json=_body(body), **kwargs)


async def _get(db: AsyncSession, pid: UUID, **kwargs: Any) -> Response:
    return await _request(db, "GET", f"{pid}/protocol/draft", **kwargs)


async def _stored(db: AsyncSession, pid: UUID) -> int:
    return await db.scalar(
        text("SELECT count(*) FROM public.protocol_drafts WHERE project_id = :p"), {"p": str(pid)}
    )


@pytest.mark.parametrize(
    ("role", "status"),
    [
        ("manager", 202),
        ("reviewer", 403),
        ("consensus", 403),
        ("viewer", 403),
        ("outsider", 403),
    ],
)
@pytest.mark.usefixtures("engine_ready")
async def test_who_may_start_and_read(
    db_session: AsyncSession,
    project_id: UUID,
    kicked: list[UUID],
    role: str,
    status: int,
) -> None:
    user = (
        SEED.outsider_profile
        if role == "outsider"
        else await add_member(db_session, project_id, role)
    )

    started = await _post(db_session, project_id, profile=user)
    read = await _get(db_session, project_id, profile=user)

    allowed = status == 202
    assert (started.status_code, read.status_code) == (status, 200 if allowed else 403)
    assert (await _stored(db_session, project_id), len(kicked)) == ((1, 1) if allowed else (0, 0))


async def test_a_project_that_does_not_exist_answers_as_one_that_is_not_yours(
    db_session: AsyncSession, kicked: list[UUID]
) -> None:
    missing = uuid4()

    started = await _post(db_session, missing)
    read = await _get(db_session, missing)

    assert (started.status_code, read.status_code) == (403, 403)
    assert (await _stored(db_session, missing), kicked) == (0, [])


@pytest.mark.usefixtures("engine_ready")
async def test_an_author_who_is_no_longer_a_manager_gets_nothing_back(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    author = await add_member(db_session, project_id, "manager")
    assert (await _post(db_session, project_id, profile=author)).status_code == 202
    await ProtocolDraftRepository(db_session).finish(
        project_id, kicked[0], outcome="failed", error_code="TIMEOUT", seen_version=0
    )
    kept = (await _get(db_session, project_id, profile=author)).json()["data"]["draft"]
    assert kept["input_text"] == _QUESTION

    await db_session.execute(
        text(
            "UPDATE public.project_members SET role = 'reviewer' "
            "WHERE project_id = :p AND user_id = :u"
        ),
        {"p": str(project_id), "u": str(author)},
    )
    response = await _get(db_session, project_id, profile=author)

    assert response.status_code == 403
    assert _MARKER not in response.text


async def test_no_engine_answers_409_missing_api_key_and_stores_nothing(
    db_session: AsyncSession,
    project_id: UUID,
    kicked: list[UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in (
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GOOGLE_API_KEY",
        "OLLAMA_API_KEY",
        "PROTOCOL_DRAFT_ANTHROPIC_API_KEY",
    ):
        monkeypatch.setattr(settings, name, None)

    response = await _post(db_session, project_id)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "MISSING_API_KEY"
    assert (await _stored(db_session, project_id), kicked) == (0, [])


@pytest.mark.usefixtures("engine_ready")
async def test_60001_characters_answer_422_that_does_not_quote_the_text(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    response = await _post(db_session, project_id, _MARKER.ljust(60_001, "x"))

    assert response.status_code == 422
    assert _MARKER not in response.text
    assert (await _stored(db_session, project_id), kicked) == (0, [])


@pytest.mark.usefixtures("engine_ready")
async def test_from_start_to_marks(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    started = await _post(db_session, project_id)
    assert started.status_code == 202, started.text
    assert started.json()["data"]["draft"]["status"] == "running"

    async def model_for(*_args: Any, **_kwargs: Any) -> Any:
        return TestModel(), "user_byok"

    await run_protocol_draft(
        db_session,
        kicked[0],
        llm=RecordedLlm(draft={"review_title": "Walking after stroke"}),
        sink=RecordingUsageSink(),
        model_for=model_for,
    )

    draft = (await _get(db_session, project_id)).json()["data"]["draft"]
    assert (draft["status"], draft["filled"], draft["input_text"]) == (
        "done",
        ["review_title"],
        None,
    )
    page = (await _request(db_session, "GET", f"{project_id}/protocol")).json()["data"]
    assert page["ai_fields"] == ["review_title"]
    assert page["document"]["review_title"] == "Walking after stroke"


@pytest.mark.usefixtures("engine_ready")
async def test_the_same_post_again_answers_with_its_draft_and_queues_it_while_it_waits(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    path, body = f"{project_id}/protocol/draft", _body()

    first = await _request(db_session, "POST", path, json=body)
    again = await _request(db_session, "POST", path, json=body)
    assert kicked == [kicked[0]] * 2  # the first message may be lost
    repository = ProtocolDraftRepository(db_session)
    assert await repository.claim(kicked[0], 300) is not None
    taken = await _request(db_session, "POST", path, json=body)
    await repository.finish(
        project_id, kicked[0], outcome="failed", error_code="TIMEOUT", seen_version=0
    )
    later = await _request(db_session, "POST", path, json=body)

    answers = (first, again, taken, later)
    assert [answer.status_code for answer in answers] == [202] * 4, again.text
    drafts = [answer.json()["data"]["draft"] for answer in answers]
    assert {draft["id"] for draft in drafts} == {str(kicked[0])}
    assert {draft["request_id"] for draft in drafts} == {body["request_id"]}
    assert (drafts[3]["status"], drafts[3]["input_text"]) == ("failed", _QUESTION)
    assert (await _stored(db_session, project_id), len(kicked)) == (1, 2)


async def _uses(db: AsyncSession) -> int:
    count = text("SELECT count(*) FROM protocol_draft_uses WHERE user_id = :uid")
    return int((await db.execute(count, {"uid": str(SEED.primary_profile)})).scalar_one())


@pytest.mark.usefixtures("counted")
async def test_a_draft_queued_twice_runs_once_and_counts_once(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    path, body, before = f"{project_id}/protocol/draft", _body(), await _uses(db_session)
    for _ in range(2):
        assert (await _request(db_session, "POST", path, json=body)).status_code == 202

    async def model_for(*_args: Any, **_kwargs: Any) -> Any:
        return TestModel(), "global_service"

    llm = RecordedLlm(draft={"review_title": "Walking after stroke"})
    for draft_id in kicked:
        await run_protocol_draft(
            db_session, draft_id, llm=llm, sink=RecordingUsageSink(), model_for=model_for
        )

    assert (len(kicked), len(llm.calls)) == (2, 1)
    assert await _uses(db_session) == before + 1


@pytest.mark.usefixtures("counted")
async def test_a_repeat_that_cannot_be_queued_closes_the_draft_and_gives_its_use_back(
    db_session: AsyncSession,
    project_id: UUID,
    kicked: list[UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, body, before = f"{project_id}/protocol/draft", _body(), await _uses(db_session)
    assert (await _request(db_session, "POST", path, json=body)).status_code == 202
    monkeypatch.setattr(endpoint, "kick_protocol_draft", AsyncMock(return_value=False))

    again = await _request(db_session, "POST", path, json=body)

    assert again.status_code == 503
    draft = (await _get(db_session, project_id)).json()["data"]["draft"]
    assert (draft["status"], draft["error_code"], draft["input_text"]) == (
        "failed",
        "STOPPED",
        _QUESTION,
    )
    assert await _uses(db_session) == before
    # The first message may still arrive: the draft is over, so nobody can run it.
    assert await ProtocolDraftRepository(db_session).claim(kicked[0], 300) is None


@pytest_asyncio.fixture
async def traced(
    db_session: AsyncSession, capfire: CaptureLogfire
) -> AsyncGenerator[AsyncClient, None]:
    """The real app with the request tracing its lifespan installs, on the test database."""
    del capfire  # requested first: the tracing below must report to it
    app = create_app()
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(SEED.primary_profile),
        email="test@example.com",
        role="authenticated",
        aal="aal1",
    )
    with instrument_api(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.mark.usefixtures("engine_ready")
async def test_an_insert_the_database_refuses_shows_the_text_to_nobody(
    traced: AsyncClient,
    project_id: UUID,
    kicked: list[UUID],
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A CHECK refuses the row, so Postgres quotes it, text included, in its own error."""
    caplog.set_level(logging.DEBUG)
    add = ProtocolDraftRepository.add

    async def refused(self: ProtocolDraftRepository, **values: Any) -> Any:
        return await add(self, **{**values, "source": "not-a-source"})

    monkeypatch.setattr(ProtocolDraftRepository, "add", refused)

    with capture_logs() as logs:
        response = await traced.post(f"/api/v1/projects/{project_id}/protocol/draft", json=_body())

    assert response.status_code == 500, response.text
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and kicked == []
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text + response.text
    assert [entry for entry in logs if entry["event"] == "protocol_draft_insert_failed"]


@pytest.mark.usefixtures("engine_ready")
async def test_a_second_start_answers_409_and_the_trace_has_neither_text(
    traced: AsyncClient,
    project_id: UUID,
    kicked: list[UUID],
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    path = f"/api/v1/projects/{project_id}/protocol/draft"

    with capture_logs() as logs:
        first = await traced.post(path, json=_body())
        second = await traced.post(path, json=_body())

    assert (first.status_code, second.status_code) == (202, 409), second.text
    assert second.json()["error"]["code"] == "PROTOCOL_DRAFT_ACTIVE"
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and len(kicked) == 1
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text + first.text + second.text


async def test_at_the_limit_a_start_answers_429_with_the_time_and_the_text_stays(
    db_session: AsyncSession,
    project_id: UUID,
    kicked: list[UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The real engine choice: the deployment has a Claude key, the person has none."""
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 1)
    assert (await _post(db_session, project_id)).status_code == 202
    await ProtocolDraftRepository(db_session).finish(
        project_id, kicked[0], outcome="failed", error_code="TIMEOUT", seen_version=0
    )

    refused = await _post(db_session, project_id)
    state = (await _get(db_session, project_id)).json()["data"]

    assert refused.status_code == 429, refused.text
    error = refused.json()["error"]
    assert error["code"] == "PROTOCOL_DRAFT_LIMIT"
    assert _MARKER not in refused.text
    assert state["engine_problem"] == "PROTOCOL_DRAFT_LIMIT"
    assert datetime.fromisoformat(state["limit_until"]) == datetime.fromisoformat(
        error["details"]["limit_until"]
    )
    assert state["draft"]["input_text"] == _QUESTION
    assert (await _stored(db_session, project_id), len(kicked)) == (1, 1)


_CANDIDATE = {
    "question": "Does walking help adults after a stroke?",
    "review_type": "interventional",
    "choose_if": "whether walking helps",
    "assumes": "That you want to test an action.",
    "condition": "Stroke",
    "keywords": ["walking"],
}
_CHOICE = {"draft_id": str(uuid4()), "index": 0}


@pytest.mark.parametrize(
    "body",
    [
        {"text": _QUESTION, "choice": _CHOICE},
        {},
        {"choice": _CHOICE, "kind": "ask"},
        {"choice": {**_CHOICE, "index": 3}},
        {"choice": {**_CHOICE, "candidate": _MARKER}},
        {"text": _QUESTION, "may_replace": True},
    ],
    ids=["both", "neither", "asked_choice", "index", "choice_extra", "may_replace"],
)
@pytest.mark.usefixtures("engine_ready")
async def test_the_body_takes_a_text_or_a_choice(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID], body: dict[str, Any]
) -> None:
    sent = {**body, "request_id": str(uuid4())}

    response = await _request(db_session, "POST", f"{project_id}/protocol/draft", json=sent)

    assert response.status_code == 422, response.text
    assert _MARKER not in response.text
    assert (await _stored(db_session, project_id), kicked) == (0, [])


@pytest.mark.usefixtures("engine_ready")
async def test_a_choice_starts_a_draft_of_its_stored_idea(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    path = f"{project_id}/protocol/draft"
    body = {**_body(), "kind": "ask"}
    assert (await _request(db_session, "POST", path, json=body)).status_code == 202
    await db_session.execute(
        text(
            "UPDATE public.protocol_drafts SET claimed_at = clock_timestamp(), "
            "finished_at = clock_timestamp(), outcome = 'asked', "
            "question = CAST(:q AS jsonb) WHERE id = :id"
        ),
        {"id": str(kicked[0]), "q": json.dumps({"candidates": [_CANDIDATE]})},
    )

    async def choose(index: int) -> Response:
        choice = {"draft_id": str(kicked[0]), "index": index}
        sent = {"choice": choice, "request_id": str(uuid4())}
        return await _request(db_session, "POST", path, json=sent)

    gone = await choose(1)
    started = await choose(0)

    assert gone.status_code == 404, gone.text
    assert gone.json()["error"]["message"] == "Those questions are no longer there."
    assert _MARKER not in gone.text
    assert started.status_code == 202, started.text
    assert started.json()["data"]["draft"]["status"] == "running"
    assert (await _stored(db_session, project_id), len(kicked)) == (2, 2)


@pytest.mark.parametrize("role", ["reviewer", "outsider"])
@pytest.mark.usefixtures("engine_ready")
async def test_an_outsider_and_a_reviewer_cannot_choose(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID], role: str
) -> None:
    user = (
        SEED.outsider_profile
        if role == "outsider"
        else await add_member(db_session, project_id, role)
    )
    sent = {"choice": _CHOICE, "request_id": str(uuid4())}

    response = await _request(
        db_session, "POST", f"{project_id}/protocol/draft", profile=user, json=sent
    )

    assert response.status_code == 403
    assert (await _stored(db_session, project_id), kicked) == (0, [])


_CANDIDATE_MARKER = "CANDIDATE-MARKER-9b1c"
_VAGUE = {
    "answerable": False,
    "candidates": [
        {**_CANDIDATE, "question": f"{_CANDIDATE_MARKER} Does walking help?"},
        {**_CANDIDATE, "question": f"{_CANDIDATE_MARKER} How is walking measured?"},
    ],
}


async def _asked(db: AsyncSession, pid: UUID, kicked: list[UUID]) -> None:
    """The primary manager's idea, run until it ends with questions."""
    body = {**_body(), "kind": "ask"}
    started = await _request(db, "POST", f"{pid}/protocol/draft", json=body)
    assert started.status_code == 202, started.text

    async def model_for(*_args: Any, **_kwargs: Any) -> Any:
        return TestModel(), "user_byok"

    await run_protocol_draft(
        db,
        kicked[-1],
        llm=RecordedLlm(question=_VAGUE),
        sink=RecordingUsageSink(),
        model_for=model_for,
    )


def _holds_no_marker(response: Response) -> bool:
    return _MARKER not in response.text and _CANDIDATE_MARKER not in response.text


@pytest.mark.usefixtures("engine_ready")
async def test_another_manager_sees_that_nothing_runs(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    other = await add_member(db_session, project_id, "manager")
    await _asked(db_session, project_id, kicked)
    mine = await _get(db_session, project_id)
    assert _MARKER in mine.text and _CANDIDATE_MARKER in mine.text

    before = await _get(db_session, project_id, profile=other)

    assert (before.json()["data"]["draft"], before.json()["data"]["kept"]) == (None, None)
    assert _holds_no_marker(before)

    choice = {"draft_id": str(kicked[0]), "index": 1}
    chosen = await _request(
        db_session,
        "POST",
        f"{project_id}/protocol/draft",
        json={"choice": choice, "request_id": str(uuid4())},
    )
    assert chosen.status_code == 202, chosen.text
    await ProtocolDraftRepository(db_session).finish(
        project_id, kicked[1], outcome="failed", error_code="TIMEOUT", seen_version=0
    )
    offered = (await _get(db_session, project_id)).json()["data"]["draft"]["ask"]
    assert offered["draft_id"] == str(kicked[0])

    after = await _get(db_session, project_id, profile=other)

    draft = after.json()["data"]["draft"]
    assert (draft["status"], draft["kind"], draft["mine"]) == ("failed", "draft", False)
    assert (draft["reading"], draft["ask"], draft["input_text"]) == (False, None, None)
    assert after.json()["data"]["kept"] is None
    assert _holds_no_marker(after)


@pytest.mark.usefixtures("engine_ready")
async def test_an_author_who_is_no_longer_a_manager_reads_no_idea_and_no_question(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    await add_member(db_session, project_id, "manager")  # a project keeps one manager
    await _asked(db_session, project_id, kicked)
    mine = await _get(db_session, project_id)
    assert _MARKER in mine.text and _CANDIDATE_MARKER in mine.text
    await db_session.execute(
        text(
            "UPDATE public.project_members SET role = 'reviewer' "
            "WHERE project_id = :p AND user_id = :u"
        ),
        {"p": str(project_id), "u": str(SEED.primary_profile)},
    )

    read = await _get(db_session, project_id)
    chosen = await _request(
        db_session,
        "POST",
        f"{project_id}/protocol/draft",
        json={"choice": {"draft_id": str(kicked[0]), "index": 0}, "request_id": str(uuid4())},
    )

    assert (read.status_code, chosen.status_code) == (403, 403)
    assert _holds_no_marker(read) and _holds_no_marker(chosen)
    assert await _stored(db_session, project_id) == 1


@pytest.mark.usefixtures("engine_ready")
async def test_an_outsider_gets_403_and_no_text(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    await _asked(db_session, project_id, kicked)

    response = await _get(db_session, project_id, profile=SEED.outsider_profile)

    assert response.status_code == 403
    assert _holds_no_marker(response)


async def _post_again(
    db: AsyncSession,
    pid: UUID,
    again: UUID,
    body: str = _QUESTION,
    *,
    profile: UUID = SEED.primary_profile,
    **more: Any,
) -> Response:
    sent = {**_body(body), "again": str(again), **more}
    return await _request(db, "POST", f"{pid}/protocol/draft", profile=profile, json=sent)


@pytest.mark.usefixtures("engine_ready")
async def test_again_is_refused_with_its_code(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    await drafted(db_session, project_id)
    stored = await _stored(db_session, project_id)

    response = await _post_again(db_session, project_id, uuid4())

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert (error["code"], error.get("details")) == ("DRAFTED_AGAIN", None)
    assert _MARKER not in response.text
    assert (await _stored(db_session, project_id), kicked) == (stored, [])


@pytest.mark.usefixtures("engine_ready")
async def test_again_takes_no_ask_and_no_long_text(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    before = await drafted(db_session, project_id)

    asking = await _post_again(db_session, project_id, before, kind="ask")
    long = await _post_again(db_session, project_id, before, _MARKER.ljust(1_000, "x"))

    for response in (asking, long):
        assert response.status_code == 422, response.text
        assert _MARKER not in response.text
    assert kicked == []

    short = await _post_again(db_session, project_id, before, _MARKER.ljust(999, "x"))

    assert short.status_code == 202, short.text
    assert len(kicked) == 1


@pytest.mark.parametrize("role", ["reviewer", "outsider"])
@pytest.mark.usefixtures("engine_ready")
async def test_again_is_for_managers(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID], role: str
) -> None:
    before = await drafted(db_session, project_id)
    stored = await _stored(db_session, project_id)
    user = (
        SEED.outsider_profile
        if role == "outsider"
        else await add_member(db_session, project_id, role)
    )

    response = await _post_again(db_session, project_id, before, profile=user)

    assert response.status_code == 403
    assert (await _stored(db_session, project_id), kicked) == (stored, [])


@pytest.mark.usefixtures("engine_ready")
async def test_a_suggestion_needs_the_draft_it_reconsiders(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    before = await drafted(db_session, project_id)
    stored = await _stored(db_session, project_id)
    path = f"{project_id}/protocol/draft"
    base = {"request_id": str(uuid4()), "kind": "suggest"}

    for body in (
        {"text": _QUESTION},
        {"choice": _CHOICE, "again": str(before)},
        {"again": str(before)},
        {"text": _MARKER.ljust(1_000, "x"), "again": str(before)},
    ):
        response = await _request(db_session, "POST", path, json={**base, **body})
        assert response.status_code == 422, response.text
        assert _MARKER not in response.text
    assert (await _stored(db_session, project_id), kicked) == (stored, [])

    started = await _post_again(db_session, project_id, before, kind="suggest")

    assert started.status_code == 202, started.text
    assert started.json()["data"]["draft"]["kind"] == "suggest"
    assert len(kicked) == 1


_IDEA_MARKER = "IDEA-MARKER-4d2e"
_OFFERED = {
    "answerable": False,
    "candidates": [
        {**_CANDIDATE, "question": f"{_CANDIDATE_MARKER} Does walking speed up gait?"},
        {**_CANDIDATE, "question": f"{_CANDIDATE_MARKER} How is gait measured?"},
    ],
}


async def _suggestion(
    db: AsyncSession, pid: UUID, kicked: list[UUID], basis: UUID, reply: dict[str, Any]
) -> None:
    """The primary manager's suggestion from a marked idea, run with ``reply``."""
    body = f"{_IDEA_MARKER} walking after stroke"
    response = await _post_again(db, pid, basis, body, kind="suggest")
    assert response.status_code == 202, response.text
    await ran(db, kicked[-1], RecordedLlm(question=reply))


@pytest.mark.parametrize(
    ("reply", "status"),
    [(_OFFERED, "asked"), ({"answerable": True}, "failed")],
    ids=["asked", "failed"],
)
@pytest.mark.usefixtures("engine_ready")
async def test_an_ended_suggestion_is_no_news_to_a_colleague(
    db_session: AsyncSession,
    project_id: UUID,
    kicked: list[UUID],
    reply: dict[str, Any],
    status: str,
) -> None:
    other = await add_member(db_session, project_id, "manager")
    basis = await drafted(db_session, project_id)
    await _suggestion(db_session, project_id, kicked, basis, reply)

    mine = (await _get(db_session, project_id)).json()["data"]
    theirs = (await _get(db_session, project_id, profile=other)).json()["data"]

    assert (mine["draft"]["kind"], mine["draft"]["status"]) == ("suggest", status)
    assert (theirs["draft"], theirs["kept"], theirs["again"]) == (None, None, None)


@pytest.mark.usefixtures("engine_ready")
async def test_a_colleague_reads_no_idea_no_question_no_kept_field(
    db_session: AsyncSession, project_id: UUID, kicked: list[UUID]
) -> None:
    other = await add_member(db_session, project_id, "manager")
    basis = await drafted(db_session, project_id)
    await db_session.execute(
        text("UPDATE public.projects SET condition_studied = 'Aphasia' WHERE id = :p"),
        {"p": str(project_id)},
    )
    base = (await _request(db_session, "GET", f"{project_id}/protocol")).json()["data"]
    saved = await _request(
        db_session,
        "PATCH",
        f"{project_id}/protocol",
        json={"base_version": base["base_version"], "fields": {"condition_studied": "Ataxia"}},
    )
    assert saved.status_code == 200, saved.text

    async def theirs() -> dict[str, Any]:
        response = await _get(db_session, project_id, profile=other)
        assert _IDEA_MARKER not in response.text and _holds_no_marker(response)
        assert response.json()["data"]["again"] is None
        return response.json()["data"]

    body = f"{_IDEA_MARKER} walking after stroke"
    started = await _post_again(db_session, project_id, basis, body, kind="suggest")
    assert started.status_code == 202, started.text
    running = (await theirs())["draft"]
    assert (running["kind"], running["input_text"], running["ask"]) == ("suggest", None, None)
    await ran(db_session, kicked[-1], RecordedLlm(question=_OFFERED))
    mine = await _get(db_session, project_id)
    assert _IDEA_MARKER in mine.text and _CANDIDATE_MARKER in mine.text
    await theirs()

    redraw = await _post_again(db_session, project_id, basis, body)
    assert redraw.status_code == 202, redraw.text
    await theirs()
    await ran(db_session, kicked[-1], RecordedLlm(draft={"review_title": "Gait after stroke"}))

    own = (await _get(db_session, project_id)).json()["data"]["draft"]
    seen = (await theirs())["draft"]
    assert (own["status"], own["replaces"], own["kept_fields"]) == (
        "done",
        True,
        ["condition_studied"],
    )
    assert (seen["status"], seen["replaces"], seen["kept_fields"]) == ("done", True, [])
