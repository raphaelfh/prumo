"""One run of suggested key terms: claim, one model call, the app's checks, one end.

The claim is committed first and succeeds once, so a second delivery of the task finds
nothing to do. The record of the call is committed just before it, with an empty usage: a
process that dies in the call leaves an open run that tells text may have left, and that
reads as stopped at its deadline. No transaction is open during the call.

The protocol, the terms, the records and the candidates are private, and an error can quote
them: a failure is logged by its type and its code only.
"""

from __future__ import annotations

import asyncio
import unicodedata
from collections.abc import Mapping, Sequence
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

from app.core.logging import get_logger
from app.llm.extractor import CallOptions, LlmUsage, StructuredCall, UnfinishedReplyError
from app.llm.prompts import screening_terms as prompt
from app.repositories.screening_repository import ScreeningRepository
from app.repositories.screening_term_repository import ScreeningTermRunRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_terms import TermSuggestionErrorCode
from app.services.ai_job import call_record, engine_failure, spent_usage, timed_out
from app.services.ai_usage_metering import UsageContext, UsageSink, metered
from app.services.screening_ai_runner import ModelFor
from app.services.screening_protocol_terms import CriterionLine, protocol_criteria
from app.services.screening_settings import screening_roles
from app.services.screening_term_match import fits_limits, holds_term, read_words, term_key
from app.services.screening_term_service import clean_word, own_words, words_in_use
from app.services.screening_term_suggestions import protocol_for_ai

logger = get_logger(__name__)

#: The whole model call, a second request included.
CALL_SECONDS = 70
#: Reading every record for the counts: 20,000 abstracts take most of it.
COUNT_SECONDS = 120
#: Both, with room for the database.
RUN_SECONDS = 200
#: Records read at once for the counts.
PORTION = 500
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

    def __init__(self, code: TermSuggestionErrorCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class _Request:
    """The claimed run as plain values: they outlive a rollback, the row does not."""

    run_id: UUID
    project_id: UUID
    created_by: UUID | None
    engine: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class _Prepared:
    """What the call sends, and to whom."""

    person_id: UUID
    criteria: list[CriterionLine]
    criteria_hash: str | None
    user_prompt: str
    target: LlmTarget
    model: Model
    key_scope: str | None

    def snapshot(self, usage: LlmUsage) -> dict[str, Any]:
        """Constitution §IX: what produced the candidates, and none of the texts."""
        return {
            **call_record(
                self.target,
                {"name": prompt.NAME, "version": prompt.VERSION},
                prompt.KeyTermReply,
                self.user_prompt,
                usage,
                options=OPTIONS,
                limits=LIMITS,
                run_seconds=CALL_SECONDS,
            ),
            "criteria_hash": self.criteria_hash,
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


async def run_term_suggestions(
    db: AsyncSession, run_id: UUID, *, llm: StructuredCall, sink: UsageSink, model_for: ModelFor
) -> None:
    """Run it if it is still waiting. Raises only when its end cannot be stored."""
    runs = ScreeningTermRunRepository(db)
    claimed = await runs.claim(run_id, RUN_SECONDS)
    await db.commit()
    if claimed is None:
        logger.info("screening_terms.not_waiting", run_id=str(run_id))
        return
    request = _Request(claimed.id, claimed.project_id, claimed.created_by, claimed.engine)
    finish = partial(runs.finish, request.project_id, request.created_by, request.run_id)
    trace = _Trace()
    try:
        prepared = await _prepare(db, request, model_for)
        kept = await runs.keep_snapshot(
            request.project_id, request.created_by, request.run_id, prepared.snapshot(LlmUsage())
        )
        await db.commit()
        if not kept:
            # Closed by somebody else, or past its deadline: its end is not ours to write.
            logger.info("screening_terms.closed_before_its_call", run_id=str(run_id))
            return
        trace.call = prepared
        reply, trace.usage = await _ask(request, prepared, llm=llm, sink=sink)
        candidates = await _check(db, request, prepared, reply)
        stored = await finish(
            outcome="done" if candidates else "nothing",
            candidates=candidates,
            snapshot=prepared.snapshot(trace.usage),
        )
        await db.commit()
    except Exception as error:
        code, error_type = _code_of(error, trace), type(error).__name__
        spent = trace.usage or spent_usage(error)
    else:
        logger.info(
            "screening_terms.finished",
            run_id=str(run_id),
            candidates=len(candidates),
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
            "screening_terms.failed",
            run_id=str(run_id),
            error_code=code if stored else None,
            error_type=error_type,
            stored=stored,
        )


async def _prepare(db: AsyncSession, request: _Request, model_for: ModelFor) -> _Prepared:
    """Read everything as it is now; the caller commits before the call."""
    person_id = request.created_by
    if person_id is None or not await _may_review(db, request.project_id, person_id):
        raise _GivenUpError("ACCESS_LOST")
    facts, missing = await protocol_for_ai(db, request.project_id)
    if missing is not None:
        raise _GivenUpError("NO_CRITERIA" if missing == "criteria" else "PROTOCOL_NOT_SHARED")
    criteria = protocol_criteria(facts)
    own = await own_words(db, project_id=request.project_id, person_id=person_id)
    target = LlmTarget.model_validate(request.engine)
    model, key_scope = await model_for(target, user_id=person_id, project_id=request.project_id)
    return _Prepared(
        person_id=person_id,
        criteria=criteria,
        criteria_hash=facts.criteria_hash,
        user_prompt=prompt.render_user_prompt(
            [(line.side, line.text) for line in criteria],
            facts.keywords,
            [word.text for word in own],
        ),
        target=target,
        model=model,
        key_scope=key_scope,
    )


async def _may_review(db: AsyncSession, project_id: UUID, person_id: UUID) -> bool:
    return (await screening_roles(db, project_id, person_id)).can_review


async def _ask(
    request: _Request, prepared: _Prepared, *, llm: StructuredCall, sink: UsageSink
) -> tuple[prompt.KeyTermReply, LlmUsage]:
    """The model call, with its ledger row."""
    context = UsageContext(
        project_id=request.project_id,
        owner_id=prepared.person_id,
        run_id=None,
        attempt_id=None,
        provider=prepared.target.provider,
        model=prepared.target.model,
        key_scope=prepared.key_scope,
    )
    async with asyncio.timeout(CALL_SECONDS):
        return await metered(llm, sink, lambda: context)(
            output_model=prompt.KeyTermReply,
            system_prompt=prompt.SYSTEM_PROMPT,
            user_prompt=prepared.user_prompt,
            model=prepared.model,
            prompt_name=prompt.NAME,
            prompt_version=prompt.VERSION,
            usage_limits=LIMITS,
            options=OPTIONS,
        )


async def _check(
    db: AsyncSession, request: _Request, prepared: _Prepared, reply: prompt.KeyTermReply
) -> list[dict[str, Any]]:
    """What may be offered, as it is stored: each a word of a criterion, not in use, and in one
    record at least."""
    if not await _may_review(db, request.project_id, prepared.person_id):
        raise _GivenUpError("ACCESS_LOST")
    in_use = await words_in_use(db, project_id=request.project_id, person_id=prepared.person_id)
    new = _offered(reply, prepared.criteria, {term_key(word.text) for word in in_use})
    await db.commit()
    if not new:
        return []
    try:
        async with asyncio.timeout(COUNT_SECONDS):
            counts = await _count(db, request.project_id, [term["term"] for term in new])
    except TimeoutError:
        raise _GivenUpError("TIMEOUT") from None
    return [term | {"count": count} for term, count in zip(new, counts, strict=True) if count]


def _hides(text: str) -> bool:
    """It has an invisible or direction-changing character: it would not read as it matches."""
    return any(unicodedata.category(char) in ("Cf", "Cc") for char in text)


def _offered(
    reply: prompt.KeyTermReply, criteria: Sequence[CriterionLine], in_use: set[str]
) -> list[dict[str, Any]]:
    seen, offered = set(in_use), []
    for suggested in reply.terms:
        reason = " ".join(suggested.reason.split())
        if not 1 <= suggested.criterion <= len(criteria):
            continue
        if _hides(suggested.term) or _hides(reason):
            continue
        word = clean_word(suggested.term)
        if not fits_limits(word) or term_key(word) in seen:
            continue
        seen.add(term_key(word))
        line = criteria[suggested.criterion - 1]
        offered.append(
            {
                "term": word,
                "criterion_id": line.id,
                "criterion_text": line.text,
                "side": line.side,
                "reason": reason,
            }
        )
    return offered


async def _count(db: AsyncSession, project_id: UUID, terms: Sequence[str]) -> list[int]:
    """In how many of the project's live title/abstract records each term is, by the rule the
    page marks with."""
    records = ScreeningRepository(db)
    counts = [0] * len(terms)
    after: UUID | None = None
    while portion := await records.texts_after(project_id=project_id, after=after, limit=PORTION):
        await db.commit()  # matching takes longer than reading
        for _id, title, abstract in portion:
            texts = [read_words(text) for text in (title, abstract) if text]
            for at, term in enumerate(terms):
                counts[at] += any(holds_term(words, term) for words in texts)
        after = portion[-1][0]
    return counts


def _refused(error: Exception) -> bool:
    """The model declined to answer: another end than a reply it could not finish."""
    return isinstance(error, ContentFilterError) or (
        isinstance(error, UnfinishedReplyError) and error.response.finish_reason == "content_filter"
    )


def _code_of(error: Exception, trace: _Trace) -> TermSuggestionErrorCode:
    if isinstance(error, _GivenUpError):
        return error.code
    if _refused(error):
        return "SUGGEST_FAILED"
    if isinstance(error, (UnexpectedModelBehavior, UsageLimitExceeded)):
        return "INVALID_OUTPUT"
    if trace.calling and timed_out(error):  # not a slow database before or after it
        return "TIMEOUT"
    return engine_failure(error) or "SUGGEST_FAILED"
