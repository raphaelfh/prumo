"""What the AI may read of a phase: the offer, the consent, the runs, and today's identity.

Nothing is sent without an open consent. A manager is shown an offer and sends it back with
the save; it holds only when it is still the offer. ``Asked`` is what the model is told of the
protocol; with the engine it makes the identity (``screening_ai_checks.reading_identity``) that
says whether a stored reading is of today. Only the offer looks up an engine. Everything else
takes the one pinned on the newest consent, so nobody's settings change what is read.
``queue_reading`` is the one maker of runs.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.catalog import find_entry
from app.llm.prompts import screening_match as prompt
from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiConsent
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_repository import (
    ConsentEnd,
    PhaseText,
    ScreeningAiRepository,
    StoredReading,
)
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_facts import ProtocolFacts
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import (
    ReadingPrompt,
    ReadingState,
    ScreeningAiCountsRead,
    ScreeningAiEngineRead,
    ScreeningAiLineRead,
    ScreeningAiOffer,
    ScreeningAiOfferRead,
    ScreeningAiProgressRead,
    ScreeningAiPromptRead,
    ScreeningAiReadingWrite,
    ScreeningAiRunRead,
    ScreeningAiStateRead,
    StoppedWhy,
)
from app.schemas.screening_match import CriterionKind, MatchCriterion
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.ai_start import model_label
from app.services.duplicate_groups import held_in_phase
from app.services.duplicate_read_service import held_copies
from app.services.engine_identity import payer_for
from app.services.llm_connection_service import MissingCredentialError
from app.services.screening_ai_checks import reading_identity
from app.services.screening_ai_line import line_now
from app.services.screening_assignment_states import assignment_states, selected_without_outcome
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import load_policy
from app.services.screening_protocol_terms import protocol_criteria
from app.services.screening_term_suggestions import Missing, protocol_for_ai

#: Serializes consents and runs of a project (its id is the other half of the key). Taken
#: after the project row, and never held while a model answers.
SCREENING_AI_RUN_LOCK = UUID("5f0b6a9e-3c4d-4a57-9d1e-7a2c8e41b603")

#: A record that failed this often under one identity is read again only when a manager asks.
TRIES = 2
#: What one record is expected to take; an estimate for the offer, nothing is held to it.
TOKENS_IN, TOKENS_OUT = 1_700, 600
#: One run covers at most so many; the next takes the rest.
MAX_RECORDS_PER_RUN = 5000
#: A run that stored nothing for so long reads as stopped. Longer than any call.
STOPPED_AFTER = timedelta(minutes=10)

_MISSING: dict[Missing, str] = {
    "criteria": "Write at least one criterion in the protocol first.",
    "ai_switch": "This project does not let the AI read its protocol.",
}


def refuse_phase(phase: ScreeningPhase) -> None:
    if phase != TITLE_ABSTRACT:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOT_IN_PHASE, "The AI reads titles and abstracts only."
        )


# --- what the model is asked ------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Asked:
    """What a reading tells the model of the protocol."""

    question: str | None
    criteria: list[MatchCriterion]
    revision: int

    def identity(self, engine: LlmTarget) -> str:
        return reading_identity(target=engine, question=self.question, criteria=self.criteria)


def _question(facts: ProtocolFacts) -> str | None:
    """The review question and what the elements mean. The criteria are numbered apart."""
    lines = [facts.question] if facts.question else []
    lines += [f"- {e.label}: {e.description}" for e in facts.elements if e.description]
    if facts.study_designs:
        lines.append(f"- Study designs: {', '.join(facts.study_designs)}")
    return "\n".join(lines) or None


async def _asked(db: AsyncSession, project_id: UUID) -> Asked | Missing:
    facts, missing = await protocol_for_ai(db, project_id)
    if missing is not None:
        return missing
    criteria: dict[tuple[str, str], MatchCriterion] = {}
    for line in protocol_criteria(facts):  # texts that differ only in case share an id
        kind: CriterionKind = "inclusion" if line.side == "include" else "exclusion"
        criteria.setdefault((kind, line.id), MatchCriterion(id=line.id, kind=kind, text=line.text))
    return Asked(_question(facts), list(criteria.values()), facts.revision)


async def asked_now(db: AsyncSession, project_id: UUID) -> Asked | None:
    """``None``: the protocol has no criteria, or the project keeps it from the AI."""
    asked = await _asked(db, project_id)
    return asked if isinstance(asked, Asked) else None


async def identity_now(db: AsyncSession, project_id: UUID, phase: ScreeningPhase) -> str | None:
    """Today's identity: the engine of the newest consent, open or ended, asked with the
    protocol as it is. ``None`` when nobody consented yet, or nothing may be asked."""
    consent = await ScreeningAiRepository(db).newest_consent(project_id, phase)
    asked = await asked_now(db, project_id) if consent is not None else None
    if consent is None or asked is None:
        return None
    return asked.identity(LlmTarget.model_validate(consent.engine))


# --- which records -----------------------------------------------------------------------


def unread(
    records: Iterable[PhaseText],
    readings: Iterable[StoredReading],
    identity: str,
    *,
    failed_too: bool,
) -> list[PhaseText]:
    """The records with nothing stored for their text of today under ``identity``. One that
    failed counts as handled from the second time on, unless ``failed_too``."""
    handled: set[tuple[UUID, str | None]] = set()
    failures: Counter[tuple[UUID, str | None]] = Counter()
    for reading in readings:
        if reading.identity != identity:
            continue
        key = (reading.assignment_id, reading.input_hash)
        if reading.outcome == "failed":
            failures[key] += 1
        else:
            handled.add(key)
    return [
        record
        for record in records
        if (key := (record.assignment_id, record.input_hash)) not in handled
        and (failed_too or failures[key] < TRIES)
    ]


async def readable(db: AsyncSession, project_id: UUID, phase: ScreeningPhase) -> list[PhaseText]:
    """The live records of the phase in queue order, without the ones selected elsewhere that
    have no outcome and the possible duplicates that wait: both may be about to leave."""
    snapshots = await assignment_states(
        db, project_id=project_id, phase=phase, policy=await load_policy(db, project_id)
    )
    selected = await selected_without_outcome(
        db, project_id=project_id, phase=phase, snapshots=snapshots
    )
    in_phase = {snapshot.article_id for snapshot in snapshots.values()} - selected
    left_out = selected | held_in_phase(await held_copies(db, project_id), in_phase)
    records = await ScreeningAiRepository(db).phase_texts(project_id, phase)
    return [record for record in records if record.article_id not in left_out]


# --- offer and consent --------------------------------------------------------------------


def record_limit(records: int) -> int:
    """The records to read now and half as many again, and at least 500 more."""
    return records + max((records + 1) // 2, 500)


async def _offer(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    engine: LlmTarget,
    records: Sequence[PhaseText],
    readings: Sequence[StoredReading],
) -> ScreeningAiOffer:
    asked = await _asked(db, project_id)
    if not isinstance(asked, Asked):
        raise ScreeningStateError(ApiErrorCode.SCREENING_AI_NO_PROTOCOL, _MISSING[asked])
    payer = await payer_for(db, engine, project_id=project_id, owner_id=person_id)
    if payer is None:  # the key went away since the gate
        raise MissingCredentialError(engine.provider, person_started=True)
    identity = asked.identity(engine)
    left = unread(records, readings, identity, failed_too=True)
    to_read = sum(record.has_abstract for record in left)
    entry = None if engine.connection_id else find_entry(engine.provider, engine.model)
    return ScreeningAiOffer(
        model=model_label(engine.provider, engine.model),
        key_owner="user" if payer == "your_key" else "project",
        price_level=entry.cost_tier if entry else None,
        records=to_read,
        no_abstract=sum(not record.has_abstract for record in records),
        record_limit=record_limit(to_read),
        tokens_in=to_read * TOKENS_IN,
        tokens_out=to_read * TOKENS_OUT,
        identity=identity,
    )


async def read_offer(
    db: AsyncSession, *, project_id: UUID, phase: ScreeningPhase, person_id: UUID, engine: LlmTarget
) -> ScreeningAiOfferRead:
    """What a consent of ``person_id`` would say now, on the engine the gate let through."""
    refuse_phase(phase)
    repo = ScreeningAiRepository(db)
    records = await readable(db, project_id, phase)
    readings = await repo.stored_readings(project_id, phase)
    offer = await _offer(
        db,
        project_id=project_id,
        person_id=person_id,
        engine=engine,
        records=records,
        readings=readings,
    )
    identity = await identity_now(db, project_id, phase)
    current = {
        (r.assignment_id, r.input_hash)
        for r in readings
        if r.outcome == "read" and r.identity == identity
    }
    ever = {r.assignment_id for r in readings if r.outcome == "read"}
    usable = await _usable_consent(db, project_id, phase) is not None
    return ScreeningAiOfferRead(
        offer=offer,
        outdated=sum(
            r.assignment_id in ever and (r.assignment_id, r.input_hash) not in current
            for r in records
        ),
        not_read=sum(
            r.has_abstract for r in unread(records, readings, identity or "", failed_too=True)
        )
        if usable
        else 0,
    )


async def _usable_consent(
    db: AsyncSession, project_id: UUID, phase: ScreeningPhase
) -> ScreeningAiConsent | None:
    """The open consent, while the AI is on in the choice in force, it would still be asked the
    same, and the limit is not met."""
    if not (await load_policy(db, project_id)).title_abstract.ai_match:
        return None
    repo = ScreeningAiRepository(db)
    consent = await repo.newest_consent(project_id, phase)
    if consent is None or consent.ended_at is not None:
        return None
    if consent.identity != await identity_now(db, project_id, phase):
        return None
    return consent if await repo.calls_made(consent.id) < consent.record_limit else None


def _terms(offer: ScreeningAiOffer) -> dict[str, object]:
    """What a consent is held to: everything but the estimate."""
    return offer.model_dump(exclude={"tokens_in", "tokens_out"})


async def end_open_consent(
    db: AsyncSession, *, project_id: UUID, phase: ScreeningPhase, why: ConsentEnd
) -> None:
    """Flush only. The caller holds the project row."""
    repo = ScreeningAiRepository(db)
    consent = await repo.newest_consent(project_id, phase)
    if consent is not None and consent.ended_at is None:
        await repo.end_consent(consent.id, why)


async def give_consent(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    person_id: UUID,
    engine: LlmTarget,
    seen: ScreeningAiOffer,
) -> None:
    """Store the consent in place of the open one (flush only), when ``seen`` is still the
    offer; else 409 with the new one. The caller holds the project row."""
    refuse_phase(phase)
    await take_advisory_xact_lock(db, project_id, SCREENING_AI_RUN_LOCK)
    repo = ScreeningAiRepository(db)
    offer = await _offer(
        db,
        project_id=project_id,
        person_id=person_id,
        engine=engine,
        records=await readable(db, project_id, phase),
        readings=await repo.stored_readings(project_id, phase),
    )
    if _terms(seen) != _terms(offer):
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_OFFER_CHANGED,
            "What the AI would read changed since you saw it.",
            details={"offer": offer.model_dump(mode="json")},
        )
    await end_open_consent(db, project_id=project_id, phase=phase, why="replaced")
    await repo.add_consent(
        project_id=project_id,
        phase=phase,
        created_by=person_id,
        engine=engine.model_dump(mode="json"),
        key_owner=offer.key_owner,
        identity=offer.identity,
        record_limit=offer.record_limit,
    )


# --- runs ----------------------------------------------------------------------------------


async def _checked_until(db: AsyncSession, consent: ScreeningAiConsent) -> datetime:
    """Records added until then may be read by themselves. A later one waits for the duplicate
    check that follows its import, so that no removed copy is paid for."""
    check = await DuplicateRepository(db).check(project_id=consent.project_id)
    if check is None or check.status != "done" or check.started_at is None:
        return consent.created_at
    return max(consent.created_at, check.started_at)


async def queue_reading(
    db: AsyncSession, project_id: UUID, *, asked_for: bool = False
) -> UUID | None:
    """The run to kick once the caller has committed: the one being read, or a new one with
    what is not read yet, unanswered records first. ``None`` when nothing may be read, or
    nothing is left. ``asked_for``: a manager asked, so failed records are tried again and
    those no duplicate check has seen are read too.

    Takes the project row for share, then the run lock. Flush only; no other function makes
    a run.
    """
    phase: ScreeningPhase = "title_abstract"
    if await _usable_consent(db, project_id, phase) is None:
        return None
    await ProjectRepository(db).settings_for_share(project_id)
    await take_advisory_xact_lock(db, project_id, SCREENING_AI_RUN_LOCK)
    consent = await _usable_consent(db, project_id, phase)
    if consent is None:
        return None
    repo = ScreeningAiRepository(db)
    active = await repo.active_run(consent.id)
    if active is not None:
        return active.id
    asked = await asked_now(db, project_id)
    records = unread(
        await readable(db, project_id, phase),
        await repo.stored_readings(project_id, phase),
        consent.identity,
        failed_too=asked_for,
    )
    if not asked_for:
        until = await _checked_until(db, consent)
        records = [record for record in records if record.added_at <= until]
    if asked is None or not records:
        return None
    unanswered_first = sorted(records, key=lambda record: record.answered)
    run = await repo.add_run(
        project_id=project_id,
        phase=phase,
        created_by=consent.created_by,
        consent_id=consent.id,
        identity=consent.identity,
        engine=consent.engine,
        prompt=ReadingPrompt(
            name=prompt.NAME,
            version=prompt.VERSION,
            protocol_revision=asked.revision,
            question=asked.question,
            criteria=asked.criteria,
            system_prompt=prompt.SYSTEM_PROMPT,
        ).model_dump(mode="json"),
        assignment_ids=[record.assignment_id for record in unanswered_first[:MAX_RECORDS_PER_RUN]],
    )
    return run.id


async def ask_reading(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    body: ScreeningAiReadingWrite,
    engine: LlmTarget | None,
) -> UUID | None:
    """The run to kick after the commit. ``engine`` is the one the AI kickoff gate let
    through; a body with a consent needs it, and only that may leave nothing to kick."""
    refuse_phase(body.phase)
    # Before the choice is read: a save that turns the AI off holds the project for update.
    await ProjectRepository(db).settings_for_share(project_id)
    if not (await load_policy(db, project_id)).title_abstract.ai_match:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOT_IN_PHASE, "The AI is not turned on for this step."
        )
    repo = ScreeningAiRepository(db)
    if body.action == "continue":
        consent = await repo.newest_consent(project_id, body.phase)
        stopped = await repo.active_run(consent.id) if consent and not consent.ended_at else None
        run_id = stopped.id if stopped is not None else None
    elif body.consent is not None:
        assert engine is not None  # the endpoint's gate
        await give_consent(
            db,
            project_id=project_id,
            phase=body.phase,
            person_id=person_id,
            engine=engine,
            seen=body.consent,
        )
        return await queue_reading(db, project_id, asked_for=True)
    elif await _usable_consent(db, project_id, body.phase) is None:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_OFFER_CHANGED,
            "The AI needs a new consent before it reads more.",
        )
    else:
        run_id = await queue_reading(db, project_id, asked_for=True)
    if run_id is None:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOTHING_TO_RUN, "There is nothing left for the AI to read."
        )
    return run_id


# --- progress -------------------------------------------------------------------------------


async def read_progress(
    db: AsyncSession, *, project_id: UUID, phase: ScreeningPhase, is_manager: bool
) -> ScreeningAiProgressRead:
    """How far the AI is, and the line. No text is hashed: it is polled."""
    refuse_phase(phase)
    repo = ScreeningAiRepository(db)
    consent = await repo.newest_consent(project_id, phase)
    identity = await identity_now(db, project_id, phase)
    counts = await repo.progress(project_id, phase, identity)
    policy = await load_policy(db, project_id)
    on = policy.title_abstract.ai_match
    state, why = await _state(db, consent, identity) if on else ("off", None)
    line = await line_now(db, project_id, policy, identity)
    engine = LlmTarget.model_validate(consent.engine) if consent is not None else None
    return ScreeningAiProgressRead(
        state=state,
        why=why if is_manager else None,
        model=model_label(engine.provider, engine.model) if engine else None,
        total=counts.total,
        read=counts.read,
        no_abstract=counts.no_abstract,
        failed=counts.failed,
        last_read_at=counts.last_read_at,
        line=ScreeningAiLineRead(**asdict(line)) if line else None,
    )


async def _state(
    db: AsyncSession, consent: ScreeningAiConsent | None, identity: str | None
) -> tuple[ReadingState, StoppedWhy | None]:
    if consent is None:
        return "stopped", None
    if consent.ended_at is not None:
        lost = consent.ended_why == "key_lost"
        return "stopped", "key_lost" if lost else "not_manager"
    if consent.identity != identity:
        return "stopped", "criteria_changed"
    repo = ScreeningAiRepository(db)
    if await repo.calls_made(consent.id) >= consent.record_limit:
        return "stopped", "limit_met"
    run = await repo.active_run(consent.id)
    if run is None:
        return "done", None
    if datetime.now(UTC) - await repo.last_active_at(run) > STOPPED_AFTER:
        return "stopped", "no_progress"
    return "reading", None


async def earlier_run(db: AsyncSession, project_id: UUID) -> ScreeningAiStateRead:
    """The fixed reply a page from before the AI match asks for: that a run exists, never
    active, and nothing of what it did."""
    run = await ScreeningAiRepository(db).latest_run(project_id)
    if run is None:
        return ScreeningAiStateRead(run=None, ai_visible=False, ai_visible_since=None)
    read = ScreeningAiRunRead(
        id=run.id,
        created_at=run.created_at,
        cancelled_at=run.cancelled_at,
        active=False,
        engine=ScreeningAiEngineRead(provider=run.engine["provider"], model=run.engine["model"]),
        prompt=ScreeningAiPromptRead(
            name=run.prompt["name"],
            version=run.prompt["version"],
            protocol_revision=run.prompt["protocol_revision"],
        ),
        counts=ScreeningAiCountsRead(total=0, ok=0, failed=0, no_abstract=0, unprocessed=0),
    )
    return ScreeningAiStateRead(run=read, ai_visible=False, ai_visible_since=None)
