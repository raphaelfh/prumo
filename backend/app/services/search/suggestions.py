"""AI-suggested search terms: start a run, read the state, record what a person did.

The endpoint checks the reviewer role (and, for a start, the engine credential) before a
start or a decision; the state read checks them itself, and ``ai_use`` checks no role.
``suggestion_runner`` runs what is started here. No text of a term, concept or question
goes into a log or an error.
"""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError, ValidationError
from app.llm.catalog import find_entry
from app.llm.prompts import search_terms
from app.repositories.search_suggestion_repository import FoundRun, SearchSuggestionRepository
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.search_report import SearchAiUse
from app.schemas.search_suggestion import (
    SuggestedTerm,
    SuggestionDecision,
    SuggestionRunRead,
    SuggestionsRead,
    SuggestionStart,
    Verdict,
)
from app.services import engine_credentials
from app.services.ai_job import engine_problem
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError
from app.services.project_ai_context import build_review_question
from app.services.search.preview import ensure_can_search
from app.services.search.quotas import SUGGESTIONS, SUGGESTIONS_HOURLY, spend
from app.services.search.strategy import StrategyChangedError, strategy_at
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError

#: How long a run may wait for a worker before it counts as stopped.
QUEUE_SECONDS = 300


class EngineChangedError(AppError):
    """The engine is not the one the page named beside the button."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.ENGINE_CHANGED.value,
            message="The AI model was changed since this page was read.",
            status_code=status.HTTP_409_CONFLICT,
        )


@dataclass(frozen=True, slots=True)
class Started:
    """The committed run that answers a start."""

    run_id: UUID
    waiting: bool  # no worker has taken it: queue it
    new: bool  # this request stored it


def _engine_token(engine: LlmTarget) -> str:
    """Names who gets the text, without telling the connection."""
    identity = json.dumps([engine.provider, engine.model, engine.connection_id])
    return hashlib.sha256(identity.encode()).hexdigest()


async def start_suggestion(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    engine: LlmTarget,
    body: SuggestionStart,
) -> Started:
    """The run that answers this request, committed.

    A run already there (of this request, or the concept's open one) is answered and
    spends nothing; it is queued again only while no worker has taken it, as its message
    may be lost. A run queued twice runs once: a worker claims it once. Nothing new starts
    on another engine than the page named (``EngineChangedError``).
    """
    runs = SearchSuggestionRepository(db)

    async def there() -> Started | None:
        run = await runs.find(project_id, request_id=body.request_id, concept_id=body.concept_id)
        if run is None:
            return None
        waiting = run.claimed_at is None and run.finished_at is None
        answer = Started(run.id, waiting=waiting, new=False)
        await db.commit()  # the endpoint queues with no transaction open
        return answer

    if (found := await there()) is not None:
        return found
    if body.engine != _engine_token(engine):
        raise EngineChangedError()
    document = await strategy_at(db, project_id, body.strategy_version)
    if document.mode == "text" or all(c.id != body.concept_id for c in document.concepts):
        raise StrategyChangedError()
    await db.commit()  # ends the read: the probe and the quota are calls to Redis
    if not queue_health.is_worker_alive():
        raise QueueUnavailableError
    spend(SUGGESTIONS, "suggest", user_id)
    spend(SUGGESTIONS_HOURLY, "suggest", user_id)
    while True:
        await runs.close_expired(project_id, body.concept_id)
        run_id = await runs.add(
            project_id=project_id,
            created_by=user_id,
            request_id=body.request_id,
            concept_id=body.concept_id,
            strategy_version=body.strategy_version,
            sends_question=body.sends_question,
            engine=engine.model_dump(mode="json"),
            prompt={"name": search_terms.NAME, "version": search_terms.VERSION},
            queue_seconds=QUEUE_SECONDS,
        )
        if run_id is not None:
            await db.commit()
            return Started(run_id, waiting=True, new=True)
        # Somebody else's insert won. Should that run be over already, add again.
        if (found := await there()) is not None:
            return found


async def close_unqueued(db: AsyncSession, project_id: UUID, run_id: UUID) -> bool:
    """The enqueue of a new run failed: it stops (flush only). ``False``: a worker has it, or it
    is over, so it is left as it is."""
    return await SearchSuggestionRepository(db).finish(
        project_id, run_id, outcome="failed", error_code="STOPPED", unclaimed=True
    )


def _label(provider: str, model: str) -> str:
    entry = find_entry(provider, model)
    return entry.label if entry else model


def _run_read(found: FoundRun, verdicts: dict[tuple[UUID, int], Verdict]) -> SuggestionRunRead:
    run = found.run
    made_by = (run.generation_snapshot or {}).get("engine")
    if run.outcome is not None:
        state, error_code = run.outcome, run.error_code
    else:
        # Past its deadline it is over for the reader, before anything writes that.
        state, error_code = ("failed", "STOPPED") if found.expired else ("running", None)
    return SuggestionRunRead.model_validate(
        {
            "id": run.id,
            "request_id": run.request_id,
            "concept_id": run.concept_id,
            "status": state,
            "error_code": error_code,
            "model": _label(made_by["provider"], made_by["model"]) if made_by else None,
            "candidates": [
                SuggestedTerm.model_validate(
                    {**candidate, "index": index, "decision": verdicts.get((run.id, index))}
                )
                for index, candidate in enumerate(run.candidates)
            ],
            "unknown_headings": run.unknown_headings,
            "unchecked_headings": run.unchecked_headings,
        }
    )


async def suggestions_state(
    db: AsyncSession, *, project_id: UUID, user_id: UUID
) -> SuggestionsRead:
    """The newest run of each concept, and what the caller's next one would use."""
    await ensure_can_search(db, project_id, user_id)
    model = token = problem = None
    try:
        engine = await engine_credentials.assert_engine_ready(
            db, project_id=project_id, user_id=user_id, allow_global=False
        )
    except (MissingCredentialError, EngineRetiredError, ConnectionUnavailableError) as error:
        problem = engine_problem(error)
    else:
        model, token = _label(engine.provider, engine.model), _engine_token(engine)
    question = await build_review_question(db, project_id)
    runs = SearchSuggestionRepository(db)
    newest = await runs.newest(project_id)
    verdicts = await runs.verdicts([found.run.id for found in newest])
    return SuggestionsRead(
        model=model,
        engine=token,
        engine_problem=problem,
        sends_question=question is not None and question.text is not None,
        runs=[_run_read(found, verdicts) for found in newest],
    )


async def ai_use(db: AsyncSession, project_id: UUID) -> list[SearchAiUse]:
    """What each model offered in the project and what became of it, for the report.

    No person, key, connection or term. No role is checked: the caller has passed the
    project's gate.
    """
    totals: defaultdict[tuple[str, bool], list[int]] = defaultdict(lambda: [0, 0, 0])
    for use in await SearchSuggestionRepository(db).use_by_model(project_id):
        # Two models of one label are one to the reader.
        total = totals[_label(use.provider, use.model), use.question_sent]
        for at, count in enumerate((use.offered, use.accepted, use.dismissed)):
            total[at] += count
    return [
        SearchAiUse(
            model=model,
            question_sent=question_sent,
            offered=offered,
            accepted=accepted,
            dismissed=dismissed,
            undecided=offered - accepted - dismissed,
        )
        for (model, question_sent), (offered, accepted, dismissed) in sorted(totals.items())
    ]


async def record_decisions(
    db: AsyncSession,
    *,
    project_id: UUID,
    run_id: UUID,
    user_id: UUID,
    decisions: Sequence[SuggestionDecision],
) -> SuggestionRunRead:
    """Record what ``user_id`` did with some candidates, and commit. One already there
    stays as it is. 422 before any write when the run has no such candidate."""
    runs = SearchSuggestionRepository(db)
    found = await runs.one(project_id, run_id)
    if found is None:
        raise NotFoundError(resource="suggestion", message="Suggestion not found")
    if any(decision.candidate >= len(found.run.candidates) for decision in decisions):
        raise ValidationError("This suggestion has no such candidate.")
    await runs.decide(project_id, run_id, decided_by=user_id, decisions=decisions)
    read = _run_read(found, await runs.verdicts([run_id]))
    await db.commit()
    return read
