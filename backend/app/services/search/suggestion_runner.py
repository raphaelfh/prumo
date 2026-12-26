"""One run of suggested search terms: claim, one model call, the checks, one end.

The claim is committed first and succeeds once, so a second delivery of the task finds
nothing to do. The record of the call is committed just before it, with an empty usage: a
process that dies in the call leaves an open run that tells text may have left, and that
reads as stopped at its deadline. No transaction is open during a call to the model, MeSH
or PubMed.

Names, terms, the question and the candidates are private, and an error can quote them: a
failure is logged by its type and its code only.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass
from functools import partial
from typing import Any
from uuid import UUID

from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import (
    ContentFilterError,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError, NotFoundError
from app.core.logging import get_logger
from app.llm.extractor import CallOptions, LlmUsage, StructuredCall, UnfinishedReplyError
from app.llm.prompts import search_terms
from app.repositories.search_suggestion_repository import SearchSuggestionRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.search_strategy import Concept
from app.schemas.search_suggestion import SuggestionErrorCode
from app.services.ai_job import call_record, engine_failure, spent_usage, timed_out
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.mesh_client import MeshClient
from app.services.project_ai_context import build_review_question
from app.services.screening_ai_runner import ModelFor
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, may_search
from app.services.search.strategy import saved_document
from app.services.search.suggestion_checks import Checked, check_candidates

logger = get_logger(__name__)

#: The model (70), all headings (30) and the counts (25), with room for the database.
RUN_SECONDS = 150
#: The whole model call, a second request included.
CALL_SECONDS = 70
LIMITS = UsageLimits(request_limit=2, total_tokens_limit=40_000)
OPTIONS = CallOptions(
    max_output_tokens=6_000,
    timeout_seconds=60,
    private=True,
    sdk_retries=False,
    complete_only=True,
)


class _GivenUpError(Exception):
    """The run ends without candidates, for the reason ``code`` names."""

    def __init__(self, code: SuggestionErrorCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class _Request:
    """The claimed run as plain values: they outlive a rollback, the row does not."""

    run_id: UUID
    project_id: UUID
    created_by: UUID | None
    concept_id: str
    sends_question: bool
    engine: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class _Prepared:
    """What the call sends, and to whom."""

    user_id: UUID
    concept: Concept
    strategy_version: int
    user_prompt: str
    question_sent: bool
    target: LlmTarget
    model: Model
    key_scope: str | None

    def snapshot(self, usage: LlmUsage) -> dict[str, Any]:
        """Constitution §IX: what produced the candidates, and none of the texts."""
        return {
            **call_record(
                self.target,
                {"name": search_terms.NAME, "version": search_terms.VERSION},
                search_terms.SuggestionReply,
                self.user_prompt,
                usage,
                options=OPTIONS,
                limits=LIMITS,
                run_seconds=CALL_SECONDS,
            ),
            "strategy_version": self.strategy_version,
            "concept_id": self.concept.id,
            "question_sent": self.question_sent,
            "key_scope": self.key_scope,
        }


@dataclass(slots=True)
class _Trace:
    """How far the call went, for the record of a success or a failure."""

    call: _Prepared | None = None  # set once its record is stored: a request may leave
    usage: LlmUsage | None = None  # set once it answered

    @property
    def calling(self) -> bool:
        return self.call is not None and self.usage is None


async def run_suggestion(
    db: AsyncSession,
    run_id: UUID,
    *,
    llm: StructuredCall,
    sink: UsageSink,
    model_for: ModelFor,
    mesh: MeshClient,
    open_client: OpenPubMed,
    cache: DayCache,
) -> None:
    """Run the suggestion if it is still waiting. Raises only when its end cannot be stored."""
    runs = SearchSuggestionRepository(db)
    claimed = await runs.claim(run_id, RUN_SECONDS)
    await db.commit()
    if claimed is None:
        logger.info("search_suggestion.not_waiting", run_id=str(run_id))
        return
    request = _Request(
        run_id=claimed.id,
        project_id=claimed.project_id,
        created_by=claimed.created_by,
        concept_id=claimed.concept_id,
        sends_question=claimed.sends_question,
        engine=claimed.engine,
    )
    finish = partial(runs.finish, request.project_id, request.run_id)
    trace = _Trace()
    try:
        prepared = await _prepare(db, request, model_for)
        kept = await runs.keep_snapshot(
            request.project_id, request.run_id, prepared.snapshot(LlmUsage())
        )
        await db.commit()
        if not kept:
            # Closed by somebody else, or past its deadline: its end is not ours to write.
            logger.info("search_suggestion.closed_before_its_call", run_id=str(run_id))
            return
        trace.call = prepared
        reply, trace.usage = await _ask(request, prepared, llm=llm, sink=sink)
        checked = await _check(
            db, request, prepared, reply, mesh=mesh, open_client=open_client, cache=cache
        )
        stored = await finish(
            outcome="done" if checked.candidates else "nothing",
            candidates=[
                {"term": c.term.model_dump(mode="json"), "count": c.count.model_dump(mode="json")}
                for c in checked.candidates
            ],
            unknown_headings=checked.unknown_headings,
            unchecked_headings=checked.unchecked_headings,
            snapshot=prepared.snapshot(trace.usage),
        )
        await db.commit()
    except Exception as error:
        code, error_type = _code_of(error, trace), type(error).__name__
        spent = trace.usage or spent_usage(error)
    else:
        logger.info(
            "search_suggestion.finished",
            run_id=str(run_id),
            candidates=len(checked.candidates),
            stored=stored,
        )
        return
    # Outside the handler: an error raised here must not carry the first one along.
    await db.rollback()
    stored = False
    try:
        written = await finish(
            outcome="failed",
            error_code=code,
            snapshot=trace.call.snapshot(spent) if trace.call else None,
        )
        await db.commit()
        stored = written
    finally:
        # The code only when the row has it: a run closed meanwhile keeps its own end.
        logger.warning(
            "search_suggestion.failed",
            run_id=str(run_id),
            error_code=code if stored else None,
            error_type=error_type,
            stored=stored,
        )


async def _prepare(db: AsyncSession, request: _Request, model_for: ModelFor) -> _Prepared:
    """Read everything as it is now; the caller commits before the call."""
    user_id = request.created_by
    if user_id is None or not await may_search(db, request.project_id, user_id):
        raise _GivenUpError("ACCESS_LOST")
    saved = await saved_document(db, request.project_id)
    if saved is None:
        raise _GivenUpError("CONCEPT_GONE")
    document, version = saved
    if document.mode == "text":
        raise _GivenUpError("CONCEPT_GONE")
    concept = next((c for c in document.concepts if c.id == request.concept_id), None)
    if concept is None:
        raise _GivenUpError("CONCEPT_GONE")
    question = None
    if request.sends_question:
        built = await build_review_question(db, request.project_id)
        question = built.text if built else None
    target = LlmTarget.model_validate(request.engine)
    model, key_scope = await model_for(target, user_id=user_id, project_id=request.project_id)
    return _Prepared(
        user_id=user_id,
        concept=concept,
        strategy_version=version,
        user_prompt=search_terms.render_user_prompt(
            concept, [c.name for c in document.concepts if c is not concept], question
        ),
        question_sent=question is not None,
        target=target,
        model=model,
        key_scope=key_scope,
    )


async def _ask(
    request: _Request, prepared: _Prepared, *, llm: StructuredCall, sink: UsageSink
) -> tuple[search_terms.SuggestionReply, LlmUsage]:
    """The model call, with its ledger row."""
    context = UsageContext(
        project_id=request.project_id,
        owner_id=prepared.user_id,
        run_id=None,
        attempt_id=None,
        provider=prepared.target.provider,
        model=prepared.target.model,
        key_scope=prepared.key_scope,
    )
    async with asyncio.timeout(CALL_SECONDS):
        return await metered(llm, sink, lambda: context)(
            output_model=search_terms.SuggestionReply,
            system_prompt=search_terms.SYSTEM_PROMPT,
            user_prompt=prepared.user_prompt,
            model=prepared.model,
            prompt_name=search_terms.NAME,
            prompt_version=search_terms.VERSION,
            usage_limits=LIMITS,
            options=OPTIONS,
        )


async def _check(
    db: AsyncSession,
    request: _Request,
    prepared: _Prepared,
    reply: search_terms.SuggestionReply,
    *,
    mesh: MeshClient,
    open_client: OpenPubMed,
    cache: DayCache,
) -> Checked:
    try:
        return await check_candidates(
            db,
            project_id=request.project_id,
            user_id=prepared.user_id,
            reply=reply,
            concept=prepared.concept,
            mesh=mesh,
            open_client=open_client,
            cache=cache,
        )
    except (NotFoundError, AuthorizationError):
        raise _GivenUpError("ACCESS_LOST") from None


def _refused(error: Exception) -> bool:
    """The model declined to answer: another end than a reply it could not finish."""
    return isinstance(error, ContentFilterError) or (
        isinstance(error, UnfinishedReplyError) and error.response.finish_reason == "content_filter"
    )


def _code_of(error: Exception, trace: _Trace) -> SuggestionErrorCode:
    if isinstance(error, _GivenUpError):
        return error.code
    if _refused(error):
        return "SUGGEST_FAILED"
    if isinstance(error, (UnexpectedModelBehavior, UsageLimitExceeded)):
        return "INVALID_OUTPUT"
    if trace.calling and timed_out(error):  # not a slow database before or after it
        return "TIMEOUT"
    return engine_failure(error) or "SUGGEST_FAILED"
