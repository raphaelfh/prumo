"""One step of the AI's reading: what it stores, what it checks before each call, and when it
stops. The endpoints and the choice of records are in ``test_screening_ai_reading.py``."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.models import Model
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.llm.extractor import LlmUsage, extract_structured
from app.llm.prompts import screening_match
from app.llm.provider import MissingLLMKeyError, build_model
from app.models.screening_ai import ScreeningAiSuggestion
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_match import MatchRecord
from app.services import screening_ai_runner
from app.services.screening_ai_checks import input_hash
from app.services.screening_ai_runner import AiReadingRunner, StepResult
from app.worker.tasks import screening_ai_tasks
from tests.fakes.claude_wire import answering, install
from tests.fakes.recorded_llm import Call, RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    Worker,
    consents,
    match_project,
    offer_of,
    progress,
    reading_project,
    readings,
    ready_to_read,
    reply,
    runs,
    save_choice,
    set_criteria,
)
from tests.integration.helpers.screening_ai_fixtures import make_run
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

Factory = async_sessionmaker[AsyncSession]
AsyncStep = Callable[[AsyncSession, UUID], Any]


@pytest.fixture(autouse=True)
def _ready(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _one(db: AsyncSession, project_id: UUID) -> ScreeningAiSuggestion:
    (row,) = await readings(db, project_id)
    return row


# --- what a step stores ------------------------------------------------------------------


async def test_a_reading_stores_its_result_and_what_made_it(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    worker = Worker(db_session)

    assert await worker.step(run_id) is StepResult.PROCESSED

    row = await _one(db_session, project_id)
    assert (row.outcome, row.match, row.side, row.reason) == (
        "read",
        80,
        "include",
        "Adults with sepsis.",
    )
    assert (row.suggestion, row.confidence, row.error_code) == (None, None, None)
    assert row.criteria is not None
    assert [(c["verdict"], len(c["quotes"]), c["lost"]) for c in row.criteria] == [
        ("met", 1, False),
        ("not_mentioned", 0, False),
    ]
    assert row.input_hash == input_hash(MatchRecord(title="Paper 0", abstract=ABSTRACT))
    assert row.input_text == f"Title: Paper 0\nAbstract: {ABSTRACT}"
    (call,) = worker.llm.calls
    assert "1. [inclusion] Adults" in call.user_prompt
    assert "2. [exclusion] Animal study" in call.user_prompt
    snapshot = row.generation_snapshot
    assert snapshot is not None
    assert snapshot["prompt"] == {"name": "screening_match", "version": screening_match.VERSION}
    assert snapshot["scores"] == {"rule": "overall", "match": 80, "overall": 80, "mean": 100}
    assert snapshot["key_scope"] == "user_byok"
    assert snapshot["usage"]["request_ids"] == ["recorded-1"] == [row.request_id]
    (entry,) = worker.sink.entries
    assert (entry.pass_kind, entry.outcome, entry.ctx.key_scope) == ("screen", "ok", "user_byok")
    assert (entry.ctx.project_id, entry.ctx.owner_id) == (project_id, MANAGER)
    (run,) = await runs(db_session, project_id)
    assert (run.prompt["name"], run.prompt["version"], run.prompt["protocol_revision"]) == (
        "screening_match",
        screening_match.VERSION,
        1,
    )


async def test_a_call_is_private_bounded_and_sent_once(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, ["z" * 30_000])
    worker = Worker(db_session)

    await worker.step(run_id)

    options = worker.llm.calls[0].options
    assert options is not None
    assert (options.private, options.sdk_retries, options.complete_only) == (True, False, True)
    assert options.timeout_seconds is not None and options.max_output_tokens is not None
    assert options.effort == "low"
    row = await _one(db_session, project_id)
    assert row.input_text is not None and len(row.input_text) < 13_000


async def test_no_abstract_is_a_recorded_row_and_no_call(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, ["   ", None])
    worker = Worker(db_session)

    await worker.drain(run_id)

    rows = await readings(db_session, project_id)
    assert [row.outcome for row in rows] == ["no_abstract", "no_abstract"]
    assert all(row.input_hash and row.input_text is None for row in rows)
    assert worker.llm.calls == [] and worker.sink.entries == []


@pytest.mark.parametrize(
    ("answer", "code"),
    [
        (RuntimeError("provider exploded over Adults"), "EXTRACTION_FAILED"),
        (httpx.ReadTimeout("slow"), "TIMEOUT"),
        (reply(findings=[{"n": 1, "quotes": [], "verdict": "unclear"}]), "INVALID_OUTPUT"),
    ],
)
async def test_a_failed_call_is_a_failed_row_and_tells_nothing(
    db_session: AsyncSession, capsys: pytest.CaptureFixture[str], answer: Any, code: str
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    capsys.readouterr()

    result = await Worker(db_session, llm=RecordedLlm(screen_default=answer)).step(run_id)

    assert result is StepResult.PROCESSED
    row = await _one(db_session, project_id)
    assert (row.outcome, row.error_code, row.match, row.side) == ("failed", code, None, None)
    assert row.input_hash
    logged = capsys.readouterr().out
    assert not any(word in logged for word in ("exploded", "sepsis", "Adults", "include"))


async def test_a_reply_with_a_nul_is_stored_without_it(db_session: AsyncSession) -> None:
    """Postgres stores no NUL. A reply lost for one would be paid for again at each Continue,
    and never count to the limit."""
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    answer = reply(sentence="Adults\x00 with sepsis.")

    result = await Worker(db_session, llm=RecordedLlm(screen_default=answer)).step(run_id)

    assert result is StepResult.PROCESSED
    row = await _one(db_session, project_id)
    assert (row.outcome, row.reason) == ("read", "Adults with sepsis.")


@pytest.mark.parametrize("stop", ["max_tokens", "refusal", "a_reason_nobody_knows"])
async def test_an_answer_claude_did_not_finish_is_a_failed_row(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, stop: str
) -> None:
    """The real call on a stand-in wire: a complete-looking match is not stored."""
    monkeypatch.setattr("app.core.config.settings.LLM_PROVIDER", "anthropic")
    monkeypatch.setattr("app.core.config.settings.LLM_DEFAULT_MODEL", "claude-sonnet-5-6")
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    sent, sink = install(monkeypatch, answering(reply(), stop)), RecordingUsageSink()

    async def model_for(target: LlmTarget, **_who: UUID) -> tuple[Model, str | None]:
        return build_model(target.provider, target.model, api_key="test-key"), "user_byok"

    result = await AiReadingRunner(
        db_session, llm=extract_structured, sink=sink, model_for=model_for, enqueue=AsyncMock()
    ).advance(run_id)

    assert result is StepResult.PROCESSED
    row = await _one(db_session, project_id)
    assert (row.outcome, row.error_code) == ("failed", "INVALID_OUTPUT")
    assert len(sent) == 1
    assert [(e.outcome, e.usage) for e in sink.entries] == [("failed", LlmUsage(100, 7, ["msg_1"]))]


# --- when it stops --------------------------------------------------------------------------


async def test_nothing_is_read_without_consent(db_session: AsyncSession) -> None:
    """A run of the old pre-screen has none, and no project starts to read by itself."""
    project_id, assignments = await match_project(db_session, [ABSTRACT])
    old_run = await make_run(db_session, project_id, MANAGER, assignments)
    worker = Worker(db_session)

    assert await worker.drain(old_run) == [StepResult.DONE]
    assert await screening_ai_runner.queue_reading(db_session, project_id) is None

    assert worker.llm.calls == [] and await readings(db_session, project_id) == []


async def _leaves(db: AsyncSession, project_id: UUID) -> None:
    await add_member(db, project_id, "manager")
    await db.execute(
        text("DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u"),
        {"p": str(project_id), "u": str(MANAGER)},
    )


async def _stops_managing(db: AsyncSession, project_id: UUID) -> None:
    await add_member(db, project_id, "manager")
    await db.execute(
        text(
            "UPDATE public.project_members SET role = 'reviewer' "
            "WHERE project_id = :p AND user_id = :u"
        ),
        {"p": str(project_id), "u": str(MANAGER)},
    )


async def _limit_met(db: AsyncSession, project_id: UUID) -> None:
    """As if one record had been agreed to. A consent refuses changes, so without its trigger."""
    await db.execute(text("SET LOCAL session_replication_role = replica"))
    await db.execute(
        text("UPDATE public.screening_ai_consents SET record_limit = 1 WHERE project_id = :p"),
        {"p": str(project_id)},
    )
    await db.execute(text("SET LOCAL session_replication_role = origin"))


async def _tick_off(db: AsyncSession, project_id: UUID) -> None:
    assert (await save_choice(db, project_id, {"match": False})).status_code == 200


async def _old_server_saves(db: AsyncSession, project_id: UUID) -> None:
    await ScreeningPolicyRepository(db).add(
        project_id=project_id, phase="title_abstract", decides="one_person", set_by=MANAGER
    )


async def _criteria_change(db: AsyncSession, project_id: UUID) -> None:
    await set_criteria(db, project_id, {"inclusion": ["Children"], "exclusion": []})


async def _stops_after_one(db: AsyncSession, happens: AsyncStep) -> UUID:
    """One record is read, then ``happens``: no other is, whoever asks again."""
    project_id, _, run_id = await reading_project(db, [ABSTRACT] * 3)
    worker = Worker(db)
    await worker.step(run_id)
    worker.queue.clear()

    await happens(db, project_id)
    await db.commit()
    assert await worker.drain(run_id) == [StepResult.STOPPED]
    assert await screening_ai_runner.queue_reading(db, project_id) is None

    assert len(worker.llm.calls) == 1
    return project_id


async def test_reading_stops_when_the_person_leaves(db_session: AsyncSession) -> None:
    project_id = await _stops_after_one(db_session, _leaves)
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["not_manager"]


async def test_reading_stops_when_the_person_stops_managing(db_session: AsyncSession) -> None:
    project_id = await _stops_after_one(db_session, _stops_managing)
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["not_manager"]


async def test_reading_stops_when_the_limit_is_met(db_session: AsyncSession) -> None:
    project_id = await _stops_after_one(db_session, _limit_met)
    state = await progress(db_session, project_id)
    assert (state["state"], state["why"]) == ("stopped", "limit_met")


async def test_a_failed_call_counts_to_the_limit(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 3)
    await _limit_met(db_session, project_id)
    worker = Worker(db_session, llm=RecordedLlm(screen_default=RuntimeError()))

    await worker.drain(run_id)

    assert len(worker.llm.calls) == 1


async def test_reading_stops_when_the_tick_goes_off(db_session: AsyncSession) -> None:
    project_id = await _stops_after_one(db_session, _tick_off)
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["turned_off"]
    assert (await progress(db_session, project_id))["state"] == "off"


async def test_reading_stops_when_the_choice_in_force_has_no_ai(db_session: AsyncSession) -> None:
    """A server from before the AI match saves who decides beside this one: its row has no AI,
    and it knows of no consent to end."""
    project_id = await _stops_after_one(db_session, _old_server_saves)
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["turned_off"]
    assert (await progress(db_session, project_id))["state"] == "off"


async def test_reading_stops_when_the_criteria_change(db_session: AsyncSession) -> None:
    project_id = await _stops_after_one(db_session, _criteria_change)
    state = await progress(db_session, project_id)
    assert (state["state"], state["why"]) == ("stopped", "criteria_changed")
    (consent,) = await consents(db_session, project_id)
    assert consent.ended_at is None  # a new consent replaces it


async def test_the_deployments_key_is_never_used(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The person's key went away after the consent. The worker's real model seam finds only
    the deployment's, which it may not take."""
    asked: list[bool] = []

    def model_for(_db: AsyncSession, *, allow_global_key: bool = True) -> object:
        asked.append(allow_global_key)
        raise RuntimeError("seen")

    monkeypatch.setattr("app.worker._model.model_for", model_for)
    with pytest.raises(RuntimeError, match="seen"):
        await asyncio.to_thread(
            screening_ai_tasks.advance_ai_reading, "00000000-0000-0000-0000-000000000000"
        )
    assert asked == [False]

    for key in (MissingLLMKeyError("no key"), "global_service", "project_shared"):
        async with throwaway_project(session_factory) as project_id:
            run_id = await _committed_reading(session_factory, project_id, 2)
            async with session_factory() as db:
                worker = Worker(db, key=key)
                assert await worker.drain(run_id) == [StepResult.STOPPED]
                assert worker.llm.calls == [] and await readings(db, project_id) == []
                assert [c.ended_why for c in await consents(db, project_id)] == ["key_lost"]


@pytest.mark.parametrize("status", [401, 402, 403, 404, 410])
async def test_a_refused_key_ends_the_consent(db_session: AsyncSession, status: int) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 2)
    llm = RecordedLlm(screen_default=ModelHTTPError(status, "m"))
    worker = Worker(db_session, llm=llm)

    assert await worker.drain(run_id) == [StepResult.STOPPED]

    assert len(llm.calls) == 1
    assert [c.ended_why for c in await consents(db_session, project_id)] == ["key_lost"]
    reviewer = await add_member(db_session, project_id, "reviewer")
    mine = await progress(db_session, project_id)
    theirs = await progress(db_session, project_id, who=reviewer)
    assert (mine["state"], mine["why"]) == ("stopped", "key_lost")
    assert theirs == mine | {"why": None}


async def test_failures_in_a_row_pause_the_run(db_session: AsyncSession) -> None:
    """A provider that is down must not use up the limit in a minute."""
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 8)
    worker = Worker(db_session, llm=RecordedLlm(screen_default=RuntimeError()))

    await worker.drain(run_id)

    assert len(worker.llm.calls) == screening_ai_runner.FAILURES_IN_A_ROW == 5
    (consent,) = await consents(db_session, project_id)
    assert consent.ended_at is None
    worker.llm.screen_default = reply()
    await worker.drain(run_id)
    assert [r.outcome for r in await readings(db_session, project_id)].count("read") == 8


# --- one runner, no lock while the model answers ------------------------------------------------


async def test_a_record_deleted_during_the_call_does_not_stop_the_run(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as project_id:
        run_id = await _committed_reading(session_factory, project_id, 2)

        async def delete(call: Call) -> None:
            if len(llm.calls) == 1:
                title = "Paper 0" if "Title: Paper 0" in call.user_prompt else "Paper 1"
                async with session_factory() as other:
                    await other.execute(
                        text("DELETE FROM public.articles WHERE project_id = :p AND title = :t"),
                        {"p": str(project_id), "t": title},
                    )
                    await other.commit()

        llm = RecordedLlm(screen_default=reply(), during=delete)
        async with session_factory() as db:
            await Worker(db, llm=llm).drain(run_id)
            assert len(llm.calls) == 2
            assert (await _one(db, project_id)).outcome == "read"


async def _committed_reading(factory: Factory, project_id: UUID, count: int) -> UUID:
    async with factory() as db:
        await set_criteria(db, project_id, CRITERIA)
        articles = [
            await make_screening_article(db, project_id, title=f"Paper {n}", abstract=ABSTRACT)
            for n in range(count)
        ]
        await enroll_articles(db, project_id, articles, by=MANAGER)
        await set_policy(db, project_id, title_abstract="one_person")
        await db.commit()
        consent = await offer_of(db, project_id)
        saved = await save_choice(db, project_id, {"match": True, "consent": consent})
        assert saved.status_code == 200, saved.text
        (run,) = await runs(db, project_id)
        return run.id


async def test_two_kicks_read_each_record_once(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as project_id:
        run_id = await _committed_reading(session_factory, project_id, 3)
        contended: list[StepResult] = []

        async def kick_again(_call: Call) -> None:
            async with session_factory() as other:
                contended.append(await Worker(other, llm=llm).step(run_id))

        llm = RecordedLlm(screen_default=reply(), during=kick_again)
        async with session_factory() as db:
            await Worker(db, llm=llm).drain(run_id, run_id)
            rows = await readings(db, project_id)

        assert contended == [StepResult.CONTENDED] * 3
        assert len(llm.calls) == 3 == len({row.assignment_id for row in rows}) == len(rows)


async def test_no_transaction_and_no_project_lock_is_held_while_the_model_answers(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as project_id:
        run_id = await _committed_reading(session_factory, project_id, 1)
        seen: list[int] = []

        async def look(_call: Call) -> None:
            async with session_factory() as other:
                open_ones = text(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                    "AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()"
                )
                seen.append((await other.execute(open_ones)).scalar_one())
                await other.execute(text("SET LOCAL lock_timeout = '500ms'"))
                await other.execute(
                    text("SELECT 1 FROM public.projects WHERE id = :p FOR UPDATE"),
                    {"p": str(project_id)},
                )

        async with session_factory() as db:
            await Worker(db, llm=RecordedLlm(screen_default=reply(), during=look)).step(run_id)

        assert seen == [0]


def test_the_task_has_no_rate_limit() -> None:
    assert screening_ai_tasks.advance_ai_reading.rate_limit is None
