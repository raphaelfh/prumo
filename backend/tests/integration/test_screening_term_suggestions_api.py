"""Suggested key terms over HTTP: who may ask, what they may see and when, and Use.

Every project is committed and every request has a session of its own, as in production.
Nothing reaches a model or a queue.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import screening_terms as endpoint
from app.core.config import settings
from app.core.deps import get_db
from app.main import app
from app.repositories.screening_term_repository import ScreeningTermRunRepository
from app.schemas.llm_connection import UserConnectionCreateRequest
from app.schemas.screening_terms import TermSuggestionChoice
from app.services import screening_term_suggestions as suggestions
from app.services.llm_connection_service import LlmConnectionService
from app.services.search.quotas import KEY_TERMS, KEY_TERMS_HOURLY, spend
from app.worker import queue_health
from app.worker.tasks.screening_term_tasks import (
    kick_screening_terms,
    run_screening_terms_task,
)
from tests.fakes.queue import published
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.term_suggestions import ADULTS, ADULTS_ID, TermScene, term_scene

_MODEL = "gpt-5.6-luna"
_ONE = {
    "term": "zzaphasia",
    "criterion_id": ADULTS_ID,
    "criterion_text": ADULTS,
    "side": "include",
    "reason": "zzreason",
    "count": 41,
}
_CANDIDATES = [_ONE, _ONE | {"term": "zzdysphasia", "count": 3}]


class _Api:
    def __init__(self, scene: TermScene, client: AsyncClient) -> None:
        self.scene, self.client = scene, client
        self.kicked: list[UUID] = []
        self.engine: str | None = None
        self.sessions: list[AsyncSession] = []

    def url(self, record: UUID | None, what: str = "term-suggestions") -> str:
        if record is None:
            return f"/api/v1/projects/{self.scene.project_id}/screening/{what}"
        return f"/api/v1/screening/assignments/{record}/{what}"

    async def _ask(self, method: str, url: str, who: UUID | None, body: Any = None) -> Response:
        headers = {"x-test-profile": str(who or self.scene.ana)}
        return await self.client.request(method, url, json=body, headers=headers)

    async def read(self, who: UUID | None = None, record: UUID | None = None) -> Response:
        return await self._ask("GET", self.url(record), who)

    async def state(self, who: UUID | None = None, record: UUID | None = None) -> dict[str, Any]:
        response = await self.read(who, record)
        assert response.status_code == 200, response.text
        return response.json()["data"]

    async def start(
        self, who: UUID | None = None, record: UUID | None = None, **changes: Any
    ) -> Response:
        body = {"request_id": str(uuid4()), "engine_token": self.engine} | changes
        return await self._ask("POST", self.url(record), who, body)

    async def done(self, who: UUID | None = None) -> UUID:
        """A run of the person's that ended with two candidates."""
        response = await self.start(who)
        assert response.status_code == 202, response.text
        run_id = self.kicked[-1]
        async with self.scene.factory() as db:
            assert await ScreeningTermRunRepository(db).finish(
                self.scene.project_id,
                who or self.scene.ana,
                run_id,
                outcome="done",
                candidates=_CANDIDATES,
            )
            await db.commit()
        return run_id

    async def choose(
        self,
        run_id: UUID,
        choice: str,
        candidate: int = 0,
        *,
        who: UUID | None = None,
        record: UUID | None = None,
    ) -> Response:
        return await self._ask(
            "POST",
            f"{self.url(record)}/{run_id}/choices",
            who,
            {"candidate": candidate, "choice": choice},
        )

    async def terms(self, who: UUID | None = None, record: UUID | None = None) -> list[Any]:
        response = await self._ask("GET", self.url(record, "terms"), who)
        assert response.status_code == 200, response.text
        return response.json()["data"]["terms"]

    async def words(self, who: UUID | None = None, record: UUID | None = None) -> list[str]:
        return [term["text"] for term in await self.terms(who, record)]

    async def kinds(self) -> list[str]:
        return [row.kind for row in await self.scene.rows()]

    async def answer(self, who: UUID, record: UUID) -> UUID:
        async with self.scene.factory() as db:
            answer_id = await add_decision(db, record, who, "include")
            await db.commit()
        return answer_id

    async def give_key(self, who: UUID) -> None:
        async with self.scene.factory() as db:
            await LlmConnectionService(db).create_user(
                user_id=who,
                payload=UserConnectionCreateRequest(
                    provider="openai", label="k", api_key=SecretStr("sk-own")
                ),
            )
            await db.commit()


@pytest.fixture(autouse=True)
def _engine_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "LLM_PROVIDER", "openai")
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", _MODEL)
    for name in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
        monkeypatch.setattr(settings, name, None)


@pytest_asyncio.fixture
async def api(session_factory: Factory, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[_Api]:
    async with term_scene(session_factory) as scene:
        try:
            async with (
                session_factory() as unused,
                client_as(str(scene.ana), unused) as client,
            ):
                made = _Api(scene, client)

                async def per_request() -> AsyncGenerator[AsyncSession, None]:
                    async with session_factory() as session:
                        made.sessions.append(session)
                        yield session

                async def kick(run_id: UUID) -> bool:
                    made.kicked.append(run_id)
                    return True

                app.dependency_overrides[get_db] = per_request
                client.headers["Authorization"] = f"Bearer {uuid4().hex}"
                monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
                monkeypatch.setattr(endpoint, "kick_screening_terms", kick)
                for person in (scene.ana, scene.bia):
                    await made.give_key(person)
                async with session_factory() as db:
                    await set_policy(db, scene.project_id, title_abstract="two_people")
                    await db.commit()
                made.engine = (await made.state())["engine_token"]
                yield made
        finally:
            app.dependency_overrides.clear()


def _error(response: Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


# =================== THE START ===================


async def test_a_viewer_and_a_stranger_get_403_everywhere(api: _Api) -> None:
    run_id = await api.done()
    viewer = await committed_member(api.scene.factory, api.scene.project_id, "viewer")

    for who in (viewer, SEED.outsider_profile):
        for record in (None, api.scene.records[0]):
            for response in (
                await api.read(who, record),
                await api.start(who, record),
                await api.choose(run_id, "used", who=who, record=record),
            ):
                assert response.status_code == 403, response.text
    assert await api.kinds() == []


async def test_only_the_deployments_key_is_409(api: _Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")
    keyless = await committed_member(api.scene.factory, api.scene.project_id)

    state = await api.state(keyless)

    assert (state["engine_problem"], state["model"], state["engine_token"]) == (
        "MISSING_API_KEY",
        None,
        None,
    )
    assert _error(await api.start(keyless)) == (409, "MISSING_API_KEY")
    assert await api.scene.runs() == []


async def test_a_start_stores_the_run_and_queues_it(api: _Api) -> None:
    response = await api.start()

    assert response.status_code == 202, response.text
    (run,) = await api.scene.runs()
    data = response.json()["data"]
    assert (data["answer_first"], data["missing"], data["model"]) == (False, None, "GPT-5.6 Luna")
    assert (data["run"]["id"], data["run"]["status"]) == (str(run.id), "running")
    assert (api.kicked, run.created_by) == ([run.id], api.scene.ana)
    assert run.criteria_hash and run.generation_snapshot is None


async def test_another_engine_than_the_page_named_gets_nothing(api: _Api) -> None:
    assert _error(await api.start(engine_token="another")) == (409, "ENGINE_CHANGED")
    assert (await api.scene.runs(), api.kicked) == ([], [])
    assert units_left(KEY_TERMS, "key_terms", api.scene.ana) == KEY_TERMS.amount


@pytest.mark.parametrize("missing", ["criteria", "ai_switch"])
async def test_without_criteria_or_the_switch_nothing_starts(api: _Api, missing: str) -> None:
    if missing == "criteria":
        await api.scene.criteria(exclusion=())
    else:
        await api.scene.switch_protocol_off()

    assert (await api.state())["missing"] == missing
    assert _error(await api.start()) == (409, "SCREENING_AI_NO_PROTOCOL")
    assert await api.scene.runs() == []


async def test_a_queue_that_is_down_is_503_and_stores_nothing(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)

    assert _error(await api.start()) == (503, "SERVICE_UNAVAILABLE")
    assert await api.scene.runs() == []
    assert units_left(KEY_TERMS, "key_terms", api.scene.ana) == KEY_TERMS.amount


async def test_a_refused_enqueue_closes_the_run(api: _Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(endpoint, "kick_screening_terms", AsyncMock(return_value=False))

    assert _error(await api.start()) == (503, "SERVICE_UNAVAILABLE")
    (run,) = await api.scene.runs()
    assert (run.outcome, run.error_code) == ("failed", "STOPPED")


@pytest.mark.parametrize("quota", [KEY_TERMS, KEY_TERMS_HOURLY], ids=["minute", "hour"])
async def test_over_the_quota_is_429(api: _Api, quota: Any) -> None:
    for _ in range(quota.amount):
        spend(quota, "key_terms", api.scene.ana)

    assert _error(await api.start()) == (429, "RATE_LIMIT_EXCEEDED")
    assert await api.scene.runs() == []


async def test_the_same_request_and_a_second_start_answer_with_the_open_run(api: _Api) -> None:
    request_id = str(uuid4())
    await api.start(request_id=request_id)

    again = await api.start(request_id=request_id)
    second = await api.start()
    await api.start(api.scene.bia, request_id=request_id)

    first, bias = await api.scene.runs()
    assert (first.created_by, bias.created_by) == (api.scene.ana, api.scene.bia)
    for response in (again, second):
        assert (response.status_code, response.json()["data"]["run"]["id"]) == (202, str(first.id))
    assert units_left(KEY_TERMS, "key_terms", api.scene.ana) == KEY_TERMS.amount - 1


async def test_a_run_past_its_deadline_reads_stopped_and_another_starts(api: _Api) -> None:
    await api.start()
    await api.scene.sql(
        "UPDATE public.screening_term_runs SET deadline = clock_timestamp() WHERE project_id = :pid"
    )

    run = (await api.state())["run"]
    assert (run["status"], run["error_code"]) == ("failed", "STOPPED")

    assert (await api.start()).status_code == 202
    old, new = await api.scene.runs()
    assert (old.outcome, new.outcome) == ("failed", None)


async def test_every_call_to_redis_is_off_the_loop_with_no_transaction_open(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    here, seen = threading.get_ident(), []

    def watched(name: str, real: Callable[..., Any]) -> Callable[..., Any]:
        def call(*args: Any) -> Any:
            seen.append((name, threading.get_ident() != here, api.sessions[-1].in_transaction()))
            return real(*args)

        return call

    monkeypatch.setattr(
        queue_health, "is_worker_alive", watched("probe", queue_health.is_worker_alive)
    )
    monkeypatch.setattr(suggestions, "spend", watched("spend", spend))
    monkeypatch.setattr(endpoint, "kick_screening_terms", kick_screening_terms)
    monkeypatch.setattr(
        run_screening_terms_task, "apply_async", published(watched("kick", lambda _run_id: None))
    )

    assert (await api.start()).status_code == 202
    assert seen == [(name, True, False) for name in ("probe", "spend", "spend", "kick")]


# =================== NEVER BESIDE AN UNANSWERED RECORD ===================


async def test_beside_an_unanswered_record_only_answer_first_is_told(api: _Api) -> None:
    run_id = await api.done()
    ana, record = api.scene.ana, api.scene.records[0]
    kicked = list(api.kicked)

    async def assert_closed() -> None:
        response = await api.read(record=record)
        data = response.json()["data"]
        assert data.pop("answer_first") is True
        assert not any(data.values()), data
        for refused in (
            await api.start(record=record),
            await api.choose(run_id, "used", record=record),
            await api.choose(uuid4(), "used", record=record),
        ):
            assert _error(refused) == (409, "ANSWER_FIRST")
            assert not refused.json()["error"].get("details")
            assert "zz" not in refused.text and str(run_id) not in refused.text

    await assert_closed()
    await api.answer(api.scene.bia, record)  # a colleague's answer is not mine
    await assert_closed()
    answer_id = await api.answer(ana, record)
    data = await api.state(record=record)
    assert (data["answer_first"], data["run"]["id"]) == (False, str(run_id))
    assert [c["text"] for c in data["run"]["candidates"]] == ["zzaphasia", "zzdysphasia"]
    async with api.scene.factory() as db:
        await withdraw_decision(db, record, ana, answer_id)
        await db.commit()
    await assert_closed()

    assert (await api.kinds(), api.kicked, len(await api.scene.runs())) == ([], kicked, 1)


async def test_a_record_that_is_not_live_is_404(api: _Api) -> None:
    run_id = await api.done()
    record = api.scene.records[0]
    await api.answer(api.scene.ana, record)
    await api.scene.sql(
        "UPDATE public.articles SET project_id = :other WHERE id = :aid",
        other=str(SEED.primary_project),
        aid=str(api.scene.articles[0]),
    )
    try:
        responses = [
            await api.read(record=record),
            await api.start(record=record),
            await api.choose(run_id, "used", record=record),
        ]
    finally:
        await api.scene.sql(
            "UPDATE public.articles SET project_id = :pid WHERE id = :aid",
            aid=str(api.scene.articles[0]),
        )

    assert [response.status_code for response in responses] == [404] * 3


async def test_a_colleagues_run_is_never_served_nor_chosen_from(api: _Api) -> None:
    run_id = await api.done()
    manager = SEED.primary_profile

    for who in (api.scene.bia, manager):
        assert (await api.state(who))["run"] is None
        foreign = await api.choose(run_id, "used", who=who)
        missing = await api.choose(uuid4(), "used", who=who)
        assert _error(foreign) == _error(missing) == (404, "NOT_FOUND")
        assert foreign.json()["error"]["message"] == missing.json()["error"]["message"]
    assert await api.kinds() == []


# =================== USE AND DISMISS ===================


async def test_a_candidate_tells_its_criterion_reason_and_count(api: _Api) -> None:
    await api.done()

    (first, second) = (await api.state())["run"]["candidates"]

    assert first == {
        "index": 0,
        "text": "zzaphasia",
        "criterion_id": ADULTS_ID,
        "criterion_text": ADULTS,
        "side": "include",
        "reason": "zzreason",
        "count": 41,
    }
    assert second["index"] == 1


async def test_use_twice_gives_one_term_from_the_ai(api: _Api) -> None:
    run_id = await api.done()

    first = await api.choose(run_id, "used")
    again = await api.choose(run_id, "used")

    for response in (first, again):
        assert response.status_code == 200, response.text
        assert [c["index"] for c in response.json()["data"]["run"]["candidates"]] == [1]
    (term,) = [term for term in await api.terms() if term["mine"]]
    assert (term["text"], term["origin"], term["criterion_id"]) == ("zzaphasia", "ai", ADULTS_ID)
    assert "zzaphasia" not in await api.words(api.scene.bia)


async def test_a_word_added_by_hand_after_the_run_stays_one_term(api: _Api) -> None:
    run_id = await api.done()
    added = await api._ask(
        "POST",
        api.url(None, "terms"),
        None,
        {"text": "ZZaphasia", "criterion_id": ADULTS_ID},
    )
    assert added.status_code == 200, added.text

    response = await api.choose(run_id, "used")

    assert [c["index"] for c in response.json()["data"]["run"]["candidates"]] == [1]
    (term,) = [term for term in await api.terms() if term["mine"]]
    assert (term["text"], term["origin"]) == ("ZZaphasia", "person")
    rows = await api.scene.rows()
    assert [row.kind for row in rows] == ["added", "used"]
    assert (rows[1].term_id, rows[1].run_id, rows[1].candidate) == (rows[0].term_id, run_id, 0)


async def test_use_beside_a_record_that_waits_is_not_shown_to_the_colleague(api: _Api) -> None:
    run_id = await api.done()
    ana, bia = api.scene.ana, api.scene.bia
    waiting, revealed, _ = api.scene.records
    await api.answer(ana, waiting)
    for who in (ana, bia):
        await api.answer(who, revealed)

    await api.choose(run_id, "used", record=waiting)

    assert "zzaphasia" in await api.words(ana, waiting)
    for record in (None, waiting, revealed):
        assert "zzaphasia" not in await api.words(bia, record)
    await api.answer(bia, waiting)
    assert "zzaphasia" in await api.words(bia, waiting)


async def test_use_after_its_criterion_was_reworded_keeps_the_old_words(api: _Api) -> None:
    run_id = await api.done()
    await api.scene.criteria("Adults after a stroke")

    response = await api.choose(run_id, "used")

    assert response.status_code == 200, response.text
    (term,) = [term for term in await api.terms() if term["mine"]]
    assert (term["criterion_id"], term["criterion_text"]) == (ADULTS_ID, ADULTS)


async def test_dismiss_and_undo_are_the_persons_own_and_stored_once(api: _Api) -> None:
    run_id = await api.done()

    async def open_after(choice: str) -> list[int]:
        response = await api.choose(run_id, choice)
        assert response.status_code == 200, response.text
        return [c["index"] for c in response.json()["data"]["run"]["candidates"]]

    assert await open_after("undismissed") == [0, 1]
    assert await open_after("dismissed") == [1]
    assert await open_after("dismissed") == [1]
    assert await open_after("undismissed") == [0, 1]
    assert await open_after("used") == [1]
    assert await open_after("dismissed") == [1]
    assert await api.kinds() == ["dismissed", "undismissed", "used"]


async def test_dismissals_at_the_same_moment_are_stored_once(api: _Api) -> None:
    run_id = await api.done()

    async def dismiss() -> None:
        async with api.scene.factory() as db:
            await suggestions.choose(
                db,
                project_id=api.scene.project_id,
                person_id=api.scene.ana,
                ref=None,
                run_id=run_id,
                body=TermSuggestionChoice(candidate=0, choice="dismissed"),
            )
            await db.commit()

    await asyncio.gather(*(dismiss() for _ in range(4)))
    assert await api.kinds() == ["dismissed"]


async def test_a_candidate_the_run_does_not_have_is_422(api: _Api) -> None:
    run_id = await api.done()

    assert _error(await api.choose(run_id, "used", 2)) == (422, "VALIDATION_ERROR")
    assert _error(await api.choose(run_id, "shared")) == (422, "VALIDATION_ERROR")
    assert await api.kinds() == []
