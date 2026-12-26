"""The run of a term suggestion: claim, one private call, the checks, one end.

Every project is committed: the run, its checks and its ledger row use sessions of their
own. No test reaches a model, NCBI or NLM.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID, uuid4

import httpx
import logfire
import pytest
import pytest_asyncio
from pydantic import SecretStr
from pydantic_ai import ModelResponse, ToolCallPart
from pydantic_ai.exceptions import (
    ContentFilterError,
    ModelAPIError,
    ModelHTTPError,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.factories import create_ledger_session_factory
from app.llm import extractor
from app.llm.extractor import (
    CallOptions,
    LlmUsage,
    UnfinishedReplyError,
    attach_failed_usage,
    extract_structured,
)
from app.llm.prompts import search_terms
from app.llm.provider import MissingLLMKeyError
from app.models.ai_usage_ledger import AiUsageLedger
from app.models.search_suggestion import SearchSuggestionRun
from app.repositories.search_suggestion_repository import SearchSuggestionRepository
from app.schemas.llm_connection import ProjectConnectionCreateRequest, UserConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.services.ai_usage_metering import LedgerSink
from app.services.llm_connection_service import ConnectionUnavailableError, LlmConnectionService
from app.services.llm_engine_service import EngineRetiredError
from app.services.search import suggestion_runner as runner
from app.services.search.strategy import save_strategy
from app.worker._model import model_for
from app.worker.tasks.search_suggestion_tasks import run_search_suggestion_task
from tests.fakes.recorded_llm import Call, RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import MeshStub, PubMedStub, memory_cache
from tests.integration.helpers.shared_fixtures import throwaway_project
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_ENGINE = LlmTarget(provider="openai", model="gpt-test")
_CLAUDE = LlmTarget(provider="anthropic", model="claude-sonnet-5-6")
_KNOWN = {"Heart Failure": "D006333"}
_REPLY = {"words": ["cardiac insufficiency"], "headings": ["heart failure", "Made Up"]}
_QUESTION = "Adults seen in zzclinic"
_SPENT = LlmUsage(prompt_tokens=100, completion_tokens=7, request_ids=["resp-1"])
_UNUSED = {"prompt_tokens": 0, "completion_tokens": 0, "request_ids": []}


def _strategy(name: str = "Zzpopulation", terms: tuple[str, ...] = ("zzterm",)) -> dict[str, Any]:
    words = [{"kind": "word", "text": term} for term in terms]
    return blocks(
        concepts=[
            {"id": "c1", "name": name, "terms": words},
            {"id": "c2", "name": "Zzoutcome", "terms": []},
        ]
    )


class _Suggestion:
    """A committed project with a strategy and a question, and the person who asks."""

    def __init__(self, factory: Factory, project_id: UUID, person: UUID) -> None:
        self.factory, self.project_id, self.person = factory, project_id, person
        self.mesh = MeshStub(_KNOWN)
        self.pubmed = PubMedStub()
        self.sink: Any = RecordingUsageSink()
        self.engine_error: Exception | None = None
        self.db: AsyncSession | None = None  # the session of the run under way
        self._version: int | None = None

    async def sql(self, statement: str, **params: Any) -> None:
        async with self.factory() as db:
            await db.execute(
                text(statement), {"pid": str(self.project_id), "uid": str(self.person)} | params
            )
            await db.commit()

    async def save(self, raw: dict[str, Any]) -> None:
        async with self.factory() as db:
            saved = await save_strategy(
                db,
                project_id=self.project_id,
                user_id=SEED.primary_profile,
                row_version=self._version,
                document=document(raw),
            )
        self._version = saved.row_version

    async def switch_question_off(self) -> None:
        await self.sql(
            "UPDATE public.projects SET settings = settings || "
            """CAST('{"ai_context": {"picots": false}}' AS jsonb) WHERE id = :pid"""
        )

    async def lose_role(self) -> None:
        await self.sql(
            "UPDATE public.project_members SET role = 'viewer' "
            "WHERE project_id = :pid AND user_id = :uid"
        )

    async def start(
        self, *, concept_id: str = "c1", engine: LlmTarget = _ENGINE, sends_question: bool = True
    ) -> UUID:
        async with self.factory() as db:
            run_id = await SearchSuggestionRepository(db).add(
                project_id=self.project_id,
                created_by=self.person,
                request_id=uuid4(),
                concept_id=concept_id,
                strategy_version=self._version or 1,
                sends_question=sends_question,
                engine=engine.model_dump(mode="json"),
                prompt={"name": search_terms.NAME, "version": search_terms.VERSION},
                queue_seconds=300,
            )
            await db.commit()
        assert run_id is not None
        return run_id

    def _stub_model(self) -> Callable[..., Awaitable[Any]]:
        async def build(target: LlmTarget, *, user_id: UUID, project_id: UUID) -> Any:
            assert (target, user_id, project_id) == (_ENGINE, self.person, self.project_id)
            if self.engine_error is not None:
                raise self.engine_error
            return TestModel(), "user_byok"

        return build

    async def run(self, run_id: UUID, llm: Any, *, model: Any = None) -> None:
        """``model``: from the session, the model seam; the stub one without it."""
        async with self.factory() as db:
            self.db = db
            await runner.run_suggestion(
                db,
                run_id,
                llm=llm,
                sink=self.sink,
                model_for=model(db) if model else self._stub_model(),
                mesh=self.mesh.client,
                open_client=self.pubmed.open,
                cache=memory_cache(),
            )

    async def read(self, run_id: UUID) -> SearchSuggestionRun:
        async with self.factory() as db:
            return (
                await db.scalars(
                    select(SearchSuggestionRun).where(SearchSuggestionRun.id == run_id)
                )
            ).one()

    async def ledger(self) -> list[AiUsageLedger]:
        async with self.factory() as db:
            rows = await db.scalars(
                select(AiUsageLedger).where(AiUsageLedger.project_id == self.project_id)
            )
            return list(rows)

    async def assert_nothing_sent(self, run_id: UUID, llm: RecordedLlm, code: str) -> None:
        row = await self.read(run_id)
        assert (row.outcome, row.error_code) == ("failed", code)
        assert row.generation_snapshot is None
        assert (llm.calls, self.mesh.calls, self.pubmed.calls) == ([], [], [])


@pytest_asyncio.fixture
async def ask(session_factory: Factory) -> AsyncIterator[_Suggestion]:
    async with throwaway_project(session_factory) as pid:
        made = _Suggestion(session_factory, pid, await committed_member(session_factory, pid))
        await made.sql(
            "UPDATE public.projects SET picots_config_ai_review = CAST(:picots AS jsonb) "
            "WHERE id = :pid",
            picots=json.dumps({"population": {"description": _QUESTION}}),
        )
        await made.save(_strategy())
        yield made


def _snapshot(row: SearchSuggestionRun) -> dict[str, Any]:
    assert row.generation_snapshot is not None
    return row.generation_snapshot


# =================== WHAT A RUN STORES ===================


async def test_a_run_stores_checked_candidates(ask: _Suggestion) -> None:
    run_id = await ask.start()
    llm = RecordedLlm(suggestions=_REPLY)

    await ask.run(run_id, llm)

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code) == ("done", None)
    assert row.finished_at is not None
    count = {"status": "counted", "count": 7, "skipped": False}
    heading = {"kind": "mesh", "heading": "Heart Failure", "descriptor": "D006333"}
    assert row.candidates == [
        {"term": heading | {"narrower": True}, "count": count},
        {"term": {"kind": "word", "text": "cardiac insufficiency"}, "count": count},
    ]
    assert (row.unknown_headings, row.unchecked_headings) == (1, 0)
    (call,) = llm.calls
    assert call.system_prompt == search_terms.SYSTEM_PROMPT
    concept = document(_strategy()).concepts[0]  # type: ignore[union-attr]
    assert call.user_prompt == search_terms.render_user_prompt(
        concept, ["Zzoutcome"], f"- Population: {_QUESTION}"
    )


async def test_a_finished_run_keeps_what_produced_it(ask: _Suggestion) -> None:
    run_id = await ask.start()

    await ask.run(run_id, RecordedLlm(suggestions=_REPLY, usage=_SPENT))

    snapshot = _snapshot(await ask.read(run_id))
    assert (snapshot["engine"]["provider"], snapshot["engine"]["model"]) == ("openai", "gpt-test")
    assert snapshot["prompt"] == {"name": search_terms.NAME, "version": search_terms.VERSION}
    assert snapshot["usage"] == {
        "prompt_tokens": 100,
        "completion_tokens": 7,
        "request_ids": ["resp-1"],
    }
    assert (snapshot["params"]["request_limit"], snapshot["params"]["total_tokens_limit"]) == (
        2,
        40_000,
    )
    assert (snapshot["strategy_version"], snapshot["concept_id"]) == (1, "c1")
    assert (snapshot["question_sent"], snapshot["key_scope"]) == (True, "user_byok")
    for told in ("zz", "cardiac", "heart failure"):
        assert told not in repr(snapshot).lower()


async def test_the_snapshot_names_the_version_that_was_read(ask: _Suggestion) -> None:
    run_id = await ask.start()
    await ask.save(_strategy(terms=("another",)))

    await ask.run(run_id, RecordedLlm())

    row = await ask.read(run_id)
    assert (row.strategy_version, _snapshot(row)["strategy_version"]) == (1, 2)


@pytest.mark.parametrize("end", ["ok", "failed", "before_the_call"])
async def test_the_ledger_gets_one_suggest_row(ask: _Suggestion, end: str) -> None:
    ask.sink = LedgerSink(create_ledger_session_factory(ask.factory.kw["bind"]))
    error = ModelAPIError("m", "down")
    attach_failed_usage(error, _SPENT)
    llm = RecordedLlm(usage=_SPENT, fail={search_terms.NAME: error} if end == "failed" else {})
    if end == "before_the_call":
        ask.engine_error = MissingLLMKeyError("no key")

    await ask.run(await ask.start(), llm)

    rows = await ask.ledger()
    if end == "before_the_call":
        assert rows == []
        return
    (row,) = rows
    assert (row.pass_kind, row.outcome, row.owner_id) == ("suggest", end, ask.person)
    assert (row.provider, row.model, row.key_scope) == ("openai", "gpt-test", "user_byok")
    assert (row.prompt_version, row.request_id) == (search_terms.VERSION, "resp-1")
    assert (row.prompt_tokens, row.completion_tokens) == (100, 7)
    assert (row.run_id, row.attempt_id) == (None, None)


async def test_only_repeats_is_nothing(ask: _Suggestion) -> None:
    run_id = await ask.start()

    await ask.run(run_id, RecordedLlm(suggestions={"words": ["ZZterm"], "headings": ["Made Up"]}))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code, row.candidates) == ("nothing", None, [])
    assert (row.unknown_headings, row.unchecked_headings) == (1, 0)


# =================== THE CALL ===================


async def test_the_call_is_private_and_bounded(ask: _Suggestion) -> None:
    limits: list[Any] = []

    class Spy(RecordedLlm):
        async def __call__(self, **kwargs: Any) -> Any:
            limits.append(kwargs["usage_limits"])
            return await super().__call__(**kwargs)

    llm = Spy()
    await ask.run(await ask.start(), llm)

    assert llm.calls[0].options == CallOptions(
        max_output_tokens=6_000,
        timeout_seconds=60,
        private=True,
        sdk_retries=False,
        complete_only=True,
    )
    assert [(limit.request_limit, limit.total_tokens_limit) for limit in limits] == [(2, 40_000)]


async def test_the_whole_call_has_its_own_time(
    ask: _Suggestion, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert (runner.CALL_SECONDS, runner.RUN_SECONDS) == (70, 150)
    monkeypatch.setattr(runner, "CALL_SECONDS", 0.05)
    run_id = await ask.start()

    async def cut(_call: Call) -> None:
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError as cancelled:
            attach_failed_usage(cancelled, _SPENT)  # as the real call does
            raise

    await ask.run(run_id, RecordedLlm(during=cut))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code) == ("failed", "TIMEOUT")
    assert _snapshot(row)["usage"] == {
        "prompt_tokens": 100,
        "completion_tokens": 7,
        "request_ids": ["resp-1"],
    }
    assert [entry.outcome for entry in ask.sink.entries] == ["failed"]


async def test_no_transaction_is_open_during_the_calls(ask: _Suggestion) -> None:
    seen: list[tuple[str, bool]] = []

    def look(who: str) -> None:
        assert ask.db is not None
        seen.append((who, ask.db.in_transaction()))

    async def in_the_call(_call: Call) -> None:
        look("model")

    ask.mesh = MeshStub(_KNOWN, during=lambda: look("mesh"))
    ask.pubmed = PubMedStub(during=lambda: look("pubmed"))

    await ask.run(await ask.start(), RecordedLlm(suggestions=_REPLY, during=in_the_call))

    assert {who for who, _open in seen} == {"model", "mesh", "pubmed"}
    assert not any(is_open for _who, is_open in seen)


# =================== WHOSE KEY ===================


async def test_the_job_never_uses_the_deployment_key(
    ask: _Suggestion, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")
    async with ask.factory() as db:
        own = await LlmConnectionService(db).create_user(
            user_id=ask.person,
            payload=UserConnectionCreateRequest(
                provider="openai", label="k", api_key=SecretStr("sk-own")
            ),
        )
        await db.commit()
    run_id = await ask.start()
    async with ask.factory() as db:
        await LlmConnectionService(db).delete_user(user_id=ask.person, connection_id=own.id)
        await db.commit()
    llm = RecordedLlm()

    await ask.run(run_id, llm, model=lambda db: model_for(db, allow_global_key=False))

    await ask.assert_nothing_sent(run_id, llm, "MISSING_API_KEY")


@pytest.fixture
def deployment_keys(monkeypatch: pytest.MonkeyPatch) -> RecordedLlm:
    """Every Claude key of the deployment is live; the task's model call is recorded."""
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "sk-everybody")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-drafts")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 10)
    llm = RecordedLlm()
    monkeypatch.setattr(extractor, "extract_structured", llm)
    return llm


async def test_the_task_itself_refuses_the_deployment_key(
    ask: _Suggestion, deployment_keys: RecordedLlm
) -> None:
    run_id = await ask.start(engine=_CLAUDE)

    await asyncio.to_thread(run_search_suggestion_task.apply, args=[str(run_id)])

    await ask.assert_nothing_sent(run_id, deployment_keys, "MISSING_API_KEY")
    assert await ask.ledger() == []


async def test_the_task_itself_runs_on_the_project_key(
    ask: _Suggestion, deployment_keys: RecordedLlm
) -> None:
    async with ask.factory() as db:
        await LlmConnectionService(db).create_project(
            project_id=ask.project_id,
            created_by=SEED.primary_profile,
            payload=ProjectConnectionCreateRequest(
                provider="anthropic", label="k", api_key=SecretStr("sk-project")
            ),
        )
        await db.commit()
    run_id = await ask.start(engine=_CLAUDE)

    # An empty reply: nothing is left to ask MeSH or PubMed.
    await asyncio.to_thread(run_search_suggestion_task.apply, args=[str(run_id)])

    assert (await ask.read(run_id)).outcome == "nothing"
    assert len(deployment_keys.calls) == 1
    assert [(r.pass_kind, r.key_scope) for r in await ask.ledger()] == [
        ("suggest", "project_shared")
    ]


# =================== WHAT IS SENT ===================


async def test_with_the_switch_off_no_question_is_sent(ask: _Suggestion) -> None:
    run_id = await ask.start()
    await ask.switch_question_off()
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    assert "review_question" not in llm.calls[0].user_prompt
    assert _QUESTION not in llm.calls[0].user_prompt
    assert _snapshot(await ask.read(run_id))["question_sent"] is False


async def test_what_the_page_did_not_announce_is_not_sent(ask: _Suggestion) -> None:
    run_id = await ask.start(sends_question=False)
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    assert "review_question" not in llm.calls[0].user_prompt
    assert _QUESTION not in llm.calls[0].user_prompt
    assert _snapshot(await ask.read(run_id))["question_sent"] is False


async def test_a_concept_renamed_after_the_start_goes_by_its_new_name(ask: _Suggestion) -> None:
    run_id = await ask.start()
    await ask.save(_strategy(name="Zzrenamed"))
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    assert '"concept": "Zzrenamed"' in llm.calls[0].user_prompt
    assert "Zzpopulation" not in llm.calls[0].user_prompt


async def test_a_concept_with_no_term_can_be_asked_about(ask: _Suggestion) -> None:
    await ask.save(_strategy(terms=()))
    run_id = await ask.start()

    await ask.run(run_id, RecordedLlm(suggestions=_REPLY))

    assert (await ask.read(run_id)).outcome == "done"


# =================== WHAT CHANGED SINCE THE START ===================


async def test_a_role_lost_after_the_start_sends_nothing(ask: _Suggestion) -> None:
    run_id = await ask.start()
    await ask.lose_role()
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    await ask.assert_nothing_sent(run_id, llm, "ACCESS_LOST")


@pytest.mark.parametrize("reply", [_REPLY, {"words": [], "headings": []}], ids=["terms", "empty"])
@pytest.mark.parametrize("how", ["viewer", "removed"])
async def test_a_role_lost_during_the_call_is_access_lost(
    ask: _Suggestion, how: str, reply: dict[str, Any]
) -> None:
    run_id = await ask.start()

    async def lose(_call: Call) -> None:
        if how == "viewer":
            await ask.lose_role()
        else:
            await ask.sql(
                "DELETE FROM public.project_members WHERE project_id = :pid AND user_id = :uid"
            )

    await ask.run(run_id, RecordedLlm(suggestions=reply, usage=_SPENT, during=lose))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code, row.candidates) == ("failed", "ACCESS_LOST", [])
    assert (ask.mesh.calls, ask.pubmed.calls) == ([], [])
    assert _snapshot(row)["usage"]["prompt_tokens"] == 100


async def test_a_person_deleted_after_the_start_sends_nothing(ask: _Suggestion) -> None:
    run_id = await ask.start()
    await ask.sql("DELETE FROM public.profiles WHERE id = :uid")
    assert (await ask.read(run_id)).created_by is None
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    await ask.assert_nothing_sent(run_id, llm, "ACCESS_LOST")


@pytest.mark.parametrize("now", ["removed", "text_mode", "no_strategy"])
async def test_a_concept_removed_after_the_start_sends_nothing(ask: _Suggestion, now: str) -> None:
    run_id = await ask.start()
    if now == "removed":
        await ask.save(blocks(concepts=[{"id": "c2", "name": "Zzoutcome", "terms": []}]))
    elif now == "text_mode":
        await ask.save(text_mode("sepsis"))
    else:
        await ask.sql("DELETE FROM public.search_strategies WHERE project_id = :pid")
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    await ask.assert_nothing_sent(run_id, llm, "CONCEPT_GONE")


# =================== ONE RUN, ONE END ===================


async def test_a_second_delivery_does_nothing(ask: _Suggestion) -> None:
    run_id = await ask.start()
    llm = RecordedLlm(suggestions=_REPLY)
    await ask.run(run_id, llm)
    first = await ask.read(run_id)

    await ask.run(run_id, llm)

    again = await ask.read(run_id)
    assert (again.finished_at, again.candidates) == (first.finished_at, first.candidates)
    assert len(llm.calls) == 1


async def _close(ask: _Suggestion, run_id: UUID) -> None:
    async with ask.factory() as db:
        assert await SearchSuggestionRepository(db).finish(
            ask.project_id, run_id, outcome="failed", error_code="STOPPED"
        )
        await db.commit()


@pytest.mark.parametrize("fails", [False, True], ids=["answers", "fails"])
async def test_a_run_closed_meanwhile_keeps_its_end(ask: _Suggestion, fails: bool) -> None:
    run_id = await ask.start()

    async def close(_call: Call) -> None:
        await _close(ask, run_id)

    fail: dict[str, BaseException] = {search_terms.NAME: RuntimeError("x")} if fails else {}
    with capture_logs() as logs:
        await ask.run(run_id, RecordedLlm(suggestions=_REPLY, during=close, fail=fail))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code, row.candidates) == ("failed", "STOPPED", [])
    (told,) = [log for log in logs if "stored" in log]
    assert told["stored"] is False
    if fails:
        assert (told["error_code"], told["error_type"]) == (None, "RuntimeError")


async def test_a_run_closed_before_its_call_makes_none(ask: _Suggestion) -> None:
    run_id = await ask.start()

    def closing(_db: AsyncSession) -> Any:
        async def build(*_args: Any, **_kwargs: Any) -> Any:
            await _close(ask, run_id)
            return TestModel(), "user_byok"

        return build

    llm = RecordedLlm()

    await ask.run(run_id, llm, model=closing)

    await ask.assert_nothing_sent(run_id, llm, "STOPPED")


async def test_a_run_that_ends_too_late_keeps_its_snapshot(ask: _Suggestion) -> None:
    run_id = await ask.start()

    async def expire(_call: Call) -> None:
        await ask.sql(
            "UPDATE public.search_suggestion_runs "
            "SET deadline = clock_timestamp() - interval '1 second' WHERE id = :run",
            run=str(run_id),
        )

    await ask.run(run_id, RecordedLlm(suggestions=_REPLY, during=expire))

    row = await ask.read(run_id)
    assert (row.finished_at, row.outcome, row.candidates) == (None, None, [])
    assert _snapshot(row)["usage"] == _UNUSED


class _Killed(BaseException):
    """The process ends here."""


async def test_a_run_killed_in_the_call_tells_that_text_may_have_left(ask: _Suggestion) -> None:
    run_id = await ask.start()

    async def die(_call: Call) -> None:
        raise _Killed

    with pytest.raises(_Killed):
        await ask.run(run_id, RecordedLlm(during=die))

    row = await ask.read(run_id)
    assert (row.finished_at, row.outcome) == (None, None)
    snapshot = _snapshot(row)
    assert (snapshot["engine"]["provider"], snapshot["engine"]["model"]) == ("openai", "gpt-test")
    assert snapshot["prompt"]["version"] == search_terms.VERSION
    assert (snapshot["question_sent"], snapshot["usage"]) == (True, _UNUSED)


# =================== HOW A FAILURE ENDS ===================


def _late_request() -> Exception:
    """What a request that hits its own 60 s limit looks like."""
    error = ModelAPIError("m", "late")
    error.__cause__ = httpx.ReadTimeout("late")
    return error


def _unfinished(reason: Any) -> Exception:
    return UnfinishedReplyError(ModelResponse(parts=[], finish_reason=reason))


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (UnexpectedModelBehavior("bad"), "INVALID_OUTPUT"),
        (UsageLimitExceeded("too much"), "INVALID_OUTPUT"),
        (_unfinished("length"), "INVALID_OUTPUT"),
        (_unfinished("content_filter"), "SUGGEST_FAILED"),
        (ContentFilterError("refused"), "SUGGEST_FAILED"),
        (_late_request(), "TIMEOUT"),
        (TimeoutError("late"), "TIMEOUT"),
        *((ModelHTTPError(status, "m"), "SUGGEST_FAILED") for status in (401, 402, 403, 429, 503)),
        (ModelHTTPError(410, "m"), "ENGINE_RETIRED"),
        (RuntimeError("x"), "SUGGEST_FAILED"),
    ],
    ids=lambda value: value if isinstance(value, str) else type(value).__name__,
)
async def test_how_each_error_ends(ask: _Suggestion, error: Exception, code: str) -> None:
    run_id = await ask.start()
    attach_failed_usage(error, _SPENT)

    with capture_logs() as logs:
        await ask.run(run_id, RecordedLlm(fail={search_terms.NAME: error}))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code, row.candidates) == ("failed", code, [])
    (told,) = [log for log in logs if log["event"] == "search_suggestion.failed"]
    assert (told["stored"], told["error_code"]) == (True, code)
    assert _snapshot(row)["usage"]["prompt_tokens"] == 100
    assert [entry.outcome for entry in ask.sink.entries] == ["failed"]


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (MissingLLMKeyError("no key"), "MISSING_API_KEY"),
        (EngineRetiredError("gone"), "ENGINE_RETIRED"),
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
        (TimeoutError("a slow database"), "SUGGEST_FAILED"),
    ],
    ids=["no_key", "retired", "connection", "not_the_calls_timeout"],
)
async def test_how_each_error_before_the_call_ends(
    ask: _Suggestion, error: Exception, code: str
) -> None:
    ask.engine_error = error
    run_id = await ask.start()
    llm = RecordedLlm()

    await ask.run(run_id, llm)

    await ask.assert_nothing_sent(run_id, llm, code)


async def test_an_end_that_cannot_be_stored_still_tells_the_failure(
    ask: _Suggestion, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def down(*_args: Any, **_kwargs: Any) -> bool:
        raise ConnectionError

    monkeypatch.setattr(SearchSuggestionRepository, "finish", down)
    run_id = await ask.start()

    with capture_logs() as logs, pytest.raises(ConnectionError):
        await ask.run(run_id, RecordedLlm(fail={search_terms.NAME: RuntimeError("x")}))

    (told,) = [log for log in logs if log["event"] == "search_suggestion.failed"]
    assert (told["stored"], told["error_code"], told["error_type"]) == (
        False,
        None,
        "RuntimeError",
    )


async def test_a_lost_ledger_row_is_a_failure(ask: _Suggestion) -> None:
    class Broken:
        async def record(self, *_args: Any, **_kwargs: Any) -> None:
            raise TimeoutError("ledger")

    ask.sink = Broken()
    run_id = await ask.start()

    await ask.run(run_id, RecordedLlm(suggestions=_REPLY, usage=_SPENT))

    row = await ask.read(run_id)
    assert (row.outcome, row.error_code, row.candidates) == ("failed", "SUGGEST_FAILED", [])
    assert _snapshot(row)["usage"]["prompt_tokens"] == 100


# =================== WHAT IT LEAVES BEHIND ===================


@pytest.mark.usefixtures("logging_set_up")
@pytest.mark.parametrize("answers", [True, False], ids=["success", "failure"])
async def test_nothing_typed_or_suggested_is_in_a_log_or_span(
    ask: _Suggestion, caplog: pytest.LogCaptureFixture, answers: bool
) -> None:
    """The real call, over a stand-in for the provider: ``RecordedLlm`` opens no span."""
    exporter = span_exporter()
    prompts: list[str] = []

    async def respond(messages: Any, info: AgentInfo) -> ModelResponse:
        prompts.append(repr(messages))
        if not answers:
            raise ModelAPIError("m", "zzerror") from ValueError(prompts[0])
        reply = {"words": ["zzsuggested"], "headings": ["Zzheading"]}
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, reply)])

    def model(_db: AsyncSession) -> Any:
        async def build(*_args: Any, **_kwargs: Any) -> Any:
            return FunctionModel(respond), "user_byok"

        return build

    ask.mesh = MeshStub({"Zzheading": "D000001"})
    run_id = await ask.start()

    with capture_logs() as logs, logfire.span("probe"):
        await ask.run(run_id, extract_structured, model=model)

    row = await ask.read(run_id)
    assert (row.outcome, len(row.candidates)) == (("done", 2) if answers else ("failed", 0))
    for typed in ("Zzpopulation", "zzterm", _QUESTION):
        assert typed in prompts[0]
    assert "search_suggestion." in caplog.text + repr(logs)
    markers = ("Zzpopulation", "zzterm", "zzclinic", "zzsuggested", "Zzheading", "zzerror")
    for marker in markers:
        assert_sent_nowhere(marker, exporter, logs, caplog)
