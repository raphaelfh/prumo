"""The run of an AI protocol draft: one call, one version, only what is still empty."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import traceback
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any
from uuid import UUID, uuid4

import httpx
import pydantic_ai.models
import pytest
import pytest_asyncio
from logfire.testing import CaptureLogfire
from pydantic import SecretStr
from pydantic_ai import ModelResponse, TextPart
from pydantic_ai.exceptions import ModelAPIError, UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.usage import RequestUsage
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.core.config import settings
from app.llm.extractor import CallOptions, LlmUsage, attach_failed_usage, extract_structured
from app.llm.prompts import protocol_draft as prompt
from app.llm.provider import MissingLLMKeyError
from app.repositories.protocol_draft_repository import (
    ProtocolDraftRepository,
    ProtocolDraftWriteError,
)
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.llm_connection import ProjectConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol import ProtocolFieldsWrite
from app.schemas.protocol_draft import ProtocolDraftRead
from app.services import protocol_draft_runner as runner
from app.services import protocol_draft_service as service
from app.services.llm_connection_service import (
    ConnectionUnavailableError,
    LlmConnectionService,
)
from app.services.llm_engine_service import EngineRetiredError
from app.services.protocol_draft_engine import draft_model_for
from app.services.protocol_draft_fields import source_of
from app.services.protocol_page_service import ProtocolConflictError, read_protocol, save_protocol
from app.services.protocol_version_service import latest_version_number
from app.worker.tasks import protocol_draft_tasks
from app.worker.tasks.protocol_draft_tasks import run_protocol_draft_task
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.shared_fixtures import throwaway_project

session_factory = committed_project.session_factory

Sessions = async_sessionmaker[AsyncSession]

_ENGINE = LlmTarget(provider="openai", model="gpt-test")
_USER = SEED.primary_profile
_COLLEAGUE = SEED.reviewer_profile
_MARKER = "PASTED-MARKER-7f3a"
_QUESTION = f"Does walking help adults after a stroke? {_MARKER}"
_REPLY: dict[str, Any] = {
    "review_title": "Walking after stroke: a systematic review",
    "review_type": "prognostic",
    "condition_studied": "Stroke",
    "picots__population__description": "Adults after a stroke",
    "picots__population__inclusion": ["Aged 18 or over"],
    "picots__population__exclusion": ["Animal studies"],
}
_FILLED = [
    "review_title",
    "review_type",
    "condition_studied",
    "picots.population.description",
    "picots.population.inclusion",
    "picots.population.exclusion",
]
_SPENT = LlmUsage(prompt_tokens=100, completion_tokens=7, request_ids=["resp-1"])


@pytest_asyncio.fixture
async def project_id(session_factory: Sessions) -> AsyncGenerator[UUID, None]:
    """A committed project the requester manages: every session here really commits."""
    async with throwaway_project(session_factory, manager=_USER) as pid:
        yield pid


async def _sql(sessions: Sessions, statement: str, **params: Any) -> None:
    async with sessions() as db:
        await db.execute(text(statement), params)
        await db.commit()


async def _start(
    sessions: Sessions,
    pid: UUID,
    body: str = _QUESTION,
    *,
    engine: LlmTarget = _ENGINE,
    deployment_key: bool = False,
) -> UUID:
    source = source_of(body)
    async with sessions() as db:
        draft = await ProtocolDraftRepository(db).add(
            project_id=pid,
            created_by=_USER,
            request_id=uuid4(),
            source=source,
            input_text=body,
            engine=engine.model_dump(mode="json"),
            prompt={
                "name": prompt.NAME,
                "version": prompt.VERSION,
                "system_prompt": prompt.system_prompt(source),
            },
            deployment_key=deployment_key,
            kind="draft",
            choice=None,
            seen_version=await latest_version_number(db, pid) or 0,
            queue_seconds=300,
        )
        await db.commit()
        return draft.id


def _model_for(
    error: BaseException | None = None, *, promised: bool = False
) -> Callable[..., Awaitable[Any]]:
    async def model_for(
        target: LlmTarget, *, user_id: UUID, project_id: UUID, deployment_key: bool
    ) -> Any:
        del project_id
        assert (target, user_id, deployment_key) == (_ENGINE, _USER, promised)
        if error is not None:
            raise error
        return TestModel(), "user_byok"

    return model_for


async def _run(
    sessions: Sessions,
    draft_id: UUID,
    llm: RecordedLlm,
    *,
    sink: Any = None,
    engine_error: BaseException | None = None,
    promised: bool = False,
    run_seconds: float = 30,
) -> RecordingUsageSink:
    sink = sink or RecordingUsageSink()
    async with sessions() as db:
        await runner.run_protocol_draft(
            db,
            draft_id,
            llm=llm,
            sink=sink,
            model_for=_model_for(engine_error, promised=promised),
            run_seconds=run_seconds,
        )
    return sink


async def _draft(sessions: Sessions, draft_id: UUID) -> dict[str, Any]:
    async with sessions() as db:
        rows = await db.execute(
            text(
                "SELECT *, extract(epoch FROM deadline - claimed_at) AS run_window "
                "FROM public.protocol_drafts WHERE id = :id"
            ),
            {"id": str(draft_id)},
        )
        return dict(rows.mappings().one())


async def _versions(sessions: Sessions, pid: UUID) -> list[dict[str, Any]]:
    async with sessions() as db:
        return await versions_of(db, pid)


async def _state(sessions: Sessions, pid: UUID) -> ProtocolDraftRead:
    async with sessions() as db:
        draft = (await service.draft_state(db, pid, user_id=_USER)).draft
    assert draft is not None
    return draft


async def _page(sessions: Sessions, pid: UUID) -> Any:
    async with sessions() as db:
        return await read_protocol(db, pid, can_edit=True)


async def _save(
    sessions: Sessions, pid: UUID, base: int, fields: dict[str, Any], *, commit: bool = True
) -> None:
    async with sessions() as db:
        await save_protocol(
            db,
            pid,
            user_id=_COLLEAGUE,
            base_version=base,
            fields=ProtocolFieldsWrite.model_validate(fields),
            note=None,
            keep=[],
        )
        if commit:
            await db.commit()


async def _expire(sessions: Sessions, draft_id: UUID) -> None:
    await _sql(
        sessions,
        "UPDATE public.protocol_drafts SET deadline = clock_timestamp() - interval '1 second' "
        "WHERE id = :id",
        id=str(draft_id),
    )


async def test_a_draft_fills_the_empty_fields_as_one_ai_version(
    session_factory: Sessions, project_id: UUID
) -> None:
    before = await _page(session_factory, project_id)
    draft_id = await _start(session_factory, project_id)
    llm = RecordedLlm(draft=_REPLY)

    await _run(session_factory, draft_id, llm)

    baseline, written = await _versions(session_factory, project_id)
    assert (baseline["origin"], written["origin"]) == ("baseline", "ai_draft")
    assert (written["author_id"], written["changed_fields"]) == (_USER, _FILLED)
    page = await _page(session_factory, project_id)
    assert page.revision == before.revision + 1
    assert (page.ai_fields, page.version) == (_FILLED, 2)
    assert page.document.review_title == _REPLY["review_title"]
    assert page.document.review_type == "prognostic"
    state = await _state(session_factory, project_id)
    assert (state.status, state.version, state.filled) == ("done", 2, _FILLED)
    (call,) = llm.calls
    assert call.user_prompt == prompt.render_user_prompt(_QUESTION)
    assert call.system_prompt == prompt.system_prompt("idea")
    assert call.options == CallOptions(
        max_output_tokens=20_000,
        timeout_seconds=240,
        private=True,
        sdk_retries=False,
        complete_only=True,
        effort="low",
    )


async def test_the_model_is_called_with_the_limits_and_no_open_transaction(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)
    seen: dict[str, Any] = {}

    async with session_factory() as db:

        class Spy(RecordedLlm):
            async def __call__(self, **kwargs: Any) -> Any:
                seen["limits"] = kwargs["usage_limits"]
                seen["in_transaction"] = db.in_transaction()
                return await super().__call__(**kwargs)

        await runner.run_protocol_draft(
            db, draft_id, llm=Spy(), sink=RecordingUsageSink(), model_for=_model_for()
        )

    assert (seen["limits"].request_limit, seen["limits"].total_tokens_limit) == (3, 200_000)
    assert seen["in_transaction"] is False  # no connection is held while the model thinks


async def test_a_person_changing_a_field_takes_its_mark_away(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _run(
        session_factory, await _start(session_factory, project_id), RecordedLlm(draft=_REPLY)
    )

    await _save(session_factory, project_id, 2, {"review_title": "Mine"})

    page = await _page(session_factory, project_id)
    assert page.ai_fields == _FILLED[1:]


async def test_a_field_filled_while_the_model_was_answering_stays(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)

    async def colleague(_call: Any) -> None:
        await _save(
            session_factory,
            project_id,
            1,
            {"review_title": "Theirs", "picots": {"population": {"inclusion": ["Their rule"]}}},
        )

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY, during=colleague))

    page = await _page(session_factory, project_id)
    population = page.document.picots.population
    assert (page.document.review_title, population.inclusion) == ("Theirs", ["Their rule"])
    assert population.description == "Adults after a stroke"
    assert population.exclusion == ["Animal studies"]
    row = await _draft(session_factory, draft_id)
    assert row["filled"] == [
        "review_type",
        "condition_studied",
        "picots.population.description",
        "picots.population.exclusion",
    ]
    assert row["result"]["values"]["review_title"] == _REPLY["review_title"]  # the trace keeps it


async def _by_a_person(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 1, {"review_type": "diagnostic"})


async def _by_a_person_and_back(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 1, {"review_type": "diagnostic"})
    await _save(sessions, pid, 2, {"review_type": "interventional"})


async def _before_versions(sessions: Sessions, pid: UUID) -> None:
    await _sql(
        sessions, "UPDATE projects SET review_type = 'diagnostic' WHERE id = :id", id=str(pid)
    )


async def _outside_after_a_version(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 1, {"review_type": "diagnostic"})
    await _sql(sessions, "UPDATE projects SET review_type = 'other' WHERE id = :id", id=str(pid))


async def _outside_and_recorded(sessions: Sessions, pid: UUID) -> None:
    await _outside_after_a_version(sessions, pid)
    await _save(sessions, pid, 3, {"review_context": "x"})  # records the outside change


@pytest.mark.parametrize(
    ("chosen", "kept"),
    [
        (_by_a_person, "diagnostic"),
        (_by_a_person_and_back, "interventional"),
        (_before_versions, "diagnostic"),
        (_outside_after_a_version, "other"),
        (_outside_and_recorded, "other"),
    ],
)
async def test_the_review_type_is_filled_only_while_nobody_has_set_it(
    session_factory: Sessions,
    project_id: UUID,
    chosen: Callable[[Sessions, UUID], Awaitable[None]],
    kept: str,
) -> None:
    await chosen(session_factory, project_id)

    await _run(
        session_factory, await _start(session_factory, project_id), RecordedLlm(draft=_REPLY)
    )

    page = await _page(session_factory, project_id)
    assert page.document.review_type == kept
    assert page.document.review_title == _REPLY["review_title"]


async def test_a_stored_status_without_a_history_is_kept(
    session_factory: Sessions, project_id: UUID
) -> None:
    """Written before versions existed: no history says who set it, but it is there."""
    await _sql(
        session_factory,
        "UPDATE projects SET protocol_metadata = "
        "jsonb_build_object('review_status', 'completed') WHERE id = :id",
        id=str(project_id),
    )
    body = "Review status: ongoing\n" + "We study walking after a stroke. " * 40
    draft_id = await _start(session_factory, project_id, body)

    await _run(
        session_factory,
        draft_id,
        RecordedLlm(
            draft={"protocol_metadata__review_status": "ongoing", "condition_studied": "Stroke"}
        ),
    )

    row = await _draft(session_factory, draft_id)
    assert row["result"]["values"]["protocol_metadata.review_status"] == "ongoing"
    assert row["filled"] == ["condition_studied"]
    page = await _page(session_factory, project_id)
    assert page.document.protocol_metadata.review_status == "completed"


_PROTOCOL = "Review status: ongoing\n" + "We study walking after a stroke. " * 40
_FULL_REPLY: dict[str, Any] = {
    "review_title": "Drafted title",
    "review_rationale": "Drafted rationale",
    "review_keywords": ["drafted"],
    "protocol_metadata__review_status": "ongoing",
    "condition_studied": "Stroke",
}
_WRONG: dict[str, Any] = {
    "review_title": "Wrong",
    "review_rationale": "Wrong",
    "review_keywords": ["wrong"],
    "protocol_metadata": {"review_status": "completed_not_published"},
}
_EMPTIED: dict[str, Any] = {
    "review_title": "",
    "review_rationale": "",
    "review_keywords": [],
    "protocol_metadata": {"review_status": ""},
}


@pytest.mark.parametrize("how", ["saved", "outside"])
async def test_a_field_emptied_while_the_model_was_answering_stays_empty(
    session_factory: Sessions, project_id: UUID, how: str
) -> None:
    """Somebody took a wrong text out: that is a choice, not a gap to fill."""
    await _save(session_factory, project_id, 1, _WRONG)
    draft_id = await _start(session_factory, project_id, _PROTOCOL)

    async def empty(_call: Any) -> None:
        if how == "saved":
            await _save(session_factory, project_id, 2, _EMPTIED)
        else:
            await _sql(
                session_factory,
                "UPDATE projects SET review_title = '', review_rationale = NULL, "
                "review_keywords = '[]', protocol_metadata = '{}' WHERE id = :id",
                id=str(project_id),
            )

    await _run(session_factory, draft_id, RecordedLlm(draft=_FULL_REPLY, during=empty))

    row = await _draft(session_factory, draft_id)
    assert row["filled"] == ["condition_studied"]
    assert set(row["result"]["values"]) == {
        "review_title",
        "review_rationale",
        "review_keywords",
        "protocol_metadata.review_status",
        "condition_studied",
    }
    document = (await _page(session_factory, project_id)).document
    assert (document.review_title or "", document.review_rationale or "") == ("", "")
    assert document.review_keywords == []
    assert not document.protocol_metadata.review_status


async def test_a_field_emptied_before_the_start_is_filled(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _save(session_factory, project_id, 1, _WRONG)
    await _save(session_factory, project_id, 2, _EMPTIED)
    draft_id = await _start(session_factory, project_id, _PROTOCOL)

    await _run(session_factory, draft_id, RecordedLlm(draft=_FULL_REPLY))

    assert set((await _draft(session_factory, draft_id))["filled"]) == {
        "review_title",
        "review_rationale",
        "review_keywords",
        "protocol_metadata.review_status",
        "condition_studied",
    }


async def test_a_colleague_saving_during_the_write_waits_and_merges(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The draft has written and not committed: a save waits, then merges or names the clash."""
    draft_id = await _start(session_factory, project_id)
    saves: list[asyncio.Task[None]] = []
    finish = ProtocolDraftRepository.finish

    async def slow_finish(self: ProtocolDraftRepository, *args: Any, **kwargs: Any) -> bool:
        for fields in ({"review_context": "Theirs"}, {"review_title": "Theirs"}):
            saves.append(asyncio.create_task(_save(session_factory, project_id, 1, fields)))
        await asyncio.sleep(0.2)
        assert not any(save.done() for save in saves)
        return await finish(self, *args, **kwargs)

    monkeypatch.setattr(ProtocolDraftRepository, "finish", slow_finish)

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY))
    async with asyncio.timeout(10):
        merged, clash = await asyncio.gather(*saves, return_exceptions=True)

    assert merged is None
    assert isinstance(clash, ProtocolConflictError)
    page = await _page(session_factory, project_id)
    assert page.document.review_context == "Theirs"
    assert page.document.review_title == _REPLY["review_title"]


async def test_the_draft_waits_for_a_save_in_progress_and_keeps_it(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)
    answered = asyncio.Event()

    async def tell(_call: Any) -> None:
        answered.set()

    async with session_factory() as colleague:
        await save_protocol(
            colleague,
            project_id,
            user_id=_COLLEAGUE,
            base_version=1,
            fields=ProtocolFieldsWrite.model_validate({"review_title": "Theirs"}),
            note=None,
            keep=[],
        )
        run = asyncio.create_task(
            _run(session_factory, draft_id, RecordedLlm(draft=_REPLY, during=tell))
        )
        async with asyncio.timeout(10):
            await answered.wait()
            await asyncio.sleep(0.2)
            assert not run.done()
            await colleague.commit()
            await run

    page = await _page(session_factory, project_id)
    assert page.document.review_title == "Theirs"
    assert page.document.condition_studied == "Stroke"


@pytest.mark.parametrize("when", ["running", "past_its_deadline", "done"])
async def test_a_second_delivery_calls_no_model_and_writes_nothing(
    session_factory: Sessions, project_id: UUID, when: str
) -> None:
    draft_id = await _start(session_factory, project_id)
    second = RecordedLlm(draft={"review_title": "Second"})

    async def again(_call: Any = None) -> None:
        if when == "past_its_deadline":
            await _expire(session_factory, draft_id)
        await _run(session_factory, draft_id, second)

    first = RecordedLlm(draft=_REPLY, during=None if when == "done" else again)
    await _run(session_factory, draft_id, first)
    if when == "done":
        await again()

    assert (len(first.calls), second.calls) == (1, [])
    versions = await _versions(session_factory, project_id)
    assert len(versions) == (0 if when == "past_its_deadline" else 2)


async def test_a_draft_past_its_deadline_writes_nothing(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)

    async def expire(_call: Any) -> None:
        await _expire(session_factory, draft_id)

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY, during=expire))

    assert await _versions(session_factory, project_id) == []
    state = await _state(session_factory, project_id)
    assert (state.status, state.error_code, state.input_text) == ("failed", "STOPPED", _QUESTION)
    row = await _draft(session_factory, draft_id)
    assert row["generation_snapshot"]["usage"]["prompt_tokens"] == 10


async def test_a_draft_that_waited_too_long_is_never_taken(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)
    await _expire(session_factory, draft_id)
    llm = RecordedLlm(draft=_REPLY)

    await _run(session_factory, draft_id, llm)

    assert llm.calls == []
    assert (await _draft(session_factory, draft_id))["claimed_at"] is None


async def test_a_draft_closed_as_unqueued_is_never_taken(
    session_factory: Sessions, project_id: UUID
) -> None:
    """The enqueue reported a failure, but the message had gone through."""
    draft_id = await _start(session_factory, project_id)
    async with session_factory() as db:
        await service.close_unqueued(db, project_id, draft_id)
        await db.commit()
    llm = RecordedLlm(draft=_REPLY)

    await _run(session_factory, draft_id, llm)

    assert llm.calls == []
    row = await _draft(session_factory, draft_id)
    assert (row["claimed_at"], row["error_code"]) == (None, "STOPPED")
    assert await _versions(session_factory, project_id) == []


async def test_the_claim_sets_one_deadline_of_330_seconds(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)

    async with session_factory() as db:
        drafts = ProtocolDraftRepository(db)
        assert await drafts.lock_open(draft_id) is None  # nobody took it yet
        claimed = await drafts.claim(draft_id, runner.RUN_SECONDS)
        assert claimed is not None and claimed.input_text == _QUESTION
        await db.commit()
        first = await _draft(session_factory, draft_id)
        assert await drafts.claim(draft_id, runner.RUN_SECONDS) is None
        await db.commit()
        assert await drafts.lock_open(draft_id) is not None
        await db.rollback()

    assert abs(float(first["run_window"]) - 330) < 1  # two clock readings
    assert (await _draft(session_factory, draft_id))["deadline"] == first["deadline"]


async def test_a_silent_model_ends_as_timeout_with_its_usage(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)

    async def silent(_call: Any) -> None:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError as cancel:
            attach_failed_usage(cancel, _SPENT)  # as extract_structured does
            raise

    sink = await _run(session_factory, draft_id, RecordedLlm(during=silent), run_seconds=0.05)

    assert [(e.outcome, e.usage) for e in sink.entries] == [("failed", _SPENT)]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["result"]) == ("failed", "TIMEOUT", None)
    assert row["generation_snapshot"]["usage"] == {
        "prompt_tokens": 100,
        "completion_tokens": 7,
        "request_ids": ["resp-1"],
    }
    assert row["generation_snapshot"]["params"]["run_seconds"] == 0.05
    assert await _versions(session_factory, project_id) == []


def _caused(error: Exception, *causes: Exception) -> Exception:
    head = error
    for cause in causes:
        head.__cause__ = cause
        head = cause
    return error


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (UnexpectedModelBehavior("bad", _MARKER), "INVALID_OUTPUT"),
        (UsageLimitExceeded("too much"), "INVALID_OUTPUT"),
        (
            # What a request that hits its own 240 s limit looks like.
            _caused(ModelAPIError("m", "late"), Exception("sdk"), httpx.ReadTimeout("late")),
            "TIMEOUT",
        ),
        (httpx.ReadTimeout("late"), "TIMEOUT"),
        (ModelAPIError("m", f"refused: {_MARKER}"), "DRAFT_FAILED"),
        (RuntimeError(_MARKER), "DRAFT_FAILED"),
    ],
    ids=["structure", "limits", "request_timeout", "raw_timeout", "provider", "other"],
)
async def test_a_failed_call_fails_the_draft_and_leaves_the_protocol_alone(
    session_factory: Sessions, project_id: UUID, error: Exception, code: str
) -> None:
    draft_id = await _start(session_factory, project_id)
    attach_failed_usage(error, _SPENT)

    sink = await _run(session_factory, draft_id, RecordedLlm(fail={prompt.NAME: error}))

    state = await _state(session_factory, project_id)
    assert (state.status, state.error_code, state.input_text) == ("failed", code, _QUESTION)
    row = await _draft(session_factory, draft_id)
    assert row["generation_snapshot"]["usage"]["prompt_tokens"] == 100
    assert [e.outcome for e in sink.entries] == ["failed"]
    assert await _versions(session_factory, project_id) == []


@pytest.mark.parametrize("where", ["before_the_call", "in_the_write"])
async def test_a_timeout_that_is_not_the_calls_is_a_plain_failure(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    draft_id = await _start(session_factory, project_id)
    slow_database = TimeoutError("connect")

    async def time_out(*_args: Any, **_kwargs: Any) -> None:
        raise slow_database

    if where == "in_the_write":
        monkeypatch.setattr(runner, "write_project_columns", time_out)
    await _run(
        session_factory,
        draft_id,
        RecordedLlm(draft=_REPLY),
        engine_error=slow_database if where == "before_the_call" else None,
    )

    assert (await _draft(session_factory, draft_id))["error_code"] == "DRAFT_FAILED"


async def test_an_answer_without_its_ledger_row_is_not_written(
    session_factory: Sessions, project_id: UUID
) -> None:
    class Broken:
        async def record(self, *_args: Any, **_kwargs: Any) -> None:
            raise TimeoutError("ledger")

    draft_id = await _start(session_factory, project_id)

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY), sink=Broken())

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "DRAFT_FAILED")
    assert row["generation_snapshot"]["usage"]["prompt_tokens"] == 10
    assert await _versions(session_factory, project_id) == []


@pytest.mark.parametrize("why", ["empty_reply", "all_filled"])
async def test_nothing_to_fill_makes_no_version(
    session_factory: Sessions, project_id: UUID, why: str
) -> None:
    reply: dict[str, Any] = {}
    if why == "all_filled":
        reply = {"review_title": "T", "condition_studied": "C"}
        await _save(session_factory, project_id, 1, {**reply, "review_title": "Theirs"})
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id)

    await _run(session_factory, draft_id, RecordedLlm(draft=reply))

    assert await _versions(session_factory, project_id) == before
    state = await _state(session_factory, project_id)
    assert (state.status, state.filled, state.input_text) == ("nothing", [], _QUESTION)
    row = await _draft(session_factory, draft_id)
    assert row["result"] == {"values": reply, "skipped": []}
    assert row["seen_version"] == len(before)


async def _demote(sessions: Sessions, pid: UUID) -> None:
    await _sql(  # a project keeps at least one manager
        sessions,
        "INSERT INTO project_members (id, project_id, user_id, role) "
        "VALUES (gen_random_uuid(), :p, :u, 'manager')",
        p=str(pid),
        u=str(_COLLEAGUE),
    )
    await _sql(
        sessions,
        "UPDATE project_members SET role = 'reviewer' WHERE project_id = :p AND user_id = :u",
        p=str(pid),
        u=str(_USER),
    )


@pytest.mark.parametrize("when", ["before_the_call", "during_it"])
async def test_a_requester_who_is_no_longer_a_manager_writes_nothing(
    session_factory: Sessions, project_id: UUID, when: str
) -> None:
    draft_id = await _start(session_factory, project_id)

    async def demote(_call: Any = None) -> None:
        await _demote(session_factory, project_id)

    if when == "before_the_call":
        await demote()
    llm = RecordedLlm(draft=_REPLY, during=demote if when == "during_it" else None)
    await _run(session_factory, draft_id, llm)

    assert len(llm.calls) == (1 if when == "during_it" else 0)
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "ACCESS_LOST")
    assert (row["generation_snapshot"] is not None) is (when == "during_it")
    assert await _versions(session_factory, project_id) == []


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (MissingLLMKeyError("no key"), "MISSING_API_KEY"),
        (EngineRetiredError("gone"), "ENGINE_RETIRED"),
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
    ],
    ids=["key", "retired", "connection"],
)
async def test_an_engine_gone_since_the_start_names_the_problem(
    session_factory: Sessions, project_id: UUID, error: Exception, code: str
) -> None:
    draft_id = await _start(session_factory, project_id)
    llm = RecordedLlm(draft=_REPLY)

    sink = await _run(session_factory, draft_id, llm, engine_error=error)

    assert (llm.calls, sink.entries) == ([], [])
    row = await _draft(session_factory, draft_id)
    assert (row["error_code"], row["generation_snapshot"]) == (code, None)


async def test_the_trace_holds_engine_prompt_usage_and_result(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id)
    llm = RecordedLlm(draft={**_REPLY, "picots__population__description": "x" * 2_001})

    sink = await _run(session_factory, draft_id, llm, run_seconds=runner.RUN_SECONDS)

    row = await _draft(session_factory, draft_id)
    (call,) = llm.calls
    schema = json.dumps(
        call.output_model.model_json_schema(), sort_keys=True, separators=(",", ":")
    )
    assert "Title of the review" in schema  # the hints are part of what was sent
    assert row["generation_snapshot"] == {
        "engine": {
            "provider": "openai",
            "model": "gpt-test",
            "mode_requested": _ENGINE.mode_requested,
            "connection_id": None,
        },
        "prompt": {"name": prompt.NAME, "version": prompt.VERSION},
        "params": {
            "temperature": 0.1,
            "output_retries": 2,
            "request_limit": 3,
            "total_tokens_limit": 200_000,
            "max_output_tokens": 20_000,
            "timeout_seconds": 240,
            "run_seconds": 300,
        },
        "schema_sha256": hashlib.sha256(schema.encode()).hexdigest(),
        "inputs_sha256": hashlib.sha256(call.user_prompt.encode()).hexdigest(),
        "usage": {"prompt_tokens": 10, "completion_tokens": 5, "request_ids": ["recorded-1"]},
    }
    assert row["result"]["skipped"] == [
        {"key": "picots.population.description", "reason": "too_long"}
    ]
    assert "picots.population.description" not in row["result"]["values"]
    (entry,) = sink.entries
    assert (entry.pass_kind, entry.outcome, entry.prompt_version) == ("draft", "ok", prompt.VERSION)
    assert (entry.ctx.project_id, entry.ctx.owner_id) == (project_id, _USER)
    assert (entry.ctx.run_id, entry.ctx.attempt_id) == (None, None)
    assert (entry.ctx.provider, entry.ctx.model) == ("openai", "gpt-test")
    assert entry.ctx.key_scope == "user_byok"


async def test_a_failed_write_leaves_neither_version_nor_result(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    draft_id = await _start(session_factory, project_id)
    finish = ProtocolDraftRepository.finish

    async def broken(self: ProtocolDraftRepository, *args: Any, **kwargs: Any) -> bool:
        if kwargs["outcome"] == "done":
            raise RuntimeError("no")
        return await finish(self, *args, **kwargs)

    monkeypatch.setattr(ProtocolDraftRepository, "finish", broken)

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY))

    assert await _versions(session_factory, project_id) == []
    assert (await _page(session_factory, project_id)).document.review_title in (None, "")
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "DRAFT_FAILED")
    assert (row["result"], row["filled"]) == (None, [])
    assert row["generation_snapshot"]["usage"]["prompt_tokens"] == 10


class _Killed(BaseException):
    """The process dies here: nothing after this line runs, no handler either."""


@pytest.mark.parametrize(
    "line", ["call", "lock_open", "write_project_columns", "finish", "failure"]
)
async def test_a_worker_killed_after_the_claim_writes_nothing_and_is_not_repeated(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch, line: str
) -> None:
    draft_id = await _start(session_factory, project_id)

    async def die(*_args: Any, **_kwargs: Any) -> Any:
        raise _Killed

    llm = RecordedLlm(draft=_REPLY)
    with monkeypatch.context() as patch:
        if line == "call":
            llm.during = die
        elif line == "write_project_columns":
            patch.setattr(runner, "write_project_columns", die)
        elif line == "failure":  # the call failed and the worker dies recording it
            llm.fail = {prompt.NAME: RuntimeError("no")}
            patch.setattr(ProtocolDraftRepository, "finish", die)
        else:
            patch.setattr(ProtocolDraftRepository, line, die)
        with pytest.raises(_Killed):
            await _run(session_factory, draft_id, llm)

    second = RecordedLlm(draft=_REPLY)
    await _run(session_factory, draft_id, second)  # the broker delivers it again

    assert second.calls == []
    assert await _versions(session_factory, project_id) == []
    assert (await _state(session_factory, project_id)).status == "running"
    await _expire(session_factory, draft_id)
    state = await _state(session_factory, project_id)
    assert (state.status, state.error_code, state.input_text) == ("failed", "STOPPED", _QUESTION)


async def test_a_worker_killed_before_the_claim_is_committed_runs_on_redelivery(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    draft_id = await _start(session_factory, project_id)
    claim = ProtocolDraftRepository.claim

    async def die_after(self: ProtocolDraftRepository, *args: Any) -> Any:
        await claim(self, *args)
        raise _Killed

    with monkeypatch.context() as patch:
        patch.setattr(ProtocolDraftRepository, "claim", die_after)
        with pytest.raises(_Killed):
            await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY))

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY))

    assert len(await _versions(session_factory, project_id)) == 2


async def test_a_refused_finish_is_raised_without_the_row(
    session_factory: Sessions, project_id: UUID
) -> None:
    """Postgres quotes "Failing row contains (...)" in the error of a broken CHECK."""
    draft_id = await _start(session_factory, project_id, f"{_MARKER} a question")

    async with session_factory() as db:
        with pytest.raises(ProtocolDraftWriteError) as raised:
            await ProtocolDraftRepository(db).finish(
                project_id, draft_id, outcome="done", seen_version=0
            )

    assert _MARKER not in "".join(traceback.format_exception(raised.value))
    assert (raised.value.__cause__, raised.value.__context__) == (None, None)


@pytest.mark.parametrize(
    "case", ["done", "nothing", "invalid", "provider", "refused_finish", "refused_failure"]
)
async def test_no_log_line_holds_the_text(
    session_factory: Sessions,
    project_id: UUID,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    case: str,
) -> None:
    caplog.set_level(logging.DEBUG)
    draft_id = await _start(session_factory, project_id, f"{_MARKER} a question")
    llm = RecordedLlm(draft={} if case == "nothing" else {"review_title": _MARKER})
    if case == "invalid":
        llm.fail = {prompt.NAME: UnexpectedModelBehavior("bad", f'{{"title": "{_MARKER}"}}')}
    elif case == "provider":
        llm.fail = {prompt.NAME: ModelAPIError("m", f"cannot read: {_MARKER}")}
    elif case.startswith("refused"):
        finish = ProtocolDraftRepository.finish

        async def break_a_check(self: ProtocolDraftRepository, *args: Any, **kwargs: Any) -> bool:
            if kwargs["outcome"] == "done" or case == "refused_failure":
                kwargs["error_code"] = None if kwargs["outcome"] == "failed" else "TIMEOUT"
            return await finish(self, *args, **kwargs)

        monkeypatch.setattr(ProtocolDraftRepository, "finish", break_a_check)

    with capture_logs() as logs:
        if case == "refused_failure":
            with pytest.raises(ProtocolDraftWriteError) as raised:
                await _run(session_factory, draft_id, llm)
            assert _MARKER not in "".join(traceback.format_exception(raised.value))
        else:
            await _run(session_factory, draft_id, llm)

    assert logs
    assert _MARKER not in repr(logs)
    assert _MARKER not in caplog.text


@pytest.mark.parametrize("answers", [True, False], ids=["answers", "echoes_the_prompt_in_an_error"])
async def test_the_whole_task_writes_and_leaks_nothing(
    session_factory: Sessions,
    project_id: UUID,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capfire: CaptureLogfire,
    answers: bool,
) -> None:
    """The real task, call, spans and ledger; only the provider is a stand-in."""
    caplog.set_level(logging.DEBUG)
    title = f"{_MARKER} title"

    async def respond(_messages: Any, _info: AgentInfo) -> ModelResponse:
        if not answers:
            raise ModelAPIError("gpt-test", f"cannot read: {_QUESTION}")
        return ModelResponse(
            parts=[TextPart(json.dumps({"review_title": title}))],
            usage=RequestUsage(input_tokens=100, output_tokens=7),
        )

    def model_for(_db: AsyncSession) -> Any:
        async def build(*_args: Any, **_kwargs: Any) -> Any:
            return FunctionModel(respond), "user_byok"

        return build

    monkeypatch.setattr(protocol_draft_tasks, "draft_model_for", model_for)
    draft_id = await _start(session_factory, project_id)

    with capture_logs() as logs:
        result = await asyncio.to_thread(run_protocol_draft_task.apply, args=[str(draft_id)])

    assert (result.state, result.result) == ("SUCCESS", None)
    state = await _state(session_factory, project_id)
    async with session_factory() as db:
        ledger = await db.execute(
            text(
                "SELECT pass_kind, outcome, prompt_tokens FROM ai_usage_ledger "
                "WHERE project_id = :p"
            ),
            {"p": str(project_id)},
        )
        rows = [tuple(row) for row in ledger]
    if answers:
        assert (state.status, state.filled) == ("done", ["review_title"])
        assert rows == [("draft", "ok", 100)]
    else:
        assert (state.status, state.error_code) == ("failed", "DRAFT_FAILED")
        assert rows == [("draft", "failed", 0)]
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and logs
    assert _MARKER not in repr(spans) + repr(logs) + caplog.text


# =================== WHOSE KEY, AND CLAUDE STOPPING EARLY ===================

_CLAUDE = LlmTarget(provider="anthropic", model="claude-sonnet-5-6")


@pytest.fixture
def claude(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], list[dict[str, Any]]]:
    """Claude answers a usable title and gives this reason for stopping."""
    monkeypatch.setattr(pydantic_ai.models, "ALLOW_MODEL_REQUESTS", True)
    # The deployment's other Claude key is never the one a draft runs on.
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "sk-everybody")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", "sk-deployment")
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 10)

    def install(stop: str) -> list[dict[str, Any]]:
        sent: list[dict[str, Any]] = []

        async def answer(_transport: Any, request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            sent.append({**body, "key": request.headers["x-api-key"]})
            call = {
                "type": "tool_use",
                "id": "toolu_1",
                "name": body["tools"][0]["name"],
                "input": {"review_title": "Walking after stroke"},
            }
            return httpx.Response(
                200,
                json={
                    "id": "msg_1",
                    "type": "message",
                    "role": "assistant",
                    "model": body["model"],
                    "content": [call],
                    "stop_reason": stop,
                    "stop_sequence": None,
                    "usage": {"input_tokens": 100, "output_tokens": 7},
                },
                request=request,
            )

        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", answer)
        return sent

    return install


async def _run_for_real(sessions: Sessions, draft_id: UUID) -> RecordingUsageSink:
    """The worker's own key ladder and the real call; only the transport is a stand-in."""
    sink = RecordingUsageSink()
    async with sessions() as db:
        await runner.run_protocol_draft(
            db, draft_id, llm=extract_structured, sink=sink, model_for=draft_model_for(db)
        )
    return sink


async def test_a_draft_promised_the_deployment_key_runs_on_it(
    session_factory: Sessions, project_id: UUID, claude: Callable[[str], list[dict[str, Any]]]
) -> None:
    sent = claude("tool_use")
    draft_id = await _start(session_factory, project_id, engine=_CLAUDE, deployment_key=True)

    sink = await _run_for_real(session_factory, draft_id)

    (body,) = sent
    assert (body["key"], body["model"], body["max_tokens"]) == (
        "sk-deployment",
        _CLAUDE.model,
        20_000,
    )
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["filled"]) == ("done", ["review_title"])
    params = row["generation_snapshot"]["params"]
    assert (params.get("temperature"), params["effort"]) == (None, "low")
    assert [entry.ctx.key_scope for entry in sink.entries] == ["global_service"]
    assert "sk-deployment" not in repr(row) + repr(sink.entries)


async def _own_claude_key(sessions: Sessions, pid: UUID) -> None:
    """The project's, so that it goes with the project."""
    async with sessions() as db:
        await LlmConnectionService(db).create_project(
            project_id=pid,
            created_by=_USER,
            payload=ProjectConnectionCreateRequest(
                provider="anthropic", label="k", api_key=SecretStr("sk-own")
            ),
        )
        await db.commit()


@pytest.mark.parametrize("promised", [True, False])
async def test_an_own_key_comes_first_when_the_draft_runs(
    session_factory: Sessions,
    project_id: UUID,
    claude: Callable[[str], list[dict[str, Any]]],
    promised: bool,
) -> None:
    """Also one that was added after the start."""
    sent = claude("tool_use")
    await _own_claude_key(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, engine=_CLAUDE, deployment_key=promised)

    sink = await _run_for_real(session_factory, draft_id)

    assert [body["key"] for body in sent] == ["sk-own"]
    assert [entry.ctx.key_scope for entry in sink.entries] == ["project_shared"]


@pytest.mark.parametrize("why", ["own_key_gone", "switched_off", "key_taken_away"])
async def test_a_draft_without_the_promise_never_falls_back_to_the_deployment_key(
    session_factory: Sessions,
    project_id: UUID,
    claude: Callable[[str], list[dict[str, Any]]],
    monkeypatch: pytest.MonkeyPatch,
    why: str,
) -> None:
    """Admitted on an own key that was removed since, or the owner set the limit to 0, or
    took the key away. The deployment's other Claude key does not step in."""
    sent = claude("tool_use")
    if why == "switched_off":
        monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 0)
    elif why == "key_taken_away":
        monkeypatch.setattr(settings, "PROTOCOL_DRAFT_ANTHROPIC_API_KEY", None)
    draft_id = await _start(
        session_factory, project_id, engine=_CLAUDE, deployment_key=why != "own_key_gone"
    )

    sink = await _run_for_real(session_factory, draft_id)

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "MISSING_API_KEY")
    assert (sent, sink.entries) == ([], [])


@pytest.mark.parametrize("stop", ["refusal", "max_tokens", "a_reason_nobody_knows"])
async def test_a_reply_claude_did_not_finish_is_a_failed_draft(
    session_factory: Sessions,
    project_id: UUID,
    claude: Callable[[str], list[dict[str, Any]]],
    stop: str,
) -> None:
    sent = claude(stop)
    draft_id = await _start(session_factory, project_id, engine=_CLAUDE, deployment_key=True)

    sink = await _run_for_real(session_factory, draft_id)

    assert len(sent) == 1
    state = await _state(session_factory, project_id)
    assert (state.status, state.error_code, state.input_text) == (
        "failed",
        "INVALID_OUTPUT",
        _QUESTION,
    )
    assert await _versions(session_factory, project_id) == []
    row = await _draft(session_factory, draft_id)
    spent = {"prompt_tokens": 100, "completion_tokens": 7, "request_ids": ["msg_1"]}
    assert row["generation_snapshot"]["usage"] == spent
    (entry,) = sink.entries
    assert (entry.outcome, entry.usage) == ("failed", LlmUsage(100, 7, ["msg_1"]))


# =================== THE USE OF A DRAFT THAT ASKED NOBODY ===================


@pytest_asyncio.fixture
async def uses(
    session_factory: Sessions, project_id: UUID
) -> AsyncGenerator[Callable[[UUID], Awaitable[int]], None]:
    """Take a use for a draft, once; then count the uses it has."""
    del project_id
    taken: list[UUID] = []

    async def count(draft_id: UUID) -> int:
        async with session_factory() as db:
            if draft_id not in taken:
                taken.append(draft_id)
                await ProtocolDraftUseRepository(db).add(_USER, draft_id, kind="draft")
                await db.commit()
            found = await db.scalar(
                text("SELECT count(*) FROM public.protocol_draft_uses WHERE draft_id = :d"),
                {"d": str(draft_id)},
            )
            assert isinstance(found, int)
            return found

    yield count
    for draft_id in taken:
        await _sql(
            session_factory,
            "DELETE FROM public.protocol_draft_uses WHERE draft_id = :d",
            d=str(draft_id),
        )


Uses = Callable[[UUID], Awaitable[int]]


@pytest.mark.parametrize("why", ["no_key", "retired", "connection", "access_lost"])
async def test_a_draft_that_asked_nobody_gives_its_use_back(
    session_factory: Sessions, project_id: UUID, uses: Uses, why: str
) -> None:
    draft_id = await _start(session_factory, project_id, deployment_key=True)
    assert await uses(draft_id) == 1
    errors: dict[str, Exception] = {
        "no_key": MissingLLMKeyError("no key"),
        "retired": EngineRetiredError("gone"),
        "connection": ConnectionUnavailableError("gone"),
    }
    if why == "access_lost":
        await _demote(session_factory, project_id)
    llm = RecordedLlm(draft=_REPLY)

    await _run(session_factory, draft_id, llm, engine_error=errors.get(why), promised=True)

    assert (llm.calls, (await _draft(session_factory, draft_id))["outcome"]) == ([], "failed")
    assert await uses(draft_id) == 0
    again = RecordedLlm(draft=_REPLY)
    await _run(session_factory, draft_id, again, promised=True)  # it cannot run for free later
    assert (again.calls, await uses(draft_id)) == ([], 0)


@pytest.mark.parametrize("why", ["provider", "timeout", "done", "access_lost_after"])
async def test_a_draft_whose_request_may_have_left_keeps_its_use(
    session_factory: Sessions, project_id: UUID, uses: Uses, why: str
) -> None:
    draft_id = await _start(session_factory, project_id, deployment_key=True)
    assert await uses(draft_id) == 1
    llm = RecordedLlm(draft=_REPLY)
    if why == "provider":  # nobody can tell whether it arrived
        llm.fail = {prompt.NAME: ModelAPIError("m", "cannot connect")}
    elif why == "timeout":
        llm.fail = {prompt.NAME: TimeoutError()}
    elif why == "access_lost_after":

        async def removed(_call: Any) -> None:
            await _demote(session_factory, project_id)

        llm.during = removed

    await _run(session_factory, draft_id, llm, promised=True)

    assert (await _draft(session_factory, draft_id))["outcome"] == (
        "done" if why == "done" else "failed"
    )
    assert await uses(draft_id) == 1


async def test_a_draft_that_was_closed_before_its_worker_noticed_keeps_its_use(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    """A later start already closed it: whoever closes a draft settles its use."""
    draft_id = await _start(session_factory, project_id, deployment_key=True)
    assert await uses(draft_id) == 1

    async def closed_meanwhile(*_args: Any, **_kwargs: Any) -> Any:
        async with session_factory() as db:
            await ProtocolDraftRepository(db).finish(
                project_id, draft_id, outcome="failed", error_code="STOPPED", seen_version=0
            )
            await db.commit()
        raise MissingLLMKeyError("no key")

    async with session_factory() as db:
        await runner.run_protocol_draft(
            db,
            draft_id,
            llm=RecordedLlm(draft=_REPLY),
            sink=RecordingUsageSink(),
            model_for=closed_meanwhile,
        )

    assert (await _draft(session_factory, draft_id))["error_code"] == "STOPPED"
    assert await uses(draft_id) == 1
