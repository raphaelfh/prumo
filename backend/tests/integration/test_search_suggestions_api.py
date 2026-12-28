"""Suggested search terms over HTTP: who may start, what is stored, and what a person decided.

Every project is committed and every request has a session of its own, so two requests
race as they do in production. Nothing reaches a model, a queue, NCBI or NLM.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, AsyncIterator
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.api.v1.endpoints import search_suggestions as endpoint
from app.core.config import settings
from app.core.deps import get_db
from app.llm.prompts import search_terms
from app.main import app
from app.models.search_suggestion import SearchSuggestionDecision, SearchSuggestionRun
from app.repositories.search_suggestion_repository import SearchSuggestionRepository
from app.schemas.llm_connection import (
    ProjectConnectionCreateRequest,
    UserConnectionCreateRequest,
)
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials
from app.services.llm_connection_service import LlmConnectionService
from app.services.search.quotas import SUGGESTIONS, SUGGESTIONS_HOURLY, spend
from app.services.search.strategy import save_strategy
from app.worker import queue_health
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_strategy import blocks, document
from tests.integration.helpers.shared_fixtures import throwaway_project

_MODEL, _OTHER_MODEL = "gpt-5.6-luna", "gpt-5.6-sol"
_QUESTION = "Adults seen in zzclinic"
_COUNT = {"status": "counted", "count": 7, "skipped": False}
_CANDIDATES = [
    {"term": {"kind": "word", "text": "zzcandidate"}, "count": _COUNT},
    {"term": {"kind": "word", "text": "zzsecond"}, "count": _COUNT},
]


def _strategy(*terms: str) -> dict[str, Any]:
    words = [{"kind": "word", "text": term} for term in terms or ("zzterm",)]
    return blocks(
        concepts=[
            {"id": "c1", "name": "Zzpopulation", "terms": words},
            {"id": "c2", "name": "Zzoutcome", "terms": []},
        ]
    )


class _Api:
    def __init__(
        self, factory: Factory, client: AsyncClient, project_id: UUID, person: UUID
    ) -> None:
        self.factory, self.client = factory, client
        self.project_id, self.person = project_id, person
        self.url = f"/api/v1/projects/{project_id}/search-strategy/suggestions"
        self.kicked: list[UUID] = []
        self.engine: str | None = None  # what the page read

    def body(self, **changes: Any) -> dict[str, Any]:
        return {
            "request_id": str(uuid4()),
            "concept_id": "c1",
            "strategy_version": 1,
            "sends_question": True,
            "engine": self.engine,
        } | changes

    def _headers(self, who: UUID | None) -> dict[str, str]:
        return {"x-test-profile": str(who or self.person)}

    async def read(self, who: UUID | None = None) -> Response:
        return await self.client.get(self.url, headers=self._headers(who))

    async def start(self, who: UUID | None = None, **changes: Any) -> Response:
        return await self.client.post(
            self.url, json=self.body(**changes), headers=self._headers(who)
        )

    async def decide(
        self, run_id: UUID | str, *decisions: tuple[int, str], who: UUID | None = None
    ) -> Response:
        sent = [{"candidate": index, "verdict": verdict} for index, verdict in decisions]
        return await self.client.post(
            f"{self.url}/{run_id}/decisions", json={"decisions": sent}, headers=self._headers(who)
        )

    async def member(self, role: str = "reviewer", *, keyed: bool = True) -> UUID:
        user_id = await committed_member(self.factory, self.project_id, role)
        if keyed:
            await self.give_key(user_id)
        return user_id

    async def give_key(self, user_id: UUID, provider: str = "openai") -> None:
        async with self.factory() as db:
            await LlmConnectionService(db).create_user(
                user_id=user_id,
                payload=UserConnectionCreateRequest(
                    provider=provider, label="k", api_key=SecretStr("sk-own")
                ),
            )
            await db.commit()

    async def sql(self, statement: str, **params: Any) -> None:
        async with self.factory() as db:
            await db.execute(text(statement), {"pid": str(self.project_id)} | params)
            await db.commit()

    async def runs(self) -> list[SearchSuggestionRun]:
        async with self.factory() as db:
            rows = await db.scalars(
                select(SearchSuggestionRun)
                .where(SearchSuggestionRun.project_id == self.project_id)
                .order_by(SearchSuggestionRun.created_at)
            )
            return list(rows)

    async def decisions(self) -> list[tuple[int, str, UUID | None]]:
        async with self.factory() as db:
            rows = await db.scalars(
                select(SearchSuggestionDecision).where(
                    SearchSuggestionDecision.project_id == self.project_id
                )
            )
            return sorted((r.candidate, r.verdict, r.decided_by) for r in rows)

    async def claim(self, run_id: UUID) -> None:
        async with self.factory() as db:
            assert await SearchSuggestionRepository(db).claim(run_id, 150) is not None
            await db.commit()

    async def finish(self, run_id: UUID, **end: Any) -> None:
        changes: dict[str, Any] = {"outcome": "done", "candidates": _CANDIDATES} | end
        async with self.factory() as db:
            assert await SearchSuggestionRepository(db).finish(self.project_id, run_id, **changes)
            await db.commit()

    async def started(self, **changes: Any) -> UUID:
        response = await self.start(**changes)
        assert response.status_code == 202, response.text
        return self.kicked[-1]

    async def done(self, **end: Any) -> UUID:
        run_id = await self.started()
        await self.finish(run_id, **end)
        return run_id


@pytest.fixture(autouse=True)
def _engine_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    """The default engine is known, and the deployment holds no key."""
    monkeypatch.setattr(settings, "LLM_PROVIDER", "openai")
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", _MODEL)
    for name in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
        monkeypatch.setattr(settings, name, None)


@pytest_asyncio.fixture
async def api(session_factory: Factory, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[_Api]:
    async def per_request() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            yield session

    async with throwaway_project(session_factory) as pid:
        person = await committed_member(session_factory, pid)
        try:
            async with (
                session_factory() as unused,
                client_as(str(person), unused) as client,
            ):
                app.dependency_overrides[get_db] = per_request
                client.headers["Authorization"] = f"Bearer {uuid4().hex}"
                made = _Api(session_factory, client, pid, person)
                await made.give_key(person)

                async def kick(run_id: UUID) -> bool:
                    made.kicked.append(run_id)
                    return True

                monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
                monkeypatch.setattr(endpoint, "kick_search_suggestion", kick)
                await made.sql(
                    "UPDATE public.projects SET picots_config_ai_review = "
                    "jsonb_build_object('population', jsonb_build_object('description', "
                    "CAST(:question AS text))) WHERE id = :pid",
                    question=_QUESTION,
                )
                async with session_factory() as db:
                    await save_strategy(
                        db,
                        project_id=pid,
                        user_id=SEED.primary_profile,
                        row_version=None,
                        document=document(_strategy()),
                    )
                made.engine = (await made.read()).json()["data"]["engine"]
                yield made
        finally:
            app.dependency_overrides.clear()


def _error(response: Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


def _spend_all(user_id: UUID) -> None:
    for _ in range(SUGGESTIONS.amount):
        spend(SUGGESTIONS, "suggest", user_id)


# =================== THE START ===================


async def test_role_before_key_before_version_before_quota(api: _Api) -> None:
    viewer = await api.member("viewer", keyed=False)
    keyless = await api.member(keyed=False)

    outsider = await api.start(SEED.outsider_profile, strategy_version=9)
    read_only = await api.start(viewer, strategy_version=9)
    no_key = await api.start(keyless, strategy_version=9)
    _spend_all(api.person)
    old = await api.start(strategy_version=9)
    over = await api.start()

    assert _error(outsider) == (404, "NOT_FOUND")
    assert _error(read_only) == (403, "AUTHORIZATION_ERROR")
    assert _error(no_key) == (409, "MISSING_API_KEY")
    assert _error(old) == (409, "STRATEGY_CHANGED")
    assert _error(over) == (429, "RATE_LIMIT_EXCEEDED")
    assert over.json()["error"]["message"] == "Too many term suggestions. Try again in a minute."
    for response in (
        await api.read(viewer),
        await api.decide(uuid4(), (0, "accepted"), who=viewer),
    ):
        assert _error(response) == (403, "AUTHORIZATION_ERROR")
    assert _error(await api.read(SEED.outsider_profile)) == (404, "NOT_FOUND")
    assert await api.runs() == []


async def test_only_the_deployment_key_is_409(api: _Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")

    response = await api.start(await api.member(keyed=False))

    assert _error(response) == (409, "MISSING_API_KEY")
    assert "gent-started" not in response.json()["error"]["message"]
    assert (await api.runs(), api.kicked) == ([], [])


async def test_the_project_key_starts_a_run(api: _Api) -> None:
    async with api.factory() as db:
        await LlmConnectionService(db).create_project(
            project_id=api.project_id,
            created_by=SEED.primary_profile,
            payload=ProjectConnectionCreateRequest(
                provider="openai", label="k", api_key=SecretStr("sk-project")
            ),
        )
        await db.commit()

    response = await api.start(await api.member(keyed=False))

    assert response.status_code == 202, response.text
    (run,) = response.json()["data"]["runs"]
    assert (run["status"], run["concept_id"], run["model"]) == ("running", "c1", None)
    assert [str(i) for i in api.kicked] == [run["id"]]


async def test_an_unknown_concept_is_strategy_changed(api: _Api) -> None:
    response = await api.start(concept_id="gone")

    assert _error(response) == (409, "STRATEGY_CHANGED")
    assert not response.json()["error"].get("details")
    assert await api.runs() == []


async def test_the_same_request_runs_once(api: _Api) -> None:
    request_id = str(uuid4())

    first = await api.started(request_id=request_id)
    again = await api.started(request_id=request_id)
    await api.claim(first)
    claimed = await api.start(request_id=request_id)

    assert claimed.status_code == 202, claimed.text
    assert (first, api.kicked) == (again, [first, first])
    assert [r.id for r in await api.runs()] == [first]


async def test_two_people_press_at_once_and_one_run_starts(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = await api.member()
    both = asyncio.Barrier(2)
    close_expired = SearchSuggestionRepository.close_expired

    async def together(self: SearchSuggestionRepository, *args: Any) -> None:
        async with asyncio.timeout(5):
            await both.wait()
        await close_expired(self, *args)

    monkeypatch.setattr(SearchSuggestionRepository, "close_expired", together)

    responses = await asyncio.gather(api.start(), api.start(other))

    assert [r.status_code for r in responses] == [202, 202], [r.text for r in responses]
    (run,) = await api.runs()
    for response in responses:
        assert [r["id"] for r in response.json()["data"]["runs"]] == [str(run.id)]


async def _choose_engine(
    api: _Api, *, model: str = _MODEL, provider: str = "openai", connection_id: str | None = None
) -> None:
    await api.sql(
        "INSERT INTO public.user_project_engines "
        "(user_id, project_id, provider, model, connection_id) "
        "VALUES (:uid, :pid, :provider, :model, CAST(:connection AS uuid))",
        uid=str(api.person),
        provider=provider,
        model=model,
        connection=connection_id,
    )


async def test_an_engine_changed_since_the_page_was_read_gets_nothing(api: _Api) -> None:
    await _choose_engine(api, model=_OTHER_MODEL)

    refused = await api.start()

    assert _error(refused) == (409, "ENGINE_CHANGED")
    assert (await api.runs(), api.kicked) == ([], [])
    now = (await api.read()).json()["data"]
    assert (now["model"], now["engine"] != api.engine) == ("GPT-5.6 Sol", True)
    assert (await api.start(engine=now["engine"])).status_code == 202
    # The refused press spent nothing.
    assert units_left(SUGGESTIONS, "suggest", api.person) == SUGGESTIONS.amount - 1


async def test_another_host_of_the_same_model_is_another_engine(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def usable(*_args: Any) -> object:
        return object()

    monkeypatch.setattr(engine_credentials, "owned_user_connection", usable)
    host = str(uuid4())

    async def on_host(*_args: Any) -> LlmTarget:
        return LlmTarget(provider="openai_compatible", model="m", connection_id=host)

    monkeypatch.setattr(engine_credentials, "resolve_engine", on_host)
    first = (await api.read()).json()["data"]["engine"]
    assert host not in first
    host = str(uuid4())

    assert _error(await api.start(engine=first)) == (409, "ENGINE_CHANGED")
    assert await api.runs() == []


async def test_a_run_already_there_is_answered_whatever_the_engine_is_now(api: _Api) -> None:
    """Nothing more is sent for it, so there is nothing to refuse."""
    request_id = str(uuid4())
    run_id = await api.started(request_id=request_id)
    await _choose_engine(api, model=_OTHER_MODEL)

    response = await api.start(request_id=request_id)

    assert response.status_code == 202, response.text
    assert [r.id for r in await api.runs()] == [run_id]


async def test_the_hour_has_a_limit_too(api: _Api) -> None:
    for _ in range(SUGGESTIONS_HOURLY.amount):
        spend(SUGGESTIONS_HOURLY, "suggest", api.person)

    response = await api.start()

    assert _error(response) == (429, "RATE_LIMIT_EXCEEDED")
    assert await api.runs() == []


async def test_the_sixth_new_run_in_a_minute_is_refused(api: _Api) -> None:
    for _ in range(5):
        await api.done()

    sixth = await api.start()

    assert _error(sixth) == (429, "RATE_LIMIT_EXCEEDED")
    assert len(await api.runs()) == 5


async def test_a_run_already_there_spends_no_quota(api: _Api) -> None:
    request_id = str(uuid4())
    await api.started(request_id=request_id)

    other_request = await api.start()
    repeat = await api.start(request_id=request_id, strategy_version=9)

    assert (other_request.status_code, repeat.status_code) == (202, 202)
    assert units_left(SUGGESTIONS, "suggest", api.person) == 4


async def test_no_worker_is_503_and_stores_nothing(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)

    response = await api.start()

    assert _error(response) == (503, "SERVICE_UNAVAILABLE")
    assert await api.runs() == []
    assert units_left(SUGGESTIONS, "suggest", api.person) == 5


async def test_a_refused_enqueue_closes_the_run(api: _Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(endpoint, "kick_search_suggestion", AsyncMock(return_value=False))

    response = await api.start()

    assert _error(response) == (503, "SERVICE_UNAVAILABLE")
    (run,) = await api.runs()
    assert (run.outcome, run.error_code) == ("failed", "STOPPED")


@pytest.mark.parametrize("by", ["the_same_request", "another_person"])
async def test_a_refused_second_enqueue_leaves_a_queued_run_open(
    api: _Api, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    request_id = str(uuid4())
    run_id = await api.started(request_id=request_id)
    other = await api.member()
    monkeypatch.setattr(endpoint, "kick_search_suggestion", AsyncMock(return_value=False))

    if by == "another_person":
        response = await api.start(other)
    else:
        response = await api.start(request_id=request_id)

    assert response.status_code == 202, response.text
    assert [r["status"] for r in response.json()["data"]["runs"]] == ["running"]
    await api.claim(run_id)  # its first message still runs it


async def test_a_refused_enqueue_leaves_a_claimed_run_alone(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    close_unqueued = endpoint.close_unqueued

    async def claimed_meanwhile(db: AsyncSession, project_id: UUID, refused: UUID) -> bool:
        await api.claim(refused)
        return await close_unqueued(db, project_id, refused)

    monkeypatch.setattr(endpoint, "kick_search_suggestion", AsyncMock(return_value=False))
    monkeypatch.setattr(endpoint, "close_unqueued", claimed_meanwhile)

    response = await api.start()

    assert response.status_code == 202, response.text
    assert [r["status"] for r in response.json()["data"]["runs"]] == ["running"]
    (run,) = await api.runs()
    await api.finish(run.id)
    (run,) = await api.runs()
    assert run.outcome == "done"


@pytest.mark.parametrize("sends_question", [True, False])
async def test_the_start_stores_what_the_page_said(api: _Api, sends_question: bool) -> None:
    request_id = str(uuid4())

    await api.started(request_id=request_id, sends_question=sends_question)

    (run,) = await api.runs()
    assert (str(run.request_id), run.created_by) == (request_id, api.person)
    assert (run.concept_id, run.strategy_version) == ("c1", 1)
    assert run.sends_question is sends_question
    assert (run.engine["provider"], run.engine["model"]) == ("openai", _MODEL)
    assert run.prompt == {"name": search_terms.NAME, "version": search_terms.VERSION}


# =================== THE STATE ===================


@pytest.mark.parametrize(("made_by", "label"), [(_MODEL, "GPT-5.6 Luna"), ("gpt-gone", "gpt-gone")])
async def test_a_run_names_the_model_that_made_it(
    api: _Api, monkeypatch: pytest.MonkeyPatch, made_by: str, label: str
) -> None:
    await api.done(snapshot={"engine": {"provider": "openai", "model": made_by}})
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", _OTHER_MODEL)

    data = (await api.read()).json()["data"]

    assert (data["model"], data["engine_problem"]) == ("GPT-5.6 Sol", None)
    (run,) = data["runs"]
    assert (run["status"], run["model"]) == ("done", label)
    first = run["candidates"][0]
    assert (first["index"], first["count"]["count"], first["decision"]) == (0, 7, None)
    assert [c["term"]["text"] for c in run["candidates"]] == ["zzcandidate", "zzsecond"]


async def test_a_stalled_run_reads_stopped(api: _Api) -> None:
    await api.started()
    await api.sql(
        "UPDATE public.search_suggestion_runs SET deadline = clock_timestamp() "
        "WHERE project_id = :pid"
    )

    (run,) = (await api.read()).json()["data"]["runs"]

    assert (run["status"], run["error_code"]) == ("failed", "STOPPED")


@pytest.mark.parametrize(
    "problem",
    ["MISSING_API_KEY", "ENGINE_RETIRED", "OWN_ENGINE_RETIRED", "LLM_ENDPOINT_UNAVAILABLE"],
)
async def test_the_state_tells_each_engine_problem(
    api: _Api, monkeypatch: pytest.MonkeyPatch, problem: str
) -> None:
    who = api.person
    if problem == "MISSING_API_KEY":
        who = await api.member(keyed=False)
    elif problem == "ENGINE_RETIRED":
        await api.sql(
            "UPDATE public.projects SET settings = settings || CAST("
            """'{"llm_engine": {"provider": "openai", "model": "gpt-gone"}}' AS jsonb) """
            "WHERE id = :pid"
        )
    elif problem == "OWN_ENGINE_RETIRED":
        await api.sql(
            "INSERT INTO public.user_project_engines (user_id, project_id, provider, model) "
            "VALUES (:uid, :pid, 'openai', 'gpt-gone')",
            uid=str(who),
        )
    else:
        # A choice whose host connection went between its resolution and its use.
        async def vanished(*_args: Any) -> LlmTarget:
            return LlmTarget(provider="openai_compatible", model="m", connection_id=str(uuid4()))

        monkeypatch.setattr(engine_credentials, "resolve_engine", vanished)

    response = await api.read(who)

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert (data["engine_problem"], data["model"], data["engine"]) == (problem, None, None)


async def test_the_state_tells_whether_the_question_goes(api: _Api) -> None:
    on = (await api.read()).json()["data"]["sends_question"]
    await api.sql(
        "UPDATE public.projects SET settings = settings || "
        """CAST('{"ai_context": {"picots": false}}' AS jsonb) WHERE id = :pid"""
    )
    off = (await api.read()).json()["data"]["sends_question"]

    assert (on, off) == (True, False)


# =================== THE DECISIONS ===================


async def test_a_decision_is_recorded_once(api: _Api) -> None:
    run_id = await api.done()

    first = await api.decide(run_id, (0, "accepted"), (1, "dismissed"))
    again = await api.decide(run_id, (0, "accepted"), (1, "dismissed"))

    assert (first.status_code, again.status_code) == (200, 200), first.text
    assert first.json()["data"] == again.json()["data"]
    assert [c["decision"] for c in first.json()["data"]["candidates"]] == ["accepted", "dismissed"]
    assert await api.decisions() == [(0, "accepted", api.person), (1, "dismissed", api.person)]


@pytest.mark.parametrize("first", ["accepted", "dismissed"])
async def test_accepted_by_one_and_dismissed_by_another_reads_accepted(
    api: _Api, first: str
) -> None:
    run_id = await api.done()
    other = await api.member("manager", keyed=False)
    second = "dismissed" if first == "accepted" else "accepted"

    await api.decide(run_id, (0, first))
    response = await api.decide(run_id, (0, second), who=other)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["candidates"][0]["decision"] == "accepted"
    (run,) = (await api.read()).json()["data"]["runs"]
    assert [c["decision"] for c in run["candidates"]] == ["accepted", None]


async def test_an_unknown_candidate_records_nothing(api: _Api) -> None:
    run_id = await api.done()

    response = await api.decide(run_id, (0, "accepted"), (2, "accepted"))

    assert _error(response) == (422, "VALIDATION_ERROR")
    assert await api.decisions() == []


async def test_a_run_of_another_project_is_404(api: _Api) -> None:
    run_id = await api.done()
    async with throwaway_project(api.factory) as other:
        await api.sql(
            "INSERT INTO public.project_members (id, project_id, user_id, role) "
            "VALUES (gen_random_uuid(), :other, :uid, 'reviewer')",
            other=str(other),
            uid=str(api.person),
        )
        url = f"/api/v1/projects/{other}/search-strategy/suggestions/{run_id}/decisions"
        response = await api.client.post(
            url, json={"decisions": [{"candidate": 0, "verdict": "accepted"}]}
        )

    assert _error(response) == (404, "NOT_FOUND")
    assert await api.decisions() == []


async def test_a_decision_changes_no_strategy(api: _Api) -> None:
    run_id = await api.done()

    await api.decide(run_id, (0, "accepted"))

    async with api.factory() as db:
        version = await db.scalar(
            text("SELECT row_version FROM public.search_strategies WHERE project_id = :pid"),
            {"pid": str(api.project_id)},
        )
    assert version == 1


async def test_no_text_is_logged(api: _Api, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG), capture_logs() as logs:
        run_id = await api.done()
        refused = await api.start(concept_id="c2", strategy_version=9)
        await api.decide(run_id, (0, "accepted"))
        unknown = await api.decide(run_id, (7, "accepted"))

    assert (refused.status_code, unknown.status_code) == (409, 422)
    told = f"{logs!r} {caplog.text} {refused.text} {unknown.text}".lower()
    assert "zz" not in told
