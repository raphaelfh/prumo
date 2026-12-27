"""Suggested key terms: start a run, read its state, record what the person did with it.

Runs, uses and dismissals are the asker's: every lookup names them, and nobody else reads
one. Beside a record the caller has not answered nothing is told or started
(``AnswerFirstError``, or ``answer_first`` in the state): a suggestion must not reach them
before their own reading. The endpoint checks the reviewer role, and the engine credential
for a start. ``screening_term_runner`` runs what is started here.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError, ValidationError
from app.llm.prompts import screening_terms as prompt
from app.models.screening_term import ScreeningTerm
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_term_repository import (
    FoundTermRun,
    ScreeningTermRepository,
    ScreeningTermRunRepository,
)
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_facts import ProtocolFacts
from app.schemas.screening import ScreeningAssignmentRef
from app.schemas.screening_terms import (
    TermSuggestionChoice,
    TermSuggestionRunRead,
    TermSuggestionsRead,
    TermSuggestionStart,
)
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.ai_start import EngineChangedError, engine_token, model_label, next_engine
from app.services.project_protocol import picots_switch_on
from app.services.protocol_facts_service import protocol_facts
from app.services.screening_errors import ScreeningStateError
from app.services.screening_term_service import Word, live_record, put_in_use
from app.services.search.quotas import KEY_TERMS, KEY_TERMS_HOURLY, spend
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError

#: How long a run may wait for a worker before it counts as stopped.
QUEUE_SECONDS = 300

Missing = Literal["criteria", "ai_switch"]
_MISSING: dict[Missing, str] = {
    "criteria": "The protocol has no criteria yet, so there is nothing to suggest terms for.",
    "ai_switch": "This project does not let the AI read its protocol.",
}


class AnswerFirstError(ScreeningStateError):
    """The caller has no counted answer on the record that is open."""

    def __init__(self) -> None:
        super().__init__(
            ApiErrorCode.ANSWER_FIRST, "Answer this record first. Suggestions show after it."
        )


@dataclass(frozen=True, slots=True)
class Started:
    """The committed run that answers a start."""

    run_id: UUID
    waiting: bool  # no worker has taken it: queue it
    new: bool  # this request stored it


async def protocol_for_ai(
    db: AsyncSession, project_id: UUID
) -> tuple[ProtocolFacts, Missing | None]:
    """The protocol, and what it lacks before its criteria may go to a model."""
    facts = await protocol_facts(db, project_id)
    if not facts.has_criteria:
        return facts, "criteria"
    project = await ProjectRepository(db).get_by_id(project_id)
    shared = project is not None and picots_switch_on(project.settings)
    return facts, None if shared else "ai_switch"


async def _answered(db: AsyncSession, person_id: UUID, ref: ScreeningAssignmentRef | None) -> bool:
    """Whether a suggestion may be told: at home, or once the person's answer counts."""
    return ref is None or (await live_record(db, ref)).seats(person_id)


async def ensure_answered(
    db: AsyncSession, *, person_id: UUID, ref: ScreeningAssignmentRef | None
) -> None:
    if not await _answered(db, person_id, ref):
        raise AnswerFirstError


async def start_suggestions(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    engine: LlmTarget,
    body: TermSuggestionStart,
) -> Started:
    """The run that answers this request, committed.

    One already there (of this request, or the person's open one) is answered and spends
    nothing; it is queued again only while no worker has taken it, as its message may be
    lost. Nothing new starts on another engine than the page named.
    """
    runs = ScreeningTermRunRepository(db)

    async def there() -> Started | None:
        run = await runs.find(project_id, person_id, request_id=body.request_id)
        if run is None:
            return None
        waiting = run.claimed_at is None and run.finished_at is None
        answer = Started(run.id, waiting=waiting, new=False)
        await db.commit()  # the endpoint queues with no transaction open
        return answer

    if (found := await there()) is not None:
        return found
    if body.engine_token != engine_token(engine):
        raise EngineChangedError
    facts, missing = await protocol_for_ai(db, project_id)
    if missing is not None or facts.criteria_hash is None:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NO_PROTOCOL, _MISSING[missing or "criteria"]
        )
    await db.commit()  # ends the read: the probe and the quota are blocking calls to Redis
    if not await asyncio.to_thread(queue_health.is_worker_alive):
        raise QueueUnavailableError
    await asyncio.to_thread(spend, KEY_TERMS, "key_terms", person_id)
    await asyncio.to_thread(spend, KEY_TERMS_HOURLY, "key_terms", person_id)
    while True:
        await runs.close_expired(project_id, person_id)
        run_id = await runs.add(
            project_id=project_id,
            created_by=person_id,
            request_id=body.request_id,
            criteria_hash=facts.criteria_hash,
            engine=engine.model_dump(mode="json"),
            prompt={"name": prompt.NAME, "version": prompt.VERSION},
            queue_seconds=QUEUE_SECONDS,
        )
        if run_id is not None:
            await db.commit()
            return Started(run_id, waiting=True, new=True)
        # Another request of theirs won. Should that run be over already, add again.
        if (found := await there()) is not None:
            return found


async def close_unqueued(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, run_id: UUID
) -> bool:
    """The enqueue of a new run failed: it stops (flush only). ``False``: a worker has it, or it
    is over, so it is left as it is."""
    return await ScreeningTermRunRepository(db).finish(
        project_id, person_id, run_id, outcome="failed", error_code="STOPPED", unclaimed=True
    )


async def owned_term_run(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, run_id: UUID
) -> FoundTermRun:
    """THE run-in-its-asker-and-project guard: one 404 for missing, foreign and a colleague's."""
    found = await ScreeningTermRunRepository(db).one(project_id, person_id, run_id)
    if found is None:
        raise NotFoundError(resource="suggestion", message="Suggestion not found")
    return found


async def _chosen(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, run_id: UUID
) -> dict[int, str]:
    """What the person did last with each candidate of the run; one used stays used."""
    chosen: dict[int, str] = {}
    rows: list[ScreeningTerm] = await ScreeningTermRepository(db).rows(project_id)
    for row in rows:
        if row.person_id != person_id or row.run_id != run_id or row.candidate is None:
            continue
        if chosen.get(row.candidate) != "used":
            chosen[row.candidate] = row.kind
    return chosen


def _run_read(found: FoundTermRun, chosen: dict[int, str]) -> TermSuggestionRunRead:
    run = found.run
    made_by = (run.generation_snapshot or {}).get("engine")
    if run.outcome is not None:
        state, error_code = run.outcome, run.error_code
    else:
        # Past its deadline it is over for the reader, before anything writes that.
        state, error_code = ("failed", "STOPPED") if found.expired else ("running", None)
    return TermSuggestionRunRead.model_validate(
        {
            "id": run.id,
            "request_id": run.request_id,
            "status": state,
            "error_code": error_code,
            "model": model_label(made_by["provider"], made_by["model"]) if made_by else None,
            "candidates": [
                {**candidate, "index": index, "text": candidate["term"]}
                for index, candidate in enumerate(run.candidates)
                if chosen.get(index) not in ("used", "dismissed")
            ],
        }
    )


async def suggestions_state(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, ref: ScreeningAssignmentRef | None
) -> TermSuggestionsRead:
    """The person's newest run and what their next one would use; ``AssignmentNotFoundError``
    when the record has no live state."""
    if not await _answered(db, person_id, ref):
        return TermSuggestionsRead(answer_first=True)
    engine = await next_engine(db, project_id=project_id, user_id=person_id)
    _, missing = await protocol_for_ai(db, project_id)
    newest = await ScreeningTermRunRepository(db).newest(project_id, person_id)
    run = None
    if newest is not None:
        run = _run_read(
            newest,
            await _chosen(db, project_id=project_id, person_id=person_id, run_id=newest.run.id),
        )
    return TermSuggestionsRead(
        model=engine.model,
        engine_token=engine.token,
        engine_problem=engine.problem,
        missing=missing,
        run=run,
    )


async def choose(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    run_id: UUID,
    body: TermSuggestionChoice,
) -> None:
    """Use, dismiss or bring back one candidate (flush only). A use is stored every time and
    makes one term, with the criterion's words of the day of the run."""
    await ensure_answered(db, person_id=person_id, ref=ref)
    found = await owned_term_run(db, project_id=project_id, person_id=person_id, run_id=run_id)
    if body.candidate >= len(found.run.candidates):
        raise ValidationError("This suggestion has no such candidate.")
    if body.choice == "used":
        candidate = found.run.candidates[body.candidate]
        await put_in_use(
            db,
            Word(
                candidate["term"],
                candidate["criterion_id"],
                candidate["criterion_text"],
                candidate["side"],
            ),
            project_id=project_id,
            person_id=person_id,
            ref=ref,
            candidate=(run_id, body.candidate),
        )
        return
    await take_advisory_xact_lock(db, project_id, person_id)
    chosen = await _chosen(db, project_id=project_id, person_id=person_id, run_id=run_id)
    now = chosen.get(body.candidate, "undismissed")
    if now in ("used", body.choice):
        return
    await ScreeningTermRepository(db).add(
        project_id=project_id,
        person_id=person_id,
        kind=body.choice,
        assignment_id=ref.id if ref else None,
        run_id=run_id,
        candidate=body.candidate,
    )
