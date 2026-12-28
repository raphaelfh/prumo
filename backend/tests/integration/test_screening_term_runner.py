"""The run that suggests key terms: one private call, the app's own checks, one end.

Every project is committed: the run and its ledger row use sessions of their own. No test
reaches a model.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from pydantic import SecretStr
from pydantic_ai import ModelResponse
from pydantic_ai.exceptions import ContentFilterError, ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.models.test import TestModel
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.factories import create_ledger_session_factory
from app.llm import extractor
from app.llm.extractor import CallOptions, LlmUsage, UnfinishedReplyError, attach_failed_usage
from app.llm.prompts import screening_terms as prompt
from app.models.screening_term import ScreeningTermRun
from app.repositories.screening_term_repository import ScreeningTermRunRepository
from app.schemas.llm_connection import UserConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.services import screening_term_runner as runner
from app.services.ai_usage_metering import LedgerSink
from app.services.llm_connection_service import LlmConnectionService
from app.services.protocol_facts_service import protocol_facts
from app.worker._model import model_for
from app.worker.tasks.screening_term_tasks import run_screening_terms_task
from tests.fakes.recorded_llm import Call, RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    move_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import throwaway_project
from tests.integration.helpers.term_suggestions import (
    ADULTS,
    ADULTS_ID,
    RATS_ID,
    TermScene,
    term_scene,
)

_ENGINE = LlmTarget(provider="openai", model="gpt-test")
_CLAUDE = LlmTarget(provider="anthropic", model="claude-sonnet-5-6")
_SPENT = LlmUsage(prompt_tokens=100, completion_tokens=7, request_ids=["resp-1"])


def _term(term: str, criterion: int = 1, reason: str = "Often written so.") -> dict[str, Any]:
    return {"term": term, "criterion": criterion, "reason": reason}


class _Runs:
    def __init__(self, scene: TermScene) -> None:
        self.scene = scene
        self.sink: Any = RecordingUsageSink()
        self.db: AsyncSession | None = None  # the session of the run under way

    async def start(self, engine: LlmTarget = _ENGINE) -> UUID:
        async with self.scene.factory() as db:
            run_id = await ScreeningTermRunRepository(db).add(
                project_id=self.scene.project_id,
                created_by=self.scene.ana,
                request_id=uuid4(),
                criteria_hash="old",
                engine=engine.model_dump(mode="json"),
                prompt={"name": prompt.NAME, "version": prompt.VERSION},
                queue_seconds=300,
            )
            await db.commit()
        assert run_id is not None
        return run_id

    @staticmethod
    def _stub_model() -> Callable[..., Awaitable[Any]]:
        async def build(_target: LlmTarget, **_who: UUID) -> Any:
            return TestModel(), "user_byok"

        return build

    async def run(self, run_id: UUID, llm: Any, *, model: Any = None) -> ScreeningTermRun:
        async with self.scene.factory() as db:
            self.db = db
            await runner.run_term_suggestions(
                db,
                run_id,
                llm=llm,
                sink=self.sink,
                model_for=model(db) if model else self._stub_model(),
            )
        return await self.read(run_id)

    async def read(self, run_id: UUID) -> ScreeningTermRun:
        return next(run for run in await self.scene.runs() if run.id == run_id)

    async def suggest(self, *terms: dict[str, Any]) -> ScreeningTermRun:
        return await self.run(await self.start(), RecordedLlm(key_terms=list(terms)))


@pytest_asyncio.fixture
async def runs(session_factory: Factory) -> AsyncIterator[_Runs]:
    async with term_scene(session_factory) as scene:
        yield _Runs(scene)


def _words(run: ScreeningTermRun) -> list[tuple[str, int]]:
    return [(kept["term"], kept["count"]) for kept in run.candidates]


# =================== WHAT IS SENT ===================


async def test_only_the_protocol_and_the_persons_own_terms_are_sent(runs: _Runs) -> None:
    scene = runs.scene
    await scene.add_word(scene.ana, "zzmine")
    await scene.add_word(scene.bia, "zztheirs")
    async with scene.factory() as db:
        await add_decision(db, scene.records[0], scene.bia, "exclude", rationale="zznote")
        await db.commit()
    llm = RecordedLlm()

    await runs.run(await runs.start(), llm)

    (call,) = llm.calls
    assert call.system_prompt == prompt.SYSTEM_PROMPT
    sent = call.user_prompt
    data = json.loads(sent[sent.index("{") : sent.rindex("}") + 1])
    assert [c["text"] for c in data["criteria"]] == [ADULTS, "Rats"]
    assert (data["keywords"], data["terms"]) == (["telehealth"], ["zzmine"])
    for private in ("zztheirs", "zztitle", "Speech", "zznote", "Cost of care"):
        assert private not in sent


async def test_the_call_is_private_and_bounded_with_no_transaction_open(runs: _Runs) -> None:
    seen: list[bool] = []

    async def look(_call: Call) -> None:
        assert runs.db is not None
        seen.append(runs.db.in_transaction())

    llm = RecordedLlm(during=look)
    await runs.run(await runs.start(), llm)

    assert seen == [False]
    assert llm.calls[0].options == CallOptions(
        max_output_tokens=6_000,
        timeout_seconds=60,
        private=True,
        sdk_retries=False,
        complete_only=True,
    )


# =================== WHAT IS KEPT ===================


async def test_a_run_stores_each_word_with_its_criterion_and_the_apps_count(runs: _Runs) -> None:
    run = await runs.suggest(_term("speech therapy"), _term("aphasia", 2, "  A \n reason "))

    assert (run.outcome, run.error_code) == ("done", None)
    assert run.candidates == [
        {
            "term": "speech therapy",
            "criterion_id": ADULTS_ID,
            "criterion_text": ADULTS,
            "side": "include",
            "reason": "Often written so.",
            "count": 2,
        },
        {
            "term": "aphasia",
            "criterion_id": RATS_ID,
            "criterion_text": "Rats",
            "side": "exclude",
            "reason": "A reason",
            "count": 1,
        },
    ]


@pytest.mark.parametrize(
    "dropped",
    [
        _term("apha\u200bsia"),
        _term("aphasia\u202e"),
        _term("aphasia", reason="see\u2066 this"),
        _term("aphasia " * 11),
        _term("a a a a a a a a a"),
        _term("a"),
        _term("+/-"),
        _term("aphasia", 0),
        _term("aphasia", 3),
        _term("aphasia", -1),
        _term("in no record"),
        _term("speech care"),  # in two records, never together
        _term("SPEECH-THERAPY"),  # kept already in this reply
    ],
    ids=repr,
)
async def test_what_may_not_be_offered_is_dropped(runs: _Runs, dropped: dict[str, Any]) -> None:
    run = await runs.suggest(_term("speech therapy"), dropped)

    assert _words(run) == [("speech therapy", 2)]


async def test_a_word_is_counted_with_the_punctuation_it_has(runs: _Runs) -> None:
    await runs.scene.sql(
        "UPDATE public.articles SET abstract = 'Took 2.5 mg/day, not 2 5 mg.' WHERE project_id = :pid"
    )

    run = await runs.suggest(_term("2.5 mg/day"), _term("2,5 mg"), _term("took, 2.5 mg"))

    assert _words(run) == [("2.5 mg/day", 3)]


async def test_a_word_in_use_is_dropped_but_not_one_only_a_colleague_has(runs: _Runs) -> None:
    scene = runs.scene
    await scene.sql(
        "UPDATE public.articles SET abstract = 'Telehealth, aphasia, speech therapy, home' "
        "WHERE project_id = :pid"
    )
    await scene.add_word(scene.ana, "Aphasia")
    await scene.add_word(scene.bia, "home")

    run = await runs.suggest(_term("aphasia"), _term("Telehealth"), _term("home"))

    assert _words(run) == [("home", 3)]


async def test_only_live_records_are_counted(runs: _Runs) -> None:
    scene = runs.scene
    async with throwaway_project(scene.factory) as other, scene.factory() as db:
        await remove_duplicate(db, scene.project_id, scene.articles[1], scene.articles[0])
        await move_article(db, scene.articles[2], other)
        await db.commit()

        run = await runs.suggest(_term("speech therapy"), _term("cost"))

        await move_article(db, scene.articles[2], scene.project_id)
        await db.commit()

    assert _words(run) == [("speech therapy", 1)]


async def test_records_are_counted_in_portions(
    runs: _Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert runner.PORTION == 500
    monkeypatch.setattr(runner, "PORTION", 1)

    assert _words(await runs.suggest(_term("speech therapy"))) == [("speech therapy", 2)]


async def test_nothing_left_is_nothing(runs: _Runs) -> None:
    run = await runs.suggest(_term("in no record"))

    assert (run.outcome, run.error_code, run.candidates) == ("nothing", None, [])


# =================== WHAT PRODUCED IT ===================


async def test_the_snapshot_tells_what_produced_it_and_holds_no_text(runs: _Runs) -> None:
    llm = RecordedLlm(key_terms=[_term("speech therapy")], usage=_SPENT)

    run = await runs.run(await runs.start(), llm)

    snapshot = run.generation_snapshot
    assert snapshot is not None
    assert (snapshot["engine"]["provider"], snapshot["engine"]["model"]) == ("openai", "gpt-test")
    assert snapshot["prompt"] == {"name": prompt.NAME, "version": prompt.VERSION}
    assert snapshot["usage"]["prompt_tokens"] == 100
    async with runs.scene.factory() as db:
        facts = await protocol_facts(db, runs.scene.project_id)
    assert (snapshot["criteria_hash"], snapshot["key_scope"]) == (facts.criteria_hash, "user_byok")
    for told in ("speech", "stroke", "telehealth", "rats"):
        assert told not in repr(snapshot).lower()


async def test_the_ledger_gets_one_suggest_row(runs: _Runs) -> None:
    runs.sink = LedgerSink(create_ledger_session_factory(runs.scene.factory.kw["bind"]))

    await runs.run(await runs.start(), RecordedLlm(usage=_SPENT))

    async with runs.scene.factory() as db:
        from sqlalchemy import select

        from app.models.ai_usage_ledger import AiUsageLedger

        (row,) = await db.scalars(
            select(AiUsageLedger).where(AiUsageLedger.project_id == runs.scene.project_id)
        )
    assert (row.pass_kind, row.outcome, row.owner_id) == ("suggest", "ok", runs.scene.ana)


# =================== HOW IT ENDS BADLY ===================


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (UnexpectedModelBehavior("zzbad"), "INVALID_OUTPUT"),
        (
            UnfinishedReplyError(ModelResponse(parts=[], finish_reason="length")),
            "INVALID_OUTPUT",
        ),
        (ContentFilterError("zzrefused"), "SUGGEST_FAILED"),
        (TimeoutError("zzlate"), "TIMEOUT"),
        (ModelHTTPError(410, "m"), "ENGINE_RETIRED"),
        (RuntimeError("zzcrash"), "SUGGEST_FAILED"),
    ],
    ids=lambda value: value if isinstance(value, str) else type(value).__name__,
)
async def test_a_failed_call_ends_the_run_with_a_reason_and_keeps_the_snapshot(
    runs: _Runs, error: Exception, code: str, caplog: pytest.LogCaptureFixture
) -> None:
    attach_failed_usage(error, _SPENT)

    with capture_logs() as logs:
        run = await runs.run(await runs.start(), RecordedLlm(fail={prompt.NAME: error}))

    assert (run.outcome, run.error_code, run.candidates) == ("failed", code, [])
    assert run.generation_snapshot is not None
    assert run.generation_snapshot["usage"]["prompt_tokens"] == 100
    assert "zz" not in repr(logs) + caplog.text + repr(run.generation_snapshot)


async def test_the_call_and_the_count_have_their_own_time(
    runs: _Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def slow(*_args: Any, **_kwargs: Any) -> None:
        await asyncio.sleep(5)

    monkeypatch.setattr(runner, "CALL_SECONDS", 0.05)
    cut = await runs.run(await runs.start(), RecordedLlm(during=slow))
    monkeypatch.setattr(runner, "CALL_SECONDS", 70)
    monkeypatch.setattr(runner, "COUNT_SECONDS", 0.05)
    monkeypatch.setattr(runner, "_count", slow)
    long = await runs.suggest(_term("speech therapy"))

    assert [(run.outcome, run.error_code) for run in (cut, long)] == [("failed", "TIMEOUT")] * 2
    assert cut.generation_snapshot and long.generation_snapshot


class _Killed(BaseException):
    """The process ends here."""


async def test_a_killed_run_keeps_its_snapshot_and_closes_at_its_deadline(runs: _Runs) -> None:
    scene, run_id = runs.scene, await runs.start()

    async def die(_call: Call) -> None:
        raise _Killed

    with pytest.raises(_Killed):
        await runs.run(run_id, RecordedLlm(during=die))

    run = await runs.read(run_id)
    assert (run.finished_at, run.generation_snapshot is not None) == (None, True)
    await scene.sql(
        "UPDATE public.screening_term_runs SET deadline = clock_timestamp() WHERE project_id = :pid"
    )
    async with scene.factory() as db:
        await ScreeningTermRunRepository(db).close_expired(scene.project_id, scene.ana)
        await db.commit()
    run = await runs.read(run_id)
    assert (run.outcome, run.error_code) == ("failed", "STOPPED")


async def test_a_second_delivery_does_nothing(runs: _Runs) -> None:
    run_id, llm = await runs.start(), RecordedLlm(key_terms=[_term("speech therapy")])
    first = await runs.run(run_id, llm)

    again = await runs.run(run_id, llm)

    assert (len(llm.calls), again.finished_at) == (1, first.finished_at)


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ("role", "ACCESS_LOST"),
        ("account", "ACCESS_LOST"),
        ("criteria", "NO_CRITERIA"),
        ("switch", "PROTOCOL_NOT_SHARED"),
    ],
)
async def test_what_changed_since_the_start_sends_nothing(
    runs: _Runs, change: str, code: str
) -> None:
    scene, run_id, llm = runs.scene, await runs.start(), RecordedLlm()
    if change == "role":
        await scene.set_role(scene.ana, "viewer")
    elif change == "account":
        await scene.sql("DELETE FROM public.profiles WHERE id = :uid", uid=str(scene.ana))
    elif change == "criteria":
        await scene.criteria(exclusion=())
    else:
        await scene.switch_protocol_off()

    run = await runs.run(run_id, llm)

    assert (run.outcome, run.error_code, run.generation_snapshot) == ("failed", code, None)
    assert llm.calls == []


async def test_a_role_lost_during_the_call_gives_no_candidate(runs: _Runs) -> None:
    async def lose(_call: Call) -> None:
        await runs.scene.set_role(runs.scene.ana, "viewer")

    llm = RecordedLlm(key_terms=[_term("speech therapy")], during=lose)
    run = await runs.run(await runs.start(), llm)

    assert (run.outcome, run.error_code, run.candidates) == ("failed", "ACCESS_LOST", [])


# =================== WHOSE KEY ===================


async def test_a_key_removed_after_the_start_is_never_replaced_by_the_deployments(
    runs: _Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-deployment")
    scene = runs.scene
    async with scene.factory() as db:
        own = await LlmConnectionService(db).create_user(
            user_id=scene.ana,
            payload=UserConnectionCreateRequest(
                provider="openai", label="k", api_key=SecretStr("sk-own")
            ),
        )
        await db.commit()
    run_id = await runs.start()
    async with scene.factory() as db:
        await LlmConnectionService(db).delete_user(user_id=scene.ana, connection_id=own.id)
        await db.commit()
    llm = RecordedLlm()

    run = await runs.run(run_id, llm, model=lambda db: model_for(db, allow_global_key=False))

    assert (run.error_code, run.generation_snapshot, llm.calls) == ("MISSING_API_KEY", None, [])


async def test_the_task_itself_refuses_the_deployments_key(
    runs: _Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "sk-everybody")
    llm = RecordedLlm()
    monkeypatch.setattr(extractor, "extract_structured", llm)
    run_id = await runs.start(_CLAUDE)

    await asyncio.to_thread(run_screening_terms_task.apply, args=[str(run_id)])

    assert ((await runs.read(run_id)).error_code, llm.calls) == ("MISSING_API_KEY", [])
