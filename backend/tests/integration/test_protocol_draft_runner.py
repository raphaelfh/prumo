"""The run of an AI protocol draft: perhaps a question, one version, only what is still empty."""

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
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.error_handler import AppError
from app.llm.extractor import CallOptions, LlmUsage, attach_failed_usage, extract_structured
from app.llm.prompts import protocol_draft as prompt
from app.llm.prompts import protocol_question as question_prompt
from app.llm.provider import MissingLLMKeyError
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import (
    ProtocolDraftRepository,
    ProtocolDraftWriteError,
)
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.common import ApiErrorCode
from app.schemas.llm_connection import ProjectConnectionCreateRequest
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol import ProtocolFieldsWrite
from app.schemas.protocol_draft import DraftKind, ProtocolDraftChoice, ProtocolDraftRead
from app.schemas.screening import ScreeningDecisionCreate, ScreeningPolicyWrite
from app.services import protocol_draft_runner as runner
from app.services import protocol_draft_service as service
from app.services import protocol_draft_uses
from app.services.llm_connection_service import (
    ConnectionUnavailableError,
    LlmConnectionService,
)
from app.services.llm_engine_service import EngineRetiredError
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_again import Basis, again_basis
from app.services.protocol_draft_engine import DraftEngine, draft_model_for
from app.services.protocol_draft_fields import source_of
from app.services.protocol_draft_question import QUESTION_LIMITS, QuestionReply
from app.services.protocol_page_service import (
    ProtocolConflictError,
    confirm_review_type,
    read_protocol,
    restore_version,
    save_protocol,
)
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from app.services.screening_policy_service import ScreeningPolicyService
from app.services.screening_review_service import ScreeningReviewService
from app.worker import queue_health
from app.worker.tasks import protocol_draft_tasks
from app.worker.tasks.protocol_draft_tasks import run_protocol_draft_task
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project
from tests.integration.helpers.protocol_drafted import drafted
from tests.integration.helpers.protocol_marked import marked
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import (
    enroll_articles,
    make_screening_article,
    set_policy,
)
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
    kind: DraftKind = "draft",
    choice: dict[str, Any] | None = None,
    may_replace: bool = False,
) -> UUID:
    source = "idea" if choice else source_of(body)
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
                "system_prompt": prompt.system_prompt(source, chosen=choice is not None),
            },
            deployment_key=deployment_key,
            kind=kind,
            choice=choice,
            may_replace=may_replace,
            seen_version=await latest_version_number(db, pid) or 0,
            queue_seconds=300,
        )
        await db.commit()
        return draft.id


def _model_for(
    error: BaseException | None = None, *, promised: bool = False, scope: str = "user_byok"
) -> Callable[..., Awaitable[Any]]:
    async def model_for(
        target: LlmTarget, *, user_id: UUID, project_id: UUID, deployment_key: bool
    ) -> Any:
        del project_id
        assert (target, user_id, deployment_key) == (_ENGINE, _USER, promised)
        if error is not None:
            raise error
        return TestModel(), scope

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
    scope: str = "user_byok",
    clock: Callable[[], float] = lambda: 0.0,  # still: what is left is all of it
) -> RecordingUsageSink:
    sink = sink or RecordingUsageSink()
    async with sessions() as db:
        await runner.run_protocol_draft(
            db,
            draft_id,
            llm=llm,
            sink=sink,
            model_for=_model_for(engine_error, promised=promised, scope=scope),
            run_seconds=run_seconds,
            clock=clock,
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
    sessions: Sessions,
    pid: UUID,
    base: int,
    fields: dict[str, Any],
    *,
    commit: bool = True,
    user: UUID = _COLLEAGUE,
) -> None:
    async with sessions() as db:
        await save_protocol(
            db,
            pid,
            user_id=user,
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


# =================== THE QUESTION STEP ===================

_GLOBAL = "global_service"
_CANDIDATE_MARKER = "CANDIDATE-MARKER-9b1c"


def _candidate(question: str, review_type: str = "diagnostic") -> dict[str, Any]:
    return {
        "question": question,
        "review_type": review_type,
        "choose_if": "whether it helps",
        "assumes": "That you mean adults.",
        "condition": "Stroke",
        "keywords": ["walking"],
    }


_VAGUE: dict[str, Any] = {
    "answerable": False,
    "candidates": [
        _candidate("Does walking training help after a stroke?", "interventional"),
        _candidate(f"How accurate are walking tests after a stroke? {_CANDIDATE_MARKER}"),
    ],
}


def _is_question(call: Any) -> bool:
    return call.prompt_name == question_prompt.NAME


def _names(llm: RecordedLlm) -> list[str]:
    return [call.prompt_name for call in llm.calls]


_BOTH_CALLS = [question_prompt.NAME, prompt.NAME]

Start = Callable[..., Awaitable[UUID]]


@pytest_asyncio.fixture
async def counted(session_factory: Sessions, project_id: UUID) -> AsyncGenerator[Start, None]:
    """Start an ``ask`` draft as one on the deployment's key starts: its draft use taken."""
    taken: list[UUID] = []

    async def start(body: str = _QUESTION, **kwargs: Any) -> UUID:
        kwargs.setdefault("kind", "ask")
        draft_id = await _start(session_factory, project_id, body, deployment_key=True, **kwargs)
        taken.append(draft_id)
        async with session_factory() as db:
            await ProtocolDraftUseRepository(db).add(_USER, draft_id, kind="draft")
            await db.commit()
        return draft_id

    yield start
    for draft_id in taken:
        await _sql(
            session_factory,
            "DELETE FROM public.protocol_draft_uses WHERE draft_id = :d",
            d=str(draft_id),
        )


async def _run_counted(
    sessions: Sessions, draft_id: UUID, llm: RecordedLlm, **kwargs: Any
) -> RecordingUsageSink:
    return await _run(sessions, draft_id, llm, promised=True, scope=_GLOBAL, **kwargs)


async def _kinds(sessions: Sessions, draft_id: UUID) -> list[str]:
    """The uses this draft holds."""
    async with sessions() as db:
        rows = await db.execute(
            text("SELECT kind FROM public.protocol_draft_uses WHERE draft_id = :d ORDER BY kind"),
            {"d": str(draft_id)},
        )
        return list(rows.scalars())


@pytest_asyncio.fixture
async def questions_asked(
    session_factory: Sessions,
) -> AsyncGenerator[Callable[[int], Awaitable[None]], None]:
    """Give the requester that many question uses of today."""
    seeded: list[str] = []

    async def seed(count: int) -> None:
        for _ in range(count):
            draft_id = uuid4()
            seeded.append(str(draft_id))
            async with session_factory() as db:
                await ProtocolDraftUseRepository(db).add(_USER, draft_id, kind="question")
                await db.commit()

    yield seed
    for draft_id in seeded:
        await _sql(
            session_factory,
            "DELETE FROM public.protocol_draft_uses WHERE draft_id = :d",
            d=draft_id,
        )


async def test_a_vague_idea_ends_asked(
    session_factory: Sessions, project_id: UUID, counted: Start
) -> None:
    draft_id = await counted()
    llm = RecordedLlm(draft=_REPLY, question=_VAGUE)

    with capture_logs() as logs:
        sink = await _run_counted(session_factory, draft_id, llm)

    (call,) = llm.calls
    assert call.prompt_name == question_prompt.NAME
    assert call.system_prompt == question_prompt.system_prompt()
    assert call.user_prompt == question_prompt.render_user_prompt(_QUESTION)
    assert call.output_model is QuestionReply
    assert call.options == CallOptions(
        max_output_tokens=6_000,
        timeout_seconds=30,
        private=True,
        sdk_retries=False,
        complete_only=True,
        effort="low",
    )
    assert (QUESTION_LIMITS.request_limit, QUESTION_LIMITS.total_tokens_limit) == (2, 30_000)
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["filled"]) == ("asked", None, [])
    assert (row["result"], row["generation_snapshot"]) == (None, None)
    record = row["question"]
    assert record["ending"] == "vague"
    assert record["candidates"] == _VAGUE["candidates"]
    assert record["prompt"] == {
        "name": question_prompt.NAME,
        "version": question_prompt.VERSION,
        "system_prompt": question_prompt.system_prompt(),
    }
    assert record["engine"]["model"] == "gpt-test"
    assert record["params"] == {
        "temperature": 0.1,
        "max_output_tokens": 6_000,
        "output_retries": 2,
        "request_limit": 2,
        "total_tokens_limit": 30_000,
        "timeout_seconds": 30,
        "run_seconds": 30,
    }
    assert record["inputs_sha256"] == hashlib.sha256(call.user_prompt.encode()).hexdigest()
    schema = json.dumps(QuestionReply.model_json_schema(), sort_keys=True, separators=(",", ":"))
    assert record["schema_sha256"] == hashlib.sha256(schema.encode()).hexdigest()
    assert record["usage"]["prompt_tokens"] == 10
    assert "error_type" not in record
    assert _MARKER not in json.dumps(record)
    assert await _kinds(session_factory, draft_id) == ["question"]
    assert await _versions(session_factory, project_id) == []
    (entry,) = sink.entries
    assert (entry.pass_kind, entry.outcome) == ("draft", "ok")
    assert entry.ctx.key_scope == _GLOBAL
    (event,) = [line for line in logs if line["event"] == "protocol_draft.asked"]
    assert (event["draft_id"], event["ending"], event["candidates"]) == (str(draft_id), "vague", 2)


async def test_a_clear_idea_goes_on(session_factory: Sessions, counted: Start) -> None:
    draft_id = await counted()
    llm = RecordedLlm(draft=_REPLY)

    sink = await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == _BOTH_CALLS
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["filled"]) == ("done", _FILLED)
    assert (row["question"]["ending"], row["question"]["candidates"]) == ("clear", [])
    assert row["question"]["usage"]["request_ids"] == ["recorded-1"]
    assert row["generation_snapshot"]["usage"]["request_ids"] == ["recorded-2"]
    assert [entry.outcome for entry in sink.entries] == ["ok", "ok"]
    assert await _kinds(session_factory, draft_id) == ["draft", "question"]


class _LedgerDownOnce(RecordingUsageSink):
    failed = False

    async def record(self, *args: Any, **kwargs: Any) -> None:
        if not self.failed:
            self.failed = True
            raise TimeoutError("ledger")
        await super().record(*args, **kwargs)


@pytest.mark.parametrize(
    ("why", "ending", "error_type"),
    [
        ("provider", "failed", "ModelAPIError"),
        ("slow", "timeout", "TimeoutError"),
        ("unusable", "unusable", None),
        ("one_candidate", "unusable", None),
        ("ledger", "failed", "UsageLedgerWriteError"),
        ("limit", "limit", None),
    ],
)
async def test_whatever_goes_wrong_the_draft_goes_on(
    session_factory: Sessions,
    counted: Start,
    questions_asked: Callable[[int], Awaitable[None]],
    monkeypatch: pytest.MonkeyPatch,
    why: str,
    ending: str,
    error_type: str | None,
) -> None:
    llm = RecordedLlm(draft=_REPLY, question=_VAGUE)
    if why == "provider":
        llm.fail = {question_prompt.NAME: ModelAPIError("m", f"cannot read: {_MARKER}")}
    elif why == "slow":  # the bound is the step's ``seconds``, shortened here
        monkeypatch.setattr(runner, "QUESTION_SECONDS", 0.05)

        async def hang(call: Any) -> None:
            if _is_question(call):
                await asyncio.Event().wait()

        llm.during = hang
    elif why == "unusable":
        llm.question = {"answerable": False, "candidates": []}
    elif why == "one_candidate":
        llm.question = {"answerable": False, "candidates": _VAGUE["candidates"][:1]}
    elif why == "limit":
        await questions_asked(20)
    draft_id = await counted()

    async with asyncio.timeout(10):
        await _run_counted(
            session_factory,
            draft_id,
            llm,
            sink=_LedgerDownOnce() if why == "ledger" else None,
        )

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["filled"]) == ("done", _FILLED)
    assert _names(llm) == ([prompt.NAME] if why == "limit" else _BOTH_CALLS)
    record = row["question"]
    assert (record["ending"], record.get("error_type")) == (ending, error_type)
    assert record.get("candidates", []) == []
    assert _MARKER not in json.dumps(record)
    taken = ["draft"] if why == "limit" else ["draft", "question"]
    assert await _kinds(session_factory, draft_id) == taken


async def test_the_21st_question_calls_nothing_and_drafts(
    session_factory: Sessions,
    counted: Start,
    questions_asked: Callable[[int], Awaitable[None]],
) -> None:
    await questions_asked(19)
    twentieth = await counted()
    llm = RecordedLlm(draft={}, question=_VAGUE)
    llm.question = {"answerable": True}
    await _run_counted(session_factory, twentieth, llm)
    assert _names(llm) == _BOTH_CALLS
    assert await _kinds(session_factory, twentieth) == ["draft", "question"]

    next_one = await counted()
    again = RecordedLlm(draft=_REPLY, question=_VAGUE)
    await _run_counted(session_factory, next_one, again)

    assert _names(again) == [prompt.NAME]
    row = await _draft(session_factory, next_one)
    assert (row["outcome"], row["question"]) == ("done", {"ending": "limit"})
    assert await _kinds(session_factory, next_one) == ["draft"]


async def test_the_used_up_limit_lets_the_person_go_before_the_row_is_written(
    session_factory: Sessions,
    counted: Start,
    questions_asked: Callable[[int], Awaitable[None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A start locks a draft row, then the person: the run must not hold them the other way."""
    await questions_asked(20)
    draft_id = await counted()
    free: list[bool] = []
    keep = ProtocolDraftRepository.keep_question

    async def checked(self: ProtocolDraftRepository, *args: Any) -> bool:
        free.append(await _person_is_free(session_factory))
        return await keep(self, *args)

    monkeypatch.setattr(ProtocolDraftRepository, "keep_question", checked)

    await _run_counted(session_factory, draft_id, RecordedLlm(draft=_REPLY))

    assert free == [True]


@pytest.mark.parametrize("scope", ["user_byok", "project_shared"])
async def test_an_own_key_takes_no_question_use(
    session_factory: Sessions,
    project_id: UUID,
    questions_asked: Callable[[int], Awaitable[None]],
    scope: str,
) -> None:
    await questions_asked(20)  # the limit is the deployment key's alone
    draft_id = await _start(session_factory, project_id, kind="ask")
    llm = RecordedLlm(question=_VAGUE)

    await _run(session_factory, draft_id, llm, scope=scope)

    assert (await _draft(session_factory, draft_id))["outcome"] == "asked"
    assert await _kinds(session_factory, draft_id) == []


async def test_the_question_use_stays_when_the_draft_fails(
    session_factory: Sessions, counted: Start
) -> None:
    draft_id = await counted()
    llm = RecordedLlm(fail={prompt.NAME: ModelAPIError("m", "down")})

    await _run_counted(session_factory, draft_id, llm)

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "DRAFT_FAILED")
    assert row["question"]["ending"] == "clear"
    assert await _kinds(session_factory, draft_id) == ["draft", "question"]


@pytest.mark.parametrize(
    "case", ["long_text", "protocol_with_a_title", "kind_draft", "choice", "previous_api"]
)
async def test_nothing_is_asked(
    session_factory: Sessions, project_id: UUID, counted: Start, case: str
) -> None:
    if case == "long_text":
        draft_id = await counted("x" * 1_000)
    elif case == "protocol_with_a_title":
        await _save(session_factory, project_id, 1, {"review_title": "Theirs"})
        draft_id = await counted()
    elif case == "kind_draft":
        draft_id = await counted(kind="draft")
    elif case == "choice":
        draft_id = await counted(kind="draft", choice=_CHOICE)
    else:  # a row of the previous API names no kind and no choice
        draft_id = uuid4()
        await _sql(
            session_factory,
            "INSERT INTO public.protocol_drafts (id, project_id, created_by, request_id, "
            "source, input_text, engine, prompt, seen_version, deadline) VALUES (:id, :p, :u, "
            "gen_random_uuid(), 'idea', :t, CAST(:e AS jsonb), CAST(:r AS jsonb), 0, "
            "clock_timestamp() + interval '5 minutes')",
            id=str(draft_id),
            p=str(project_id),
            u=str(_USER),
            t=_QUESTION,
            e=_ENGINE.model_dump_json(),
            r=json.dumps(
                {
                    "name": prompt.NAME,
                    "version": prompt.VERSION,
                    "system_prompt": prompt.system_prompt("idea"),
                }
            ),
        )
    llm = RecordedLlm(draft=_REPLY, question=_VAGUE)

    await _run(
        session_factory,
        draft_id,
        llm,
        scope=_GLOBAL,
        promised=case != "previous_api",
    )

    assert _names(llm) == [prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert row["outcome"] == "done"
    skipped = {"ending": "skipped"}
    assert row["question"] == (skipped if case in ("long_text", "protocol_with_a_title") else None)
    assert "question" not in await _kinds(session_factory, draft_id)


async def _agent_writes(sessions: Sessions, pid: UUID) -> None:
    async with sessions() as db:

        async def write() -> None:
            project = await ProjectRepository(db).lock_for_update(pid)
            assert project is not None
            await write_project_columns(db, project, columns={"review_title": "Theirs"})

        actor = VersionActor(user_id=_COLLEAGUE, origin="agent", agent_connection_id=uuid4())
        await versioned_write(db, pid, actor=actor, write=write)
        await db.commit()


async def _colleague_writes(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 1, {"review_title": "Theirs"})


@pytest.mark.parametrize("who", [_colleague_writes, _agent_writes], ids=["colleague", "agent"])
async def test_text_that_came_meanwhile_is_never_asked(
    session_factory: Sessions,
    project_id: UUID,
    counted: Start,
    who: Callable[[Sessions, UUID], Awaitable[None]],
) -> None:
    draft_id = await counted()

    async def meanwhile(call: Any) -> None:
        if _is_question(call):
            await who(session_factory, project_id)

    llm = RecordedLlm(draft=_REPLY, question=_VAGUE, during=meanwhile)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == _BOTH_CALLS
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["filled"]) == ("done", _FILLED[1:])
    assert row["question"]["ending"] == "vague"
    assert (await _page(session_factory, project_id)).document.review_title == "Theirs"
    assert await _kinds(session_factory, draft_id) == ["draft", "question"]


_SEARCH_ONLY: dict[str, Any] = {
    "search_strategy": "stroke AND walking",
    "protocol_metadata": {"databases": ["PubMed"]},
}


async def test_a_search_only_protocol_is_still_asked(
    session_factory: Sessions, project_id: UUID, counted: Start
) -> None:
    await _save(session_factory, project_id, 1, _SEARCH_ONLY)
    draft_id = await counted()
    llm = RecordedLlm(draft=_REPLY, question=_VAGUE)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    assert (await _draft(session_factory, draft_id))["outcome"] == "asked"


async def test_a_search_saved_meanwhile_does_not_stop_the_question(
    session_factory: Sessions, project_id: UUID, counted: Start
) -> None:
    draft_id = await counted()

    async def meanwhile(call: Any) -> None:
        if _is_question(call):
            await _save(session_factory, project_id, 1, _SEARCH_ONLY)

    llm = RecordedLlm(draft=_REPLY, question=_VAGUE, during=meanwhile)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    assert (await _draft(session_factory, draft_id))["outcome"] == "asked"
    assert len(await _versions(session_factory, project_id)) == 2


async def test_the_draft_gets_what_is_left_of_the_time(
    session_factory: Sessions, counted: Start
) -> None:
    draft_id = await counted()
    now = [0.0]

    async def spend(call: Any) -> None:
        if _is_question(call):
            now[0] = 29.95  # of 30
        else:
            await asyncio.Event().wait()

    async with asyncio.timeout(10):
        await _run_counted(
            session_factory,
            draft_id,
            RecordedLlm(during=spend),
            run_seconds=30,
            clock=lambda: now[0],
        )

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "TIMEOUT")
    assert row["generation_snapshot"]["params"]["run_seconds"] == pytest.approx(0.05)


@pytest.mark.parametrize("reply", [_VAGUE, {"answerable": True}], ids=["vague", "clear"])
async def test_a_lost_membership_spends_nothing_more(
    session_factory: Sessions, project_id: UUID, counted: Start, reply: dict[str, Any]
) -> None:
    draft_id = await counted()

    async def demote(_call: Any) -> None:
        await _demote(session_factory, project_id)

    llm = RecordedLlm(draft=_REPLY, question=reply, during=demote)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "ACCESS_LOST")
    assert row["generation_snapshot"] is None
    assert row["question"]["ending"] == ("vague" if reply is _VAGUE else "clear")
    assert await _kinds(session_factory, draft_id) == ["question"]


async def test_a_vague_draft_that_ran_out_of_time_is_stopped_not_asked(
    session_factory: Sessions, counted: Start
) -> None:
    draft_id = await counted()

    async def expire(_call: Any) -> None:
        await _expire(session_factory, draft_id)

    llm = RecordedLlm(question=_VAGUE, during=expire)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "STOPPED")
    assert await _kinds(session_factory, draft_id) == ["question"]


@pytest.mark.parametrize("reply", [_VAGUE, {"answerable": True}], ids=["vague", "clear"])
async def test_a_draft_closed_meanwhile_spends_no_second_call(
    session_factory: Sessions, project_id: UUID, counted: Start, reply: dict[str, Any]
) -> None:
    """A later start closed it while its question ran: no write would be taken any more."""
    draft_id = await counted()

    async def close(call: Any) -> None:
        if not _is_question(call):
            return
        async with session_factory() as db:
            await ProtocolDraftRepository(db).finish(
                project_id, draft_id, outcome="failed", error_code="STOPPED", seen_version=0
            )
            await db.commit()

    llm = RecordedLlm(draft=_REPLY, question=reply, during=close)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["question"]) == ("failed", "STOPPED", None)
    assert await _kinds(session_factory, draft_id) == ["question"]


@pytest.mark.parametrize("reply", [_VAGUE, {"answerable": True}], ids=["vague", "clear"])
async def test_a_question_that_ran_past_the_deadline_is_not_followed_by_a_draft(
    session_factory: Sessions, counted: Start, reply: dict[str, Any]
) -> None:
    draft_id = await counted()

    async def expire(call: Any) -> None:
        if _is_question(call):
            await _expire(session_factory, draft_id)

    llm = RecordedLlm(draft=_REPLY, question=reply, during=expire)

    await _run_counted(session_factory, draft_id, llm)

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["question"]) == ("failed", "STOPPED", None)
    assert await _kinds(session_factory, draft_id) == ["question"]


@pytest.mark.parametrize("spent", [30.0, 45.0], ids=["all_of_it", "more"])
async def test_no_time_left_makes_no_draft_call(
    session_factory: Sessions, counted: Start, spent: float
) -> None:
    draft_id = await counted()
    now = [0.0]

    async def spend(call: Any) -> None:
        if _is_question(call):
            now[0] = spent
        else:
            await asyncio.Event().wait()

    llm = RecordedLlm(during=spend)

    async with asyncio.timeout(10):
        await _run_counted(session_factory, draft_id, llm, run_seconds=30, clock=lambda: now[0])

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"]) == ("failed", "TIMEOUT")
    assert row["generation_snapshot"] is None
    assert await _kinds(session_factory, draft_id) == ["question"]


async def _project_is_free(sessions: Sessions, pid: UUID) -> bool:
    async with sessions() as db:
        try:
            await db.execute(
                text("SELECT 1 FROM public.projects WHERE id = :id FOR UPDATE NOWAIT"),
                {"id": str(pid)},
            )
        except DBAPIError:
            return False
        return True


async def _person_is_free(sessions: Sessions) -> bool:
    async with sessions() as db:
        await db.execute(text("SET LOCAL lock_timeout = '200ms'"))
        try:
            await protocol_draft_uses.locked_full_until(db, _USER, kind="question")
        except DBAPIError:
            return False
        return True


@pytest.mark.parametrize("path", ["clear", "own_key", "filled_meanwhile"])
async def test_no_call_holds_a_lock(
    session_factory: Sessions,
    project_id: UUID,
    counted: Start,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    if path == "own_key":
        draft_id = await _start(session_factory, project_id, kind="ask")
    else:
        draft_id = await counted()
    seen: list[tuple[bool, bool, bool]] = []
    free_at_each_check: list[bool] = []
    manager = runner.viewer_is_manager

    async def checked(db: AsyncSession, pid: UUID, user_id: UUID) -> bool:
        free_at_each_check.append(await _project_is_free(session_factory, pid))
        return await manager(db, pid, user_id)

    monkeypatch.setattr(runner, "viewer_is_manager", checked)

    async with session_factory() as db:

        async def observe(call: Any) -> None:
            seen.append(
                (
                    db.in_transaction(),
                    await _project_is_free(session_factory, project_id),
                    await _person_is_free(session_factory),
                )
            )
            if path == "filled_meanwhile" and _is_question(call):
                await _colleague_writes(session_factory, project_id)

        llm = RecordedLlm(
            draft=_REPLY,
            question=_VAGUE if path == "filled_meanwhile" else {"answerable": True},
            during=observe,
        )
        own = path == "own_key"
        await runner.run_protocol_draft(
            db,
            draft_id,
            llm=llm,
            sink=RecordingUsageSink(),
            model_for=_model_for(promised=not own, scope="user_byok" if own else _GLOBAL),
        )

    assert _names(llm) == _BOTH_CALLS
    assert seen == [(False, True, True)] * 2
    # The start, (the end as asked, which holds it,) the draft call, the write, which holds it.
    end_as_asked = [False] if path == "filled_meanwhile" else []
    assert free_at_each_check == [True, *end_as_asked, True, False]
    assert (await _draft(session_factory, draft_id))["outcome"] == "done"


async def test_a_question_waits_for_no_project_lock(
    session_factory: Sessions, project_id: UUID, counted: Start
) -> None:
    draft_id = await counted()
    held: list[str] = []

    async with session_factory() as holder:
        await holder.execute(
            text("SELECT 1 FROM public.projects WHERE id = :id FOR UPDATE"),
            {"id": str(project_id)},
        )

        async def look_then_let_go(call: Any) -> None:
            if _is_question(call):
                held.extend(await _kinds(session_factory, draft_id))
                await holder.rollback()

        async with asyncio.timeout(10):
            await _run_counted(
                session_factory, draft_id, RecordedLlm(draft=_REPLY, during=look_then_let_go)
            )

    assert held == ["draft", "question"]


async def test_a_cancelled_question_ends_the_run(
    session_factory: Sessions, project_id: UUID, counted: Start
) -> None:
    draft_id = await counted()
    asked = asyncio.Event()

    async def hang(_call: Any) -> None:
        asked.set()
        await asyncio.Event().wait()

    llm = RecordedLlm(draft=_REPLY, during=hang)
    run = asyncio.create_task(_run_counted(session_factory, draft_id, llm))
    async with asyncio.timeout(10):
        await asked.wait()
        run.cancel()
        with pytest.raises(asyncio.CancelledError):
            await run

    assert _names(llm) == [question_prompt.NAME]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["question"]) == (None, None, None)
    assert await _versions(session_factory, project_id) == []
    assert await _kinds(session_factory, draft_id) == ["draft", "question"]


async def test_a_second_delivery_asks_nothing(session_factory: Sessions, counted: Start) -> None:
    draft_id = await counted()
    second = RecordedLlm(question=_VAGUE)

    async def again(_call: Any = None) -> None:
        await _run_counted(session_factory, draft_id, second)

    first = RecordedLlm(question=_VAGUE, during=again)
    await _run_counted(session_factory, draft_id, first)
    await again()

    assert (len(first.calls), second.calls) == (1, [])
    assert (await _draft(session_factory, draft_id))["outcome"] == "asked"
    assert await _kinds(session_factory, draft_id) == ["question"]


_CHOSEN_QUESTION = "How accurate are walking tests after a stroke?"
_CHOICE: dict[str, Any] = {
    "draft_id": str(uuid4()),
    "index": 1,
    "candidate": _candidate(_CHOSEN_QUESTION, "diagnostic"),
}
_OTHERWISE: dict[str, Any] = {
    **_REPLY,
    "protocol_metadata__review_question": "x" * 4_001,
}


async def test_a_choice_writes_its_question_and_type(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id, choice=_CHOICE)
    llm = RecordedLlm(draft=_OTHERWISE)  # it says another type, and no storable question

    await _run(session_factory, draft_id, llm)

    (call,) = llm.calls
    assert call.user_prompt == prompt.render_user_prompt(_QUESTION, _CHOSEN_QUESTION)
    assert call.system_prompt == prompt.system_prompt("idea", chosen=True)
    document = (await _page(session_factory, project_id)).document
    assert document.review_type == "diagnostic"
    assert document.protocol_metadata.review_question == _CHOSEN_QUESTION
    row = await _draft(session_factory, draft_id)
    assert row["result"]["skipped"] == []
    assert "protocol_metadata.review_question" in row["filled"]


async def test_a_choice_after_a_save_fills_empty_fields_only(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _save(
        session_factory,
        project_id,
        1,
        {"review_title": "Mine", "protocol_metadata": {"review_question": "My question?"}},
    )
    draft_id = await _start(session_factory, project_id, choice=_CHOICE)

    await _run(session_factory, draft_id, RecordedLlm(draft=_REPLY))

    document = (await _page(session_factory, project_id)).document
    assert document.review_title == "Mine"
    assert document.protocol_metadata.review_question == "My question?"
    assert (document.review_type, document.condition_studied) == ("diagnostic", "Stroke")


async def test_a_choice_with_an_empty_reply_writes_nothing(
    session_factory: Sessions, project_id: UUID
) -> None:
    draft_id = await _start(session_factory, project_id, choice=_CHOICE)

    await _run(session_factory, draft_id, RecordedLlm(draft={}))

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["result"]["values"]) == ("nothing", {})
    assert await _versions(session_factory, project_id) == []


@pytest.mark.parametrize("answer", ["error", "not_json", "vague"])
async def test_a_failed_question_keeps_the_text_out_of_logs(
    session_factory: Sessions,
    project_id: UUID,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capfire: CaptureLogfire,
    answer: str,
) -> None:
    """The real task, call, spans and ledger; only the provider is a stand-in."""
    caplog.set_level(logging.DEBUG)
    asked: list[int] = []

    async def respond(_messages: Any, _info: AgentInfo) -> ModelResponse:
        asked.append(1)
        if len(asked) == 1 and answer == "error":
            raise ModelAPIError("gpt-test", f"cannot read: {_QUESTION}")
        if answer == "vague":
            reply: str = json.dumps(_VAGUE)
        elif answer == "not_json":
            reply = f"I cannot do {_QUESTION}"
        else:
            reply = json.dumps({})
        return ModelResponse(parts=[TextPart(reply)])

    def model_for(_db: AsyncSession) -> Any:
        async def build(*_args: Any, **_kwargs: Any) -> Any:
            return FunctionModel(respond), "user_byok"

        return build

    monkeypatch.setattr(protocol_draft_tasks, "draft_model_for", model_for)
    draft_id = await _start(session_factory, project_id, kind="ask")

    with capture_logs() as logs:
        await asyncio.to_thread(run_protocol_draft_task.apply, args=[str(draft_id)])

    row = await _draft(session_factory, draft_id)
    ending = {"error": "failed", "not_json": "failed", "vague": "vague"}[answer]
    assert row["question"]["ending"] == ending
    assert [line["ending"] for line in logs if line["event"] == "protocol_draft.asked"] == [ending]
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans
    said = repr(spans) + repr(logs) + caplog.text
    assert _MARKER not in said
    assert _CANDIDATE_MARKER not in said
    assert _MARKER not in json.dumps(row["question"])


# =================== A REDRAW ===================

_DESCRIPTION = "picots.population.description"
_INCLUSION = "picots.population.inclusion"
_QUESTION_KEY = "protocol_metadata.review_question"
_FIRST: dict[str, Any] = {**_REPLY, "protocol_metadata__review_question": "Does walking help?"}
_NEW: dict[str, Any] = {
    "review_title": "Cycling after stroke: a systematic review",
    "review_type": "diagnostic",
    "condition_studied": "Aphasia",
    "protocol_metadata__review_question": "Does cycling help?",
    "picots__population__description": "Older adults after a stroke",
    "picots__population__inclusion": ["Aged 65 or over"],
    "picots__population__exclusion": ["Cohorts under 20"],
}


async def _idea_drafted(
    sessions: Sessions, pid: UUID, reply: dict[str, Any] = _FIRST, *, user: UUID = _USER
) -> None:
    async with sessions() as db:
        await drafted(db, pid, reply=reply, user=user)


async def _redraws(
    sessions: Sessions,
    pid: UUID,
    reply: dict[str, Any] = _NEW,
    *,
    during: Callable[[Any], Awaitable[None]] | None = None,
    choice: dict[str, Any] | None = None,
) -> UUID:
    draft_id = await _start(sessions, pid, may_replace=True, choice=choice)
    await _run(sessions, draft_id, RecordedLlm(draft=reply, during=during))
    return draft_id


async def _outcome(sessions: Sessions, draft_id: UUID) -> tuple[str, str | None]:
    row = await _draft(sessions, draft_id)
    return row["outcome"], row["error_code"]


async def test_a_redraw_is_one_version_and_can_be_restored(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)

    draft_id = await _redraws(session_factory, project_id)

    *kept_history, written = await _versions(session_factory, project_id)
    assert kept_history == before
    assert (written["origin"], written["author_id"]) == ("ai_draft", _USER)
    page = await _page(session_factory, project_id)
    population = page.document.picots.population
    assert (page.document.review_title, page.document.review_type) == (
        _NEW["review_title"],
        "diagnostic",
    )
    assert page.document.protocol_metadata.review_question == "Does cycling help?"
    assert population.inclusion == ["Aged 65 or over"]
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["seen_version"]) == ("done", written["number"])
    assert row["result"]["kept"] == []
    assert row["filled"] == written["changed_fields"]

    async with session_factory() as db:
        await restore_version(
            db,
            project_id,
            number=before[-1]["number"],
            user_id=_USER,
            base_version=page.base_version,
        )
        await db.commit()
    old = (await _page(session_factory, project_id)).document
    assert (old.review_title, old.protocol_metadata.review_question) == (
        _FIRST["review_title"],
        "Does walking help?",
    )
    assert old.picots.population.exclusion == ["Animal studies"]


async def test_stale_criteria_go(session_factory: Sessions, project_id: UUID) -> None:
    await _idea_drafted(session_factory, project_id)
    old = (await _page(session_factory, project_id)).document.picots.population
    assert old.inclusion and old.exclusion
    reply = {k: v for k, v in _NEW.items() if not k.endswith(("inclusion", "exclusion"))}

    draft_id = await _redraws(session_factory, project_id, reply)

    population = (await _page(session_factory, project_id)).document.picots.population
    assert (population.inclusion, population.exclusion) == ([], [])
    assert _INCLUSION not in (await _draft(session_factory, draft_id))["filled"]


async def _author_edits(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 2, {"condition_studied": "Theirs"}, user=_USER)


async def _colleague_edits(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 2, {"condition_studied": "Theirs"})


async def _agent_edits(sessions: Sessions, pid: UUID) -> None:
    async with sessions() as db:

        async def write() -> None:
            project = await ProjectRepository(db).lock_for_update(pid)
            assert project is not None
            await write_project_columns(db, project, columns={"condition_studied": "Theirs"})

        actor = VersionActor(user_id=_COLLEAGUE, origin="agent", agent_connection_id=uuid4())
        await versioned_write(db, pid, actor=actor, write=write)
        await db.commit()


@pytest.mark.parametrize(
    ("who", "named"),
    [
        (_author_edits, ["condition_studied"]),
        (_colleague_edits, ["condition_studied"]),
        (_agent_edits, []),
    ],
    ids=["author", "colleague", "agent"],
)
async def test_what_changed_meanwhile_is_kept(
    session_factory: Sessions,
    project_id: UUID,
    who: Callable[[Sessions, UUID], Awaitable[None]],
    named: list[str],
) -> None:
    await _idea_drafted(session_factory, project_id)

    async def meanwhile(_call: Any) -> None:
        await who(session_factory, project_id)

    draft_id = await _redraws(session_factory, project_id, during=meanwhile)

    document = (await _page(session_factory, project_id)).document
    assert (document.condition_studied, document.review_title) == ("Theirs", _NEW["review_title"])
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["result"]["kept"]) == ("done", named)
    assert row["result"]["values"]["condition_studied"] == "Aphasia"
    assert "condition_studied" not in row["filled"]


async def test_an_edited_question_writes_nothing(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    await _idea_drafted(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)
    assert await uses(draft_id) == 1
    after_the_save: list[dict[str, Any]] = []

    async def edit(_call: Any) -> None:
        await _save(
            session_factory,
            project_id,
            2,
            {"protocol_metadata": {"review_question": "My own question?"}},
        )
        after_the_save.extend(await _versions(session_factory, project_id))

    await _run(session_factory, draft_id, RecordedLlm(draft=_NEW, during=edit), promised=True)

    assert await _outcome(session_factory, draft_id) == ("failed", "QUESTION_CHANGED")
    assert await _versions(session_factory, project_id) == after_the_save
    assert await uses(draft_id) == 1


async def test_a_question_changed_and_put_back_writes_nothing(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    """The text is the draft's again, but it changed while the model was answering."""
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)
    assert await uses(draft_id) == 1
    meanwhile: list[dict[str, Any]] = []

    async def change_and_restore(_call: Any) -> None:
        await _question_put_back(session_factory, project_id, before[-1]["number"])
        meanwhile.extend((await _versions(session_factory, project_id))[len(before) :])

    llm = RecordedLlm(draft=_NEW, during=change_and_restore)

    await _run(session_factory, draft_id, llm, promised=True)

    assert len(llm.calls) == 1
    assert await _outcome(session_factory, draft_id) == ("failed", "QUESTION_CHANGED")
    assert len(meanwhile) == 2
    assert await _versions(session_factory, project_id) == [*before, *meanwhile]
    assert await uses(draft_id) == 1


async def _a_question_saved_at(sessions: Sessions, pid: UUID, base: int) -> None:
    await _save(sessions, pid, base, {"protocol_metadata": {"review_question": "Mine?"}})


async def _question_put_back(sessions: Sessions, pid: UUID, number: int) -> None:
    """The question of version ``number`` is changed, then that version restored."""
    await _a_question_saved_at(sessions, pid, number)
    async with sessions() as db:
        base = (await read_protocol(db, pid, can_edit=True)).base_version
        await restore_version(db, pid, number=number, user_id=_COLLEAGUE, base_version=base)
        await db.commit()


async def test_a_question_put_back_before_the_start_is_drawn_again(
    session_factory: Sessions, project_id: UUID
) -> None:
    """Only a change since the start stops a redraw."""
    await _idea_drafted(session_factory, project_id)
    number = (await _versions(session_factory, project_id))[-1]["number"]
    await _question_put_back(session_factory, project_id, number)

    draft_id = await _redraws(session_factory, project_id)

    assert await _outcome(session_factory, draft_id) == ("done", None)


async def test_a_question_put_back_while_the_redraw_waits_costs_no_call(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    await _idea_drafted(session_factory, project_id)
    number = (await _versions(session_factory, project_id))[-1]["number"]
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)
    assert await uses(draft_id) == 1
    await _question_put_back(session_factory, project_id, number)
    llm = RecordedLlm(draft=_NEW)

    await _run(session_factory, draft_id, llm, promised=True)

    assert llm.calls == []
    assert await uses(draft_id) == 0
    assert await _outcome(session_factory, draft_id) == ("failed", "QUESTION_CHANGED")


async def test_a_screening_that_begins_meanwhile_writes_nothing(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)

    async def begin(_call: Any) -> None:
        async with session_factory() as db:
            await set_policy(db, project_id, title_abstract="one_person")
            await db.commit()

    draft_id = await _redraws(session_factory, project_id, during=begin)

    assert await _outcome(session_factory, draft_id) == ("failed", "SCREENING_BEGUN")
    assert await _versions(session_factory, project_id) == before


async def _marked_as_final(sessions: Sessions, pid: UUID) -> None:
    async with sessions() as db:
        await marked(db, pid)
        await db.commit()


async def test_marked_final_while_the_redraw_runs_writes_nothing(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)

    async def mark(_call: Any) -> None:
        await _marked_as_final(session_factory, project_id)

    llm = RecordedLlm(draft=_NEW, during=mark)

    await _run(session_factory, draft_id, llm, promised=True)

    assert len(llm.calls) == 1
    assert await _outcome(session_factory, draft_id) == ("failed", "PROTOCOL_FINAL")
    assert await _versions(session_factory, project_id) == before
    assert await uses(draft_id) == 1


async def test_marked_final_before_the_call_makes_no_call(
    session_factory: Sessions, project_id: UUID, uses: Uses
) -> None:
    await _idea_drafted(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)
    assert await uses(draft_id) == 1
    await _marked_as_final(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    llm = RecordedLlm(draft=_NEW)

    await _run(session_factory, draft_id, llm, promised=True)

    assert llm.calls == []
    assert await _outcome(session_factory, draft_id) == ("failed", "PROTOCOL_FINAL")
    assert await uses(draft_id) == 0
    assert await _versions(session_factory, project_id) == before


Other = Callable[[Sessions, UUID], Awaitable[Callable[[], Awaitable[Any]]]]


async def _a_stored_choice(sessions: Sessions, pid: UUID) -> Callable[[], Awaitable[Any]]:
    async def store() -> None:
        async with sessions() as db:
            await ScreeningPolicyService(db).set(
                pid,
                _USER,
                ScreeningPolicyWrite(
                    title_abstract="one_person",
                    full_text="none",
                    expected_title_abstract_id=None,
                    expected_full_text_id=None,
                ),
            )
            await db.commit()

    return store


async def _a_first_answer(sessions: Sessions, pid: UUID) -> Callable[[], Awaitable[Any]]:
    async with sessions() as db:
        article = await make_screening_article(db, pid)
        (assignment,) = await enroll_articles(db, pid, [article], by=_USER)
        await db.commit()

    async def answer() -> None:
        async with sessions() as db:
            await ScreeningReviewService(db).decide(
                assignment, _USER, ScreeningDecisionCreate(decision="include")
            )
            await db.commit()

    return answer


@pytest.mark.parametrize("start", [_a_stored_choice, _a_first_answer], ids=["choice", "answer"])
async def test_screening_waits_for_the_write(
    session_factory: Sessions,
    project_id: UUID,
    monkeypatch: pytest.MonkeyPatch,
    start: Other,
) -> None:
    await _idea_drafted(session_factory, project_id)
    other = await start(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, may_replace=True)
    llm = RecordedLlm(draft=_NEW)
    waiting: list[asyncio.Task[Any]] = []
    done_while_held: list[bool] = []
    offered = runner.again_basis

    async def offered_then_screen(*args: Any, **kwargs: Any) -> Any:
        basis = await offered(*args, **kwargs)
        if llm.calls:  # the write: nothing is written yet, so only its lock can hold
            waiting.append(asyncio.create_task(other()))
            await asyncio.sleep(0.3)
            done_while_held.append(waiting[0].done())
        return basis

    monkeypatch.setattr(runner, "again_basis", offered_then_screen)

    await _run(session_factory, draft_id, llm)

    assert done_while_held == [False]
    assert await _outcome(session_factory, draft_id) == ("done", None)
    async with asyncio.timeout(10):
        assert await asyncio.gather(*waiting) == [None]


async def test_a_mark_waits_for_the_write_and_is_refused(
    session_factory: Sessions, project_id: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The mark names the text its author read, which the redraw then replaces."""
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, may_replace=True)
    llm = RecordedLlm(draft=_NEW)
    waiting: list[asyncio.Task[None]] = []
    done_while_held: list[bool] = []
    offered = runner.again_basis

    async def offered_then_mark(*args: Any, **kwargs: Any) -> Any:
        basis = await offered(*args, **kwargs)
        if llm.calls:  # the write: nothing is written yet, so only its lock can hold
            waiting.append(asyncio.create_task(_marked_as_final(session_factory, project_id)))
            await asyncio.sleep(0.3)
            done_while_held.append(waiting[0].done())
        return basis

    monkeypatch.setattr(runner, "again_basis", offered_then_mark)

    await _run(session_factory, draft_id, llm)

    assert done_while_held == [False]
    async with asyncio.timeout(10):
        (ended,) = await asyncio.gather(*waiting, return_exceptions=True)
    assert isinstance(ended, AppError)
    assert ended.code == ApiErrorCode.PROTOCOL_CHANGED
    assert await _outcome(session_factory, draft_id) == ("done", None)
    *kept, written = await _versions(session_factory, project_id)
    assert (kept, written["origin"]) == (before, "ai_draft")
    page = await _page(session_factory, project_id)
    assert page.marks is not None
    assert (page.marks.last, page.marks.final) == (None, None)


async def _a_choice_stored(sessions: Sessions, pid: UUID) -> None:
    await _idea_drafted(sessions, pid)
    async with sessions() as db:
        await set_policy(db, pid, title_abstract="one_person")
        await db.commit()


async def _a_question_saved(sessions: Sessions, pid: UUID) -> None:
    await _idea_drafted(sessions, pid)
    await _save(sessions, pid, 2, {"protocol_metadata": {"review_question": "Mine?"}})


async def _colleagues_draft_last(sessions: Sessions, pid: UUID) -> None:
    await _sql(
        sessions,
        "INSERT INTO project_members (id, project_id, user_id, role) "
        "VALUES (gen_random_uuid(), :p, :u, 'manager')",
        p=str(pid),
        u=str(_COLLEAGUE),
    )
    await _idea_drafted(sessions, pid, user=_COLLEAGUE)


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (_a_choice_stored, "SCREENING_BEGUN"),
        (_a_question_saved, "QUESTION_CHANGED"),
        (_colleagues_draft_last, "DRAFTED_AGAIN"),
    ],
    ids=["screening", "question", "drafted_again"],
)
async def test_refused_before_the_call_gives_the_use_back(
    session_factory: Sessions,
    project_id: UUID,
    uses: Uses,
    change: Callable[[Sessions, UUID], Awaitable[None]],
    code: str,
) -> None:
    await change(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, deployment_key=True, may_replace=True)
    assert await uses(draft_id) == 1
    llm = RecordedLlm(draft=_NEW)

    await _run(session_factory, draft_id, llm, promised=True)

    assert llm.calls == []
    assert await _outcome(session_factory, draft_id) == ("failed", code)
    assert await uses(draft_id) == 0
    assert await _versions(session_factory, project_id) == before


@pytest.mark.parametrize(
    ("reply", "error", "ended"),
    [
        ({}, None, ("nothing", None)),
        ({"protocol_metadata__review_question": "x" * 4_001}, None, ("nothing", None)),
        (_NEW, UnexpectedModelBehavior("bad"), ("failed", "INVALID_OUTPUT")),
        (_NEW, RuntimeError("down"), ("failed", "DRAFT_FAILED")),
        (_NEW, httpx.ReadTimeout("late"), ("failed", "TIMEOUT")),
    ],
    ids=["empty", "unstorable", "invalid", "error", "timeout"],
)
async def test_a_reply_that_is_no_use_changes_nothing(
    session_factory: Sessions,
    project_id: UUID,
    reply: dict[str, Any],
    error: BaseException | None,
    ended: tuple[str, str | None],
) -> None:
    await _idea_drafted(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id, may_replace=True)
    llm = RecordedLlm(draft=reply, fail={prompt.NAME: error} if error else {})

    await _run(session_factory, draft_id, llm)

    assert await _outcome(session_factory, draft_id) == ended
    assert await _versions(session_factory, project_id) == before


@pytest.mark.parametrize(
    "reply",
    [
        {"condition_studied": "Aphasia"},
        {"protocol_metadata__review_question": "Another?", "review_type": "prognostic"},
    ],
    ids=["only_a_kept_field", "only_the_question_and_type"],
)
async def test_a_choice_with_a_reply_of_no_use_changes_nothing(
    session_factory: Sessions, project_id: UUID, reply: dict[str, Any]
) -> None:
    await _idea_drafted(session_factory, project_id)
    await _save(session_factory, project_id, 2, {"condition_studied": "Mine"})
    before = await _versions(session_factory, project_id)

    draft_id = await _redraws(session_factory, project_id, reply, choice=_CHOICE)

    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["filled"]) == ("nothing", [])
    assert await _versions(session_factory, project_id) == before


async def test_an_emptied_field_has_no_ai_mark(session_factory: Sessions, project_id: UUID) -> None:
    await _idea_drafted(session_factory, project_id)
    assert _INCLUSION in (await _page(session_factory, project_id)).ai_fields
    reply = {k: v for k, v in _NEW.items() if not k.endswith("inclusion")}

    await _redraws(session_factory, project_id, reply)

    marked = (await _page(session_factory, project_id)).ai_fields
    assert _INCLUSION not in marked
    assert {"review_title", _DESCRIPTION} <= set(marked)


async def test_an_ordinary_idea_draft_replaces_nothing(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _colleagues_draft_last(session_factory, project_id)
    before = await _versions(session_factory, project_id)
    draft_id = await _start(session_factory, project_id)

    await _run(session_factory, draft_id, RecordedLlm(draft=_NEW))

    assert await _outcome(session_factory, draft_id) == ("nothing", None)
    assert await _versions(session_factory, project_id) == before
    assert "kept" not in (await _draft(session_factory, draft_id))["result"]


async def test_a_persons_review_type_stays_and_is_kept(
    session_factory: Sessions, project_id: UUID
) -> None:
    async with session_factory() as db:
        await confirm_review_type(db, project_id, user_id=_USER, seen="interventional")
        await db.commit()
    await _idea_drafted(session_factory, project_id)

    draft_id = await _redraws(session_factory, project_id, choice=_CHOICE)  # diagnostic

    document = (await _page(session_factory, project_id)).document
    assert document.review_type == "interventional"
    assert document.protocol_metadata.review_question == _CHOSEN_QUESTION
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["result"]["kept"]) == ("done", ["review_type"])


async def test_a_protocol_whose_type_was_emptied_still_reads(
    session_factory: Sessions, project_id: UUID
) -> None:
    await _idea_drafted(session_factory, project_id)
    reply = {k: v for k, v in _NEW.items() if k != "review_type"}

    await _redraws(session_factory, project_id, reply)

    page = await _page(session_factory, project_id)
    assert (page.document.review_type, page.review_type_chosen) == (None, False)
    assert "review_type" not in page.ai_fields
    assert (await _state(session_factory, project_id)).status == "done"


async def test_a_redraw_after_a_redraw(session_factory: Sessions, project_id: UUID) -> None:
    await _idea_drafted(session_factory, project_id)
    reply = {k: v for k, v in _NEW.items() if not k.endswith("inclusion")}
    first = await _redraws(session_factory, project_id, reply)
    async with session_factory() as db:
        basis = await again_basis(db, project_id, user_id=_USER, draft_id=None)
    assert isinstance(basis, Basis)
    assert (basis.draft.id, basis.draft.question) == (first, "Does cycling help?")

    second = await _redraws(session_factory, project_id, {**_NEW, "review_title": "Third"})

    assert await _outcome(session_factory, second) == ("done", None)
    document = (await _page(session_factory, project_id)).document
    assert document.review_title == "Third"
    assert document.picots.population.inclusion == ["Aged 65 or over"]  # filled again


# =================== A SUGGESTION ===================


Suggests = Callable[..., Awaitable[tuple[UUID, UUID]]]


@pytest_asyncio.fixture
async def suggests(
    session_factory: Sessions, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[Suggests, None]:
    """An idea draft of the project, then a suggestion started as the page starts one.

    Returns the suggestion's id and the idea draft's. Its uses are dropped at the end.
    """
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
    taken: list[UUID] = []

    async def start(pid: UUID, *, deployment_key: bool = True) -> tuple[UUID, UUID]:
        async with session_factory() as db:
            first = await drafted(db, pid, reply=_FIRST)
        async with session_factory() as db:
            draft_id = await service.start_draft(
                db,
                pid,
                user_id=_USER,
                request_id=uuid4(),
                text=_QUESTION,
                engine=DraftEngine(_ENGINE, deployment_key=deployment_key),
                kind="suggest",
                again=first,
            )
            await db.commit()
        assert draft_id is not None
        taken.append(draft_id)
        return draft_id, first

    yield start
    for draft_id in taken:
        await _sql(
            session_factory,
            "DELETE FROM public.protocol_draft_uses WHERE draft_id = :d",
            d=str(draft_id),
        )


async def test_a_suggestion_never_drafts(
    session_factory: Sessions, project_id: UUID, suggests: Suggests
) -> None:
    draft_id, _ = await suggests(project_id)
    before = await _versions(session_factory, project_id)
    llm = RecordedLlm(draft=_NEW, question=_VAGUE)

    await _run_counted(session_factory, draft_id, llm)

    (call,) = llm.calls
    assert call.prompt_name == question_prompt.NAME
    assert call.system_prompt == question_prompt.suggest_system_prompt()
    assert call.user_prompt == question_prompt.render_suggest_prompt(
        _QUESTION, "Does walking help?"
    )
    assert await _versions(session_factory, project_id) == before
    row = await _draft(session_factory, draft_id)
    assert (row["outcome"], row["error_code"], row["result"]) == ("asked", None, None)
    assert row["generation_snapshot"] is None
    assert row["seen_version"] == before[-1]["number"]
    assert row["question"]["candidates"] == _VAGUE["candidates"]
    assert await _kinds(session_factory, draft_id) == ["question"]


async def test_the_trace_names_the_suggest_prompt(
    session_factory: Sessions, project_id: UUID, suggests: Suggests
) -> None:
    draft_id, _ = await suggests(project_id)

    sink = await _run_counted(session_factory, draft_id, RecordedLlm(question=_VAGUE))

    row = await _draft(session_factory, draft_id)
    named = {"name": question_prompt.NAME, "version": question_prompt.SUGGEST_VERSION}
    assert row["prompt"] == named
    assert row["question"]["prompt"] == {
        **named,
        "system_prompt": question_prompt.suggest_system_prompt(),
    }
    (entry,) = sink.entries
    assert (entry.pass_kind, entry.outcome) == ("draft", "ok")


@pytest.mark.parametrize(
    ("ending", "code"),
    [
        ("limit", "PROTOCOL_QUESTION_LIMIT"),
        ("timeout", "TIMEOUT"),
        ("unusable", "INVALID_OUTPUT"),
        ("failed", "DRAFT_FAILED"),
    ],
)
async def test_a_failed_suggestion_says_why_and_costs_no_draft(
    session_factory: Sessions,
    project_id: UUID,
    suggests: Suggests,
    questions_asked: Callable[[int], Awaitable[None]],
    ending: str,
    code: str,
) -> None:
    draft_id, _ = await suggests(project_id)
    before = await _versions(session_factory, project_id)
    llm = RecordedLlm(question=_VAGUE)
    if ending == "limit":  # used up between the start and the run
        await questions_asked(20)
    elif ending == "timeout":
        llm.fail = {question_prompt.NAME: TimeoutError()}
    elif ending == "unusable":
        llm.question = {"answerable": False, "candidates": _VAGUE["candidates"][:1]}
    else:
        llm.fail = {question_prompt.NAME: ModelAPIError("m", "down")}

    await _run_counted(session_factory, draft_id, llm)

    assert await _outcome(session_factory, draft_id) == ("failed", code)
    assert _names(llm) == ([] if ending == "limit" else [question_prompt.NAME])
    assert await _kinds(session_factory, draft_id) == ([] if ending == "limit" else ["question"])
    row = await _draft(session_factory, draft_id)
    assert (row["question"] or {}).get("ending") == (None if ending == "limit" else ending)
    assert await _versions(session_factory, project_id) == before


async def _screening_begins(sessions: Sessions, pid: UUID) -> None:
    async with sessions() as db:
        await set_policy(db, pid, title_abstract="one_person")
        await db.commit()


async def _question_edited(sessions: Sessions, pid: UUID) -> None:
    await _save(sessions, pid, 2, {"protocol_metadata": {"review_question": "Mine?"}})


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (_question_edited, "QUESTION_CHANGED"),
        (_screening_begins, "SCREENING_BEGUN"),
        (_marked_as_final, "PROTOCOL_FINAL"),
    ],
    ids=["question", "screening", "final"],
)
async def test_nothing_is_asked_once_the_offer_is_gone(
    session_factory: Sessions,
    project_id: UUID,
    suggests: Suggests,
    change: Callable[[Sessions, UUID], Awaitable[None]],
    code: str,
) -> None:
    draft_id, _ = await suggests(project_id)
    await change(session_factory, project_id)
    llm = RecordedLlm(question=_VAGUE)

    await _run_counted(session_factory, draft_id, llm)

    assert llm.calls == []
    assert await _outcome(session_factory, draft_id) == ("failed", code)
    assert await _kinds(session_factory, draft_id) == []


@pytest.mark.parametrize("deployment_key", [True, False], ids=["deployment", "own"])
async def test_no_transaction_is_open_during_the_call(
    session_factory: Sessions, project_id: UUID, suggests: Suggests, deployment_key: bool
) -> None:
    draft_id, _ = await suggests(project_id, deployment_key=deployment_key)
    seen: list[tuple[bool, bool, bool]] = []

    async with session_factory() as db:

        async def observe(_call: Any) -> None:
            seen.append(
                (
                    db.in_transaction(),
                    await _project_is_free(session_factory, project_id),
                    await _person_is_free(session_factory),
                )
            )

        await runner.run_protocol_draft(
            db,
            draft_id,
            llm=RecordedLlm(question=_VAGUE, during=observe),
            sink=RecordingUsageSink(),
            model_for=_model_for(
                promised=deployment_key, scope=_GLOBAL if deployment_key else "user_byok"
            ),
        )

    assert seen == [(False, True, True)]
    assert (await _draft(session_factory, draft_id))["outcome"] == "asked"


async def test_two_runs_at_the_last_question_use_make_one_call(
    session_factory: Sessions,
    project_id: UUID,
    suggests: Suggests,
    questions_asked: Callable[[int], Awaitable[None]],
) -> None:
    """In two projects, so only the person's lock orders them."""
    async with throwaway_project(session_factory, manager=_USER) as other:
        first, _ = await suggests(project_id)
        second, _ = await suggests(other)
        await questions_asked(19)
        llms = [RecordedLlm(question=_VAGUE), RecordedLlm(question=_VAGUE)]

        async with session_factory() as holder:
            await protocol_draft_uses.locked_full_until(holder, _USER, kind="question")
            runs = [
                asyncio.create_task(_run_counted(session_factory, draft_id, llm))
                for draft_id, llm in zip((first, second), llms, strict=True)
            ]
            await asyncio.sleep(0.5)
            assert [llm.calls for llm in llms] == [[], []], "a run did not wait for the person"
            await holder.commit()
        async with asyncio.timeout(10):
            await asyncio.gather(*runs)

        assert sorted(len(llm.calls) for llm in llms) == [0, 1]
        ends = [await _outcome(session_factory, draft_id) for draft_id in (first, second)]
        assert sorted(ends, key=lambda end: end[0]) == [
            ("asked", None),
            ("failed", "PROTOCOL_QUESTION_LIMIT"),
        ]


async def test_a_worker_that_does_not_know_suggest_writes_nothing(
    session_factory: Sessions, project_id: UUID, suggests: Suggests
) -> None:
    """The previous worker reads the row as a draft: it finds no prompt to send."""
    draft_id, _ = await suggests(project_id)
    before = await _versions(session_factory, project_id)
    await _sql(
        session_factory,
        "UPDATE public.protocol_drafts SET kind = 'draft' WHERE id = :id",
        id=str(draft_id),
    )
    llm = RecordedLlm(draft=_NEW, question=_VAGUE)

    await _run_counted(session_factory, draft_id, llm)

    assert llm.calls == []
    assert await _outcome(session_factory, draft_id) == ("failed", "DRAFT_FAILED")
    assert await _versions(session_factory, project_id) == before


async def test_suggest_choose_redraw(
    session_factory: Sessions, project_id: UUID, suggests: Suggests
) -> None:
    suggestion, first = await suggests(project_id)
    await _run_counted(session_factory, suggestion, RecordedLlm(question=_VAGUE))
    before = await _versions(session_factory, project_id)

    async with session_factory() as db:
        draft_id = await service.start_draft(
            db,
            project_id,
            user_id=_USER,
            request_id=uuid4(),
            text=None,
            engine=DraftEngine(_ENGINE, deployment_key=False),
            choice=ProtocolDraftChoice(draft_id=suggestion, index=0),
            again=first,
        )
        await db.commit()
    assert draft_id is not None
    await _run(session_factory, draft_id, RecordedLlm(draft=_NEW))

    *unchanged, written = await _versions(session_factory, project_id)
    assert (unchanged, written["origin"]) == (before, "ai_draft")
    document = (await _page(session_factory, project_id)).document
    assert document.protocol_metadata.review_question == _VAGUE["candidates"][0]["question"]
    assert document.picots.population.inclusion == _NEW["picots__population__inclusion"]


@pytest.mark.parametrize("answer", ["error", "vague"])
async def test_nothing_of_the_text_is_logged(
    session_factory: Sessions,
    project_id: UUID,
    suggests: Suggests,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capfire: CaptureLogfire,
    answer: str,
) -> None:
    """The real task, call, spans and ledger; only the provider is a stand-in."""
    caplog.set_level(logging.DEBUG)

    async def respond(_messages: Any, _info: AgentInfo) -> ModelResponse:
        if answer == "error":
            raise ModelAPIError("gpt-test", f"cannot read: {_QUESTION}")
        return ModelResponse(parts=[TextPart(json.dumps(_VAGUE))])

    def model_for(_db: AsyncSession) -> Any:
        async def build(*_args: Any, **_kwargs: Any) -> Any:
            return FunctionModel(respond), "user_byok"

        return build

    monkeypatch.setattr(protocol_draft_tasks, "draft_model_for", model_for)
    draft_id, _ = await suggests(project_id, deployment_key=False)

    with capture_logs() as logs:
        await asyncio.to_thread(run_protocol_draft_task.apply, args=[str(draft_id)])

    ended = ("failed", "DRAFT_FAILED") if answer == "error" else ("asked", None)
    assert await _outcome(session_factory, draft_id) == ended
    spans = capfire.exporter.exported_spans_as_dict()
    assert spans and logs
    said = repr(spans) + repr(logs) + caplog.text
    for secret in (_MARKER, _CANDIDATE_MARKER, "Does walking help?"):
        assert secret not in said
