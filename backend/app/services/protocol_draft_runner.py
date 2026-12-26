"""One run of an AI protocol draft: claim, perhaps a question, one draft call, one write.

The claim is committed before anything else and succeeds once, so a second delivery of
the task finds nothing to do. An ``ask`` draft of an idea, over an empty protocol, first
asks which question is meant (``protocol_draft_question``). A vague idea ends the run
``asked``, unless the protocol got text meanwhile; in every other case the run goes on to
the draft. A ``suggest`` run makes that one call, for other questions than the
protocol's, and ends ``asked`` or ``failed``; it never drafts. The version, the filled fields and the draft's result are one transaction,
under the project row lock every protocol writer takes: only a field that is empty there,
and that nobody changed since the start, is written. A draft that may replace also writes
over idea text (``protocol_draft_again.redraw``), and only while that is still offered,
asked before its call and again under the lock, and never once the review question was
changed since the start, put back or not. A process that dies after the claim leaves
an open draft, which reads as stopped at its deadline; nobody runs it again.

No transaction is open during a model call. The locks are always the project row, then
the draft's or the person's.

A counted draft that ends before its own request was made gives its use back, in the
transaction that closes it. From the moment that call begins the use stays taken. A
question's use is apart: once committed, it stays taken whatever happens.

The pasted text and the replies are private. An error can quote them, so a failure is
logged by its type and its code only.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from functools import partial
from typing import Any, cast
from uuid import UUID

from pydantic import BaseModel
from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.logging import get_logger
from app.llm.extractor import CallOptions, LlmUsage, StructuredCall
from app.llm.prompts import protocol_draft as prompt_module
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol import ProtocolFieldValue
from app.schemas.protocol_draft import DraftErrorCode, DraftKind
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.extraction_errors import classify_extraction_error
from app.services.llm_connection_service import KeyScope
from app.services.llm_engine_service import viewer_is_manager
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_again import Basis, again_basis, redraw
from app.services.protocol_draft_fields import (
    DraftSource,
    SkippedField,
    accepted_values,
    output_model,
)
from app.services.protocol_draft_question import (
    QUESTION_SECONDS,
    Asked,
    Ending,
    ask_question,
    call_record,
    spent_usage,
    timed_out,
)
from app.services.protocol_draft_uses import locked_full_until
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values, merged_columns
from app.services.protocol_history import (
    changed_since,
    field_is_empty,
    protocol_is_empty,
    was_chosen,
)
from app.services.protocol_page_service import LiveState, live_state
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from app.services.screening_ai_runner import ModelFor

logger = get_logger(__name__)

_QUESTION = "protocol_metadata.review_question"
#: How a suggestion that offers nothing ends, by how its call did.
_NOT_SUGGESTED: Mapping[Ending, DraftErrorCode] = {
    "limit": "PROTOCOL_QUESTION_LIMIT",
    "timeout": "TIMEOUT",
    "unusable": "INVALID_OUTPUT",
    "failed": "DRAFT_FAILED",
}
RUN_SECONDS = 300
LIMITS = UsageLimits(request_limit=3, total_tokens_limit=200_000)
# 20,000 covers the largest draft plus the thinking that counts in it. Every field is
# optional, so a reply cut in the middle would still parse: complete_only refuses it.
OPTIONS = CallOptions(
    max_output_tokens=20_000,
    timeout_seconds=240,
    private=True,
    sdk_retries=False,
    complete_only=True,
    effort=settings.PROTOCOL_DRAFT_EFFORT,
)

_ENGINE_PROBLEMS: tuple[DraftErrorCode, ...] = (
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
)


class _GivenUpError(Exception):
    """The draft may not be written, for the reason ``code`` names."""

    def __init__(self, code: DraftErrorCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class _Request:
    """The claimed draft as plain values: they outlive a rollback, the row does not."""

    draft_id: UUID
    project_id: UUID
    user_id: UUID
    source: DraftSource
    text: str
    engine: Mapping[str, Any]
    prompt: Mapping[str, Any]
    deployment_key: bool  # what the start promised: False, never the deployment's key
    seen_version: int  # the latest protocol version at the start
    kind: DraftKind
    chosen: Mapping[str, str] | None  # the candidate the draft was started from
    may_replace: bool  # it was started to draw idea text again


@dataclass(frozen=True, slots=True)
class _Engine:
    """What both calls of a run use."""

    target: LlmTarget
    model: Model
    context: UsageContext


@dataclass(slots=True)
class _Trace:
    """What is known of the call so far, for the record of a success or a failure."""

    # Set just before the call: once it is, a request may have left.
    snapshot: Callable[[LlmUsage], dict[str, Any]] | None = None
    usage: LlmUsage | None = None  # set once it answered

    @property
    def calling(self) -> bool:
        return self.snapshot is not None and self.usage is None


async def run_protocol_draft(
    db: AsyncSession,
    draft_id: UUID,
    *,
    llm: StructuredCall,
    sink: UsageSink,
    model_for: ModelFor,
    run_seconds: float = RUN_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Run the draft if it is still waiting. Raises only when its end cannot be stored."""
    draft = await ProtocolDraftRepository(db).claim(draft_id, run_seconds)
    await db.commit()
    if draft is None:
        logger.info("protocol_draft.not_waiting", draft_id=str(draft_id))
        return
    deadline = clock() + run_seconds

    def seconds_left() -> float:
        return deadline - clock()

    request = _Request(
        draft_id=draft.id,
        project_id=draft.project_id,
        user_id=draft.created_by,
        source=cast("DraftSource", draft.source),
        text=draft.input_text,
        engine=draft.engine,
        prompt=draft.prompt,
        deployment_key=draft.deployment_key,
        seen_version=draft.seen_version,
        kind=cast("DraftKind", draft.kind),
        chosen=draft.choice["candidate"] if draft.choice else None,
        may_replace=draft.may_replace,
    )
    trace = _Trace()
    try:
        engine = await _engine(db, request, model_for)
        if request.kind == "suggest":
            await _suggest(db, request, engine, llm=llm, sink=sink)
            return
        if request.kind == "ask":
            asked = await _ask_which(db, request, engine, llm=llm, sink=sink)
            if asked.ending == "vague" and await _end_as_asked(db, request):
                return
        output = await _draft(
            db, request, trace, engine, llm=llm, sink=sink, seconds=seconds_left()
        )
        values, skipped = accepted_values(request.source, request.text, output)
        replied = set(values)  # before the choice adds its own two
        if request.chosen is not None and values:
            values, skipped = _as_chosen(request.chosen, values, skipped)
            replied -= _chosen_fields(request.chosen).keys()
        filled = await _write(db, request, trace, values, skipped, replied)
        await db.commit()
    except Exception as error:
        code, error_type = _code_of(error, trace), type(error).__name__
        spent = spent_usage(error)
    else:
        logger.info(
            "protocol_draft.finished",
            draft_id=str(draft_id),
            filled=len(filled),
            skipped=len(skipped),
        )
        return
    # Outside the handler: an error raised here must not carry the first one along.
    await db.rollback()
    logger.warning(
        "protocol_draft.failed", draft_id=str(draft_id), error_code=code, error_type=error_type
    )
    closed = await ProtocolDraftRepository(db).finish(
        request.project_id,
        request.draft_id,
        outcome="failed",
        error_code=code,
        seen_version=await latest_version_number(db, request.project_id) or 0,
        snapshot=trace.snapshot(trace.usage or spent) if trace.snapshot else None,
    )
    if closed and trace.snapshot is None:
        # No request was made, and this draft can make none any more.
        await ProtocolDraftUseRepository(db).remove_draft_use(request.draft_id)
    await db.commit()


async def _engine(db: AsyncSession, request: _Request, model_for: ModelFor) -> _Engine:
    await _still_manager(db, request)
    target = LlmTarget.model_validate(request.engine)
    model, key_scope = await model_for(
        target,
        user_id=request.user_id,
        project_id=request.project_id,
        deployment_key=request.deployment_key,
    )
    await db.commit()
    context = UsageContext(
        project_id=request.project_id,
        owner_id=request.user_id,
        run_id=None,
        attempt_id=None,
        provider=target.provider,
        model=target.model,
        key_scope=key_scope,
    )
    return _Engine(target, model, context)


async def _still_manager(db: AsyncSession, request: _Request) -> None:
    if not await viewer_is_manager(db, request.project_id, request.user_id):
        raise _GivenUpError("ACCESS_LOST")


async def _offered(db: AsyncSession, request: _Request) -> Basis:
    """What a draft that may replace draws again from, or gives up with why not.

    A question changed since the start stops it even when it was put back: ``redraw``
    would keep the question and still replace the text written under it.
    """
    # No draft is named: no other idea draft can write while this one is open.
    basis = await again_basis(db, request.project_id, user_id=request.user_id, draft_id=None)
    if isinstance(basis, str):
        raise _GivenUpError(basis)
    if _QUESTION in changed_since(basis.state.history, request.seen_version):
        raise _GivenUpError("QUESTION_CHANGED")
    return basis


async def _protocol_is_empty(db: AsyncSession, project_id: UUID) -> bool:
    state = await live_state(db, project_id)
    return protocol_is_empty(field_values(state.snapshot), state.history)


async def _ask_which(
    db: AsyncSession,
    request: _Request,
    engine: _Engine,
    *,
    llm: StructuredCall,
    sink: UsageSink,
) -> Asked:
    """The question step of an ``ask`` draft; what it did is committed to the draft."""
    asked = await _question(db, request, engine, llm=llm, sink=sink)
    await _keep(db, request, asked)
    return asked


async def _suggest(
    db: AsyncSession,
    request: _Request,
    engine: _Engine,
    *,
    llm: StructuredCall,
    sink: UsageSink,
) -> None:
    """The whole run of a ``suggest`` draft: other questions, or why there are none."""
    basis = await _offered(db, request)
    current = str(field_values(basis.state.snapshot)[_QUESTION])
    if not await _take_question_use(db, request, engine):
        raise _GivenUpError(_NOT_SUGGESTED["limit"])
    asked = await ask_question(
        text=request.text,
        current=current,
        target=engine.target,
        model=engine.model,
        context=engine.context,
        llm=llm,
        sink=sink,
        seconds=QUESTION_SECONDS,
    )
    await _keep(db, request, asked)
    if asked.ending != "vague":
        raise _GivenUpError(_NOT_SUGGESTED[asked.ending])
    await _end_as_asked(db, request)


async def _keep(db: AsyncSession, request: _Request, asked: Asked) -> None:
    """Commit what the question call did to the draft, or give up when it is over."""
    kept = await ProtocolDraftRepository(db).keep_question(
        request.project_id, request.draft_id, asked.record
    )
    await db.commit()
    if not kept:
        # Closed by somebody else, or past its deadline: no write of this run would be taken.
        # Its own request is never made, and nobody else settles that use.
        await ProtocolDraftUseRepository(db).remove_draft_use(request.draft_id)
        await db.commit()
        raise _GivenUpError("STOPPED")
    logger.info(
        "protocol_draft.asked",
        draft_id=str(request.draft_id),
        ending=asked.ending,
        candidates=len(asked.candidates),
    )


async def _question(
    db: AsyncSession,
    request: _Request,
    engine: _Engine,
    *,
    llm: StructuredCall,
    sink: UsageSink,
) -> Asked:
    """Ask, when the draft qualifies and the deployment's key has a use left for it."""
    if (
        request.source != "idea"
        or request.chosen is not None
        or not await _protocol_is_empty(db, request.project_id)
    ):
        return Asked.without_a_call("skipped")
    if not await _take_question_use(db, request, engine):
        return Asked.without_a_call("limit")
    return await ask_question(
        text=request.text,
        target=engine.target,
        model=engine.model,
        context=engine.context,
        llm=llm,
        sink=sink,
        seconds=QUESTION_SECONDS,
    )


async def _take_question_use(db: AsyncSession, request: _Request, engine: _Engine) -> bool:
    """Take one question use on the deployment's key; ``False`` when the person has none
    left. Commits either way: no lock and no transaction is open during the call."""
    if engine.context.key_scope == KeyScope.GLOBAL_SERVICE:
        if await locked_full_until(db, request.user_id, kind="question") is not None:
            # A start locks a draft row, then the person: let go before the row is written.
            await db.commit()
            return False
        uses = ProtocolDraftUseRepository(db)
        await uses.add(request.user_id, request.draft_id, kind="question")
    # The use is taken for good.
    await db.commit()
    return True


async def _end_as_asked(db: AsyncSession, request: _Request) -> bool:
    """Close the draft with its questions; ``False`` when it may not end with them: an
    ``ask`` draft whose protocol got text meanwhile."""
    drafts = ProtocolDraftRepository(db)
    await ProjectRepository(db).lock_for_update(request.project_id)
    if await drafts.lock_open(request.draft_id) is None:
        raise _GivenUpError("STOPPED")
    await _still_manager(db, request)
    if request.kind == "ask" and not await _protocol_is_empty(db, request.project_id):
        await db.commit()  # lets both rows go before the draft's call
        return False
    await drafts.finish(
        request.project_id,
        request.draft_id,
        outcome="asked",
        seen_version=await latest_version_number(db, request.project_id) or 0,
    )
    # The draft's own request is never made.
    await ProtocolDraftUseRepository(db).remove_draft_use(request.draft_id)
    await db.commit()
    return True


async def _draft(
    db: AsyncSession,
    request: _Request,
    trace: _Trace,
    engine: _Engine,
    *,
    llm: StructuredCall,
    sink: UsageSink,
    seconds: float,
) -> BaseModel:
    """The draft's model call, in the ``seconds`` left, with no transaction open."""
    await _still_manager(db, request)  # again: a question may have taken a while
    if request.may_replace:
        await _offered(db, request)  # a redraw that cannot be written costs no call
    await db.commit()
    if seconds <= 0:
        raise _GivenUpError("TIMEOUT")
    schema = output_model(request.source, prompt_module.FIELD_HINTS)
    user_prompt = prompt_module.render_user_prompt(
        request.text, request.chosen["question"] if request.chosen is not None else None
    )
    trace.snapshot = partial(
        _generation_snapshot, engine.target, request.prompt, schema, user_prompt, seconds
    )
    async with asyncio.timeout(seconds):
        output, trace.usage = await metered(llm, sink, lambda: engine.context)(
            output_model=schema,
            system_prompt=request.prompt["system_prompt"],
            user_prompt=user_prompt,
            model=engine.model,
            prompt_name=prompt_module.NAME,
            prompt_version=request.prompt["version"],
            usage_limits=LIMITS,
            options=OPTIONS,
        )
    return output


def _chosen_fields(chosen: Mapping[str, str]) -> dict[str, ProtocolFieldValue]:
    return {
        "protocol_metadata.review_question": chosen["question"],
        "review_type": chosen["review_type"],
    }


def _as_chosen(
    chosen: Mapping[str, str],
    values: Mapping[str, ProtocolFieldValue],
    skipped: list[SkippedField],
) -> tuple[dict[str, ProtocolFieldValue], list[SkippedField]]:
    """What the person chose stands, word for word, whatever the reply says of it."""
    theirs = _chosen_fields(chosen)
    return {**values, **theirs}, [item for item in skipped if item.key not in theirs]


async def _write(
    db: AsyncSession,
    request: _Request,
    trace: _Trace,
    values: Mapping[str, ProtocolFieldValue],
    skipped: list[SkippedField],
    replied: set[str],
) -> list[str]:
    """Write what is still empty, and for a redraw what it replaces, and close the draft;
    the caller commits both at once."""
    drafts = ProtocolDraftRepository(db)

    async def write() -> tuple[list[str], list[str] | None]:
        if await drafts.lock_open(request.draft_id) is None:
            raise _GivenUpError("STOPPED")
        await _still_manager(db, request)
        basis = await _offered(db, request) if request.may_replace else None
        state = basis.state if basis else await live_state(db, request.project_id)
        edits = _still_empty(state, values, request.seen_version)
        filled, kept = list(edits), None
        if basis:
            change = redraw(
                basis, values, edits, replied=replied, seen_version=request.seen_version
            )
            edits, filled, kept = change.edits, change.filled, change.kept
        if edits:
            await write_project_columns(
                db, state.project, columns=merged_columns(state.snapshot, edits)
            )
        return filled, kept

    filled, kept = await versioned_write(
        db,
        request.project_id,
        actor=VersionActor(user_id=request.user_id, origin="ai_draft"),
        write=write,
    )
    assert trace.snapshot is not None and trace.usage is not None  # the call answered
    await drafts.finish(
        request.project_id,
        request.draft_id,
        outcome="done" if filled else "nothing",
        seen_version=await latest_version_number(db, request.project_id) or 0,
        filled=filled,
        # Also the values a colleague's text kept out.
        result={
            "values": dict(values),
            "skipped": [asdict(item) for item in skipped],
            **({} if kept is None else {"kept": kept}),
        },
        snapshot=trace.snapshot(trace.usage),
    )
    return filled


def _still_empty(
    state: LiveState, values: Mapping[str, ProtocolFieldValue], seen_version: int
) -> dict[str, ProtocolFieldValue]:
    """The ``values`` whose field is empty in ``state`` and that would change it.

    A field changed after ``seen_version``, or outside the versions, is left as it is:
    somebody who emptied it meanwhile meant it to be empty.

    A choice is empty only while nothing says somebody chose its value (``was_chosen``).
    """
    current = field_values(state.snapshot)
    meanwhile = changed_since(state.history, seen_version).union(state.stale)
    edits: dict[str, ProtocolFieldValue] = {}
    for field in PROTOCOL_FIELDS:
        stored = current[field.key]
        if field.key not in values or field.key in meanwhile or values[field.key] == stored:
            continue
        if field_is_empty(
            field,
            stored,
            was_set=was_chosen(field.key, stored, history=state.history, stale=state.stale),
        ):
            edits[field.key] = values[field.key]
    return edits


def _code_of(error: Exception, trace: _Trace) -> DraftErrorCode:
    if isinstance(error, _GivenUpError):
        return error.code
    if isinstance(error, (UnexpectedModelBehavior, UsageLimitExceeded)):
        return "INVALID_OUTPUT"
    if trace.calling and timed_out(error):  # not a slow database before or after it
        return "TIMEOUT"
    code = classify_extraction_error(error)[0].value
    return next((problem for problem in _ENGINE_PROBLEMS if problem == code), "DRAFT_FAILED")


def _generation_snapshot(
    target: LlmTarget,
    prompt: Mapping[str, Any],
    schema: type[BaseModel],
    user_prompt: str,
    run_seconds: float,
    usage: LlmUsage,
) -> dict[str, Any]:
    """What produced these values (never the text itself)."""
    return call_record(
        target,
        prompt,
        schema,
        user_prompt,
        usage,
        options=OPTIONS,
        limits=LIMITS,
        run_seconds=run_seconds,
    )
