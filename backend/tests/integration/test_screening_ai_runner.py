"""``ScreeningAiRunner``: one row per assignment, model called once, pinned engine,
quote check, usage ledger kind, generation snapshot, contention, cancellation and
the engine-level stop."""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from pydantic_ai.models import Model
from pydantic_ai.models.test import TestModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.extractor import LlmUsage, extract_structured
from app.llm.provider import MissingLLMKeyError, build_model
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.schemas.llm_target import LlmTarget
from app.services.advisory_locks import engine_behind, session_advisory_lock
from app.services.screening_ai_runner import ScreeningAiRunner, StepResult
from tests.fakes.claude_wire import answering, install
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import ENGINE, make_run
from tests.integration.helpers.screening_fixtures import enroll_articles, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

ABSTRACT = "Adults with suspected sepsis were enrolled in two emergency departments."


async def _project(db: AsyncSession, abstracts: list[str | None]) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    articles = [
        await make_screening_article(db, project_id, title=f"Paper {i}", abstract=abstract)
        for i, abstract in enumerate(abstracts)
    ]
    assignments = await enroll_articles(db, project_id, articles, by=SEED.primary_profile)
    return project_id, assignments


def _answer(*, quote: str = "Adults with suspected sepsis") -> dict[str, object]:
    return {
        "criteria": [
            {"n": 1, "verdict": "met", "quote": quote},
            {"n": 2, "verdict": "unclear", "quote": None},
        ],
        "suggestion": "include",
        "confidence": 0.8,
        "reason": "Adults with sepsis.",
    }


def _runner(
    db: AsyncSession,
    llm: RecordedLlm,
    sink: RecordingUsageSink,
    enqueued: list[UUID],
    *,
    model_error: BaseException | None = None,
    lock_timeout_ms: int = 5000,
) -> ScreeningAiRunner:
    async def model_for(
        target: LlmTarget, *, user_id: UUID, project_id: UUID
    ) -> tuple[TestModel, str | None]:
        del target, user_id, project_id
        if model_error is not None:
            raise model_error
        return TestModel(), "user_byok"

    return ScreeningAiRunner(
        db,
        llm=llm,
        sink=sink,
        model_for=model_for,
        enqueue=AsyncMock(side_effect=enqueued.append),
        lock_timeout_ms=lock_timeout_ms,
    )


async def _rows(db: AsyncSession, run_id: UUID) -> list[ScreeningAiSuggestion]:
    return list(
        (
            await db.execute(
                select(ScreeningAiSuggestion).where(ScreeningAiSuggestion.run_id == run_id)
            )
        ).scalars()
    )


async def test_ok_row_records_the_suggestion_the_quote_check_and_the_usage(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm, sink = RecordedLlm(screen_default=_answer()), RecordingUsageSink()

    result = await _runner(db_session, llm, sink, []).advance(run_id)

    assert result is StepResult.PROCESSED
    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.suggestion, row.confidence) == ("ok", "include", 0.8)
    assert row.criteria == [
        {"n": 1, "verdict": "met", "quote": "Adults with suspected sepsis", "quote_verified": True},
        {"n": 2, "verdict": "unclear", "quote": None, "quote_verified": False},
    ]
    assert row.input_text == f"Paper 0\n\n{ABSTRACT}"
    assert (row.reason, row.error_code) == ("Adults with sepsis.", None)
    (entry,) = sink.entries
    assert entry.pass_kind == "screen" and entry.outcome == "ok"
    assert entry.ctx.project_id == project_id and entry.ctx.owner_id == SEED.primary_profile
    assert entry.ctx.run_id is None and entry.ctx.attempt_id is None
    assert entry.ctx.key_scope == "user_byok"
    assert row.request_id == entry.usage.request_ids[-1] == "recorded-1"
    (call,) = llm.calls
    assert "1. [inclusion] Adults" in call.user_prompt
    assert "2. [exclusion] Animal study" in call.user_prompt


async def test_ok_row_carries_the_generation_snapshot(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm = RecordedLlm(screen_default=_answer())

    await _runner(db_session, llm, RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    snapshot = row.generation_snapshot
    assert snapshot is not None
    assert (
        snapshot["engine"]["provider"] == "openai" and snapshot["engine"]["model"] == "gpt-4o-mini"
    )
    assert snapshot["prompt"] == {"name": "screening_title_abstract", "version": "v1"}
    assert snapshot["params"]["temperature"] == 0.1
    assert snapshot["params"]["output_retries"] >= 0
    assert snapshot["usage"] == {
        "prompt_tokens": 10,
        "completion_tokens": 5,
        "request_ids": ["recorded-1"],
    }
    import hashlib

    assert (
        snapshot["inputs_sha256"] == hashlib.sha256(llm.calls[0].user_prompt.encode()).hexdigest()
    )
    assert llm.calls[0].system_prompt == "You propose; humans decide."  # the frozen run prompt


async def test_the_call_is_bounded_by_usage_limits_and_a_capped_input(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, ["z" * 30_000])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    seen: dict[str, object] = {}

    class Spy(RecordedLlm):
        async def __call__(self, **kwargs):  # type: ignore[no-untyped-def]
            seen["limits"] = kwargs["usage_limits"]
            return await super().__call__(**kwargs)

    await _runner(db_session, Spy(screen_default=_answer()), RecordingUsageSink(), []).advance(
        run_id
    )

    assert seen["limits"] is not None
    (row,) = await _rows(db_session, run_id)
    assert row.input_text is not None and len(row.input_text) < 13_000


async def test_a_quote_not_in_the_text_is_unverified(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm = RecordedLlm(screen_default=_answer(quote="Children with asthma"))

    await _runner(db_session, llm, RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert row.criteria is not None and row.criteria[0]["quote_verified"] is False


async def test_no_abstract_is_a_recorded_row_and_no_call(db_session: AsyncSession) -> None:
    project_id, (blank, none) = await _project(db_session, ["   ", None])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [blank, none])
    llm, sink = RecordedLlm(), RecordingUsageSink()
    runner = _runner(db_session, llm, sink, [])

    await runner.advance(run_id)
    await runner.advance(run_id)

    rows = await _rows(db_session, run_id)
    assert sorted(r.outcome for r in rows) == ["no_abstract", "no_abstract"]
    assert all(
        r.input_text is None
        and r.error_code is None
        and r.suggestion is None
        and r.generation_snapshot is None
        for r in rows
    )
    assert llm.calls == [] and sink.entries == []


async def test_a_failed_call_is_a_failed_row_with_an_uppercase_code(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm = RecordedLlm(screen_default=RuntimeError("provider exploded"))
    sink = RecordingUsageSink()

    result = await _runner(db_session, llm, sink, []).advance(run_id)

    assert result is StepResult.PROCESSED
    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.error_code) == ("failed", "EXTRACTION_FAILED")
    assert row.suggestion is None and row.criteria is None
    assert row.input_text == f"Paper 0\n\n{ABSTRACT}"
    assert [e.outcome for e in sink.entries] == ["failed"]
    assert "provider exploded" not in str(row.__dict__) and ABSTRACT not in (row.error_code or "")


async def test_an_answer_missing_a_criterion_is_a_failed_row(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    incomplete = _answer() | {"criteria": [{"n": 1, "verdict": "met", "quote": None}]}

    await _runner(
        db_session, RecordedLlm(screen_default=incomplete), RecordingUsageSink(), []
    ).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.error_code) == ("failed", "INVALID_OUTPUT")


@pytest.mark.parametrize("stop", ["max_tokens", "refusal", "a_reason_nobody_knows"])
async def test_an_answer_claude_did_not_finish_is_a_failed_row(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, stop: str
) -> None:
    """The real call on a stand-in wire: a complete-looking suggestion is not stored."""
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    claude = {**ENGINE, "provider": "anthropic", "model": "claude-sonnet-5-6"}
    run_id = await make_run(
        db_session, project_id, SEED.primary_profile, [assignment], engine=claude
    )
    sent, sink = install(monkeypatch, answering(_answer(), stop)), RecordingUsageSink()

    async def model_for(target: LlmTarget, **_who: UUID) -> tuple[Model, str | None]:
        return build_model(target.provider, target.model, api_key="test-key"), "user_byok"

    result = await ScreeningAiRunner(
        db_session, llm=extract_structured, sink=sink, model_for=model_for, enqueue=AsyncMock()
    ).advance(run_id)

    assert result is StepResult.PROCESSED
    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.error_code) == ("failed", "INVALID_OUTPUT")
    assert (row.suggestion, row.criteria) == (None, None)
    assert [body["max_tokens"] for body in sent] == [16_000]
    assert [(e.outcome, e.usage) for e in sink.entries] == [("failed", LlmUsage(100, 7, ["msg_1"]))]


async def test_an_engine_level_failure_cancels_the_run_instead_of_failing_every_row(
    db_session: AsyncSession,
) -> None:
    project_id, assignments = await _project(db_session, [ABSTRACT, ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, assignments)
    enqueued: list[UUID] = []
    llm = RecordedLlm(screen_default=_answer())

    result = await _runner(
        db_session, llm, RecordingUsageSink(), enqueued, model_error=MissingLLMKeyError("no key")
    ).advance(run_id)

    assert result is StepResult.CANCELLED
    assert await _rows(db_session, run_id) == []
    run = await db_session.get(ScreeningAiRun, run_id)
    assert run is not None
    await db_session.refresh(run)
    assert run.cancelled_at is not None
    assert llm.calls == [] and enqueued == []
    assert await _runner(db_session, llm, RecordingUsageSink(), enqueued).advance(run_id) is (
        StepResult.CANCELLED
    )


async def test_a_repeated_step_writes_and_calls_once_per_assignment(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm, enqueued = RecordedLlm(screen_default=_answer()), []
    runner = _runner(db_session, llm, RecordingUsageSink(), enqueued)

    first = await runner.advance(run_id)
    second = await runner.advance(run_id)

    assert (first, second) == (StepResult.PROCESSED, StepResult.DONE)
    assert len(llm.calls) == 1
    assert len(await _rows(db_session, run_id)) == 1
    assert enqueued == []  # nothing was left after the first step


async def test_a_step_chains_itself_until_nothing_is_left(db_session: AsyncSession) -> None:
    project_id, assignments = await _project(db_session, [ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, assignments)
    enqueued: list[UUID] = []
    runner = _runner(
        db_session, RecordedLlm(screen_default=_answer()), RecordingUsageSink(), enqueued
    )

    await runner.advance(run_id)
    assert enqueued == [run_id]
    await runner.advance(run_id)
    assert enqueued == [run_id]  # the last step enqueued nothing


async def test_a_cancelled_run_makes_no_call(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(
        db_session, project_id, SEED.primary_profile, [assignment], cancelled_at=datetime.now(UTC)
    )
    llm, enqueued = RecordedLlm(screen_default=_answer()), []

    result = await _runner(db_session, llm, RecordingUsageSink(), enqueued).advance(run_id)

    assert result is StepResult.CANCELLED
    assert llm.calls == [] and enqueued == [] and await _rows(db_session, run_id) == []


async def test_a_step_that_cannot_take_the_lock_exits_without_enqueueing(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm, enqueued = RecordedLlm(screen_default=_answer()), []
    runner = _runner(db_session, llm, RecordingUsageSink(), enqueued, lock_timeout_ms=50)

    async with session_advisory_lock(
        engine_behind(db_session), f"screening_ai_run:{run_id}", timeout_ms=50
    ) as held:
        assert held is True
        result = await runner.advance(run_id)

    assert result is StepResult.CONTENDED
    assert llm.calls == [] and enqueued == []


async def test_an_assignment_deleted_after_the_freeze_is_skipped(db_session: AsyncSession) -> None:
    project_id, (keep, gone) = await _project(db_session, [ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [gone, keep])
    await db_session.execute(
        text("DELETE FROM public.screening_assignments WHERE id = :id"), {"id": str(gone)}
    )
    llm = RecordedLlm(screen_default=_answer())

    await _runner(db_session, llm, RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert row.assignment_id == keep
