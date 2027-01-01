"""The random check of the AI match: how many of the records people keep the AI would drop.

A manager starts it over the records nobody touched (``_readiness``). Their whole order is drawn
and stored at once, with the reading each will be judged by, and people answer in that order
while everything of the AI is hidden (``screening_ai_results.check_open``). What counts is the
unbroken run from the first record to the tenth that is kept (``_run``), so a record passed over
stops it and nobody can pick where it ends. The end stores the figures once.

A manager may then let the AI decide the drawn records nobody touched (``accept``;
``screening_ai_decisions``).

Until the end nothing here tells what the AI found, to managers either: a read gives answers and
kept records only, and both count records with an outcome, so neither tells that a colleague
answered. Starting and ending hold the project row for update.
"""

from __future__ import annotations

import secrets
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from typing import Literal, cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_only_repository import DrawnRecord, ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import PhaseText, ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening_ai_only import (
    AcceptWhyNot,
    CheckEndedHow,
    CheckWhyNot,
    ScreeningAiAcceptance,
    ScreeningAiAccepted,
    ScreeningAiCheckRead,
    ScreeningAiCheckResult,
    ScreeningAiEarlierCheck,
    ScreeningAiExpected,
    ScreeningAiMissedRead,
)
from app.services.profile_names import profile_names
from app.services.screening_ai_decisions import Forecast, copies_touched, deciding_now, foresee
from app.services.screening_ai_reading import identity_now, readable, unread
from app.services.screening_ai_results import readings_of, standing
from app.services.screening_ai_rule import ai_decision, shown_percent, upper_bound
from app.services.screening_ai_show import read_missed
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    may_join,
    selected_without_outcome,
)
from app.services.screening_errors import ScreeningStateError, check_open_error, hidden_by_check
from app.services.screening_outcome import is_kept
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_settings import screening_roles

#: The check counts up to this many kept records, and needs as many to have a result.
KEPT = 10
#: The AI is let decide only while it would go through at least so many. The figures of an acceptance
#: over one record say what the AI found in it, and over a few on one side too. People answer those.
LEFT = 10
#: How many records of the draw one read gives.
NEXT = 25

_WHY_NOT: dict[CheckWhyNot, str] = {
    "check_open": "A random check is already open.",
    "ai_off": "Turn on the AI match for title and abstract first.",
    "no_full_text": "The random check needs a full-text step.",
    "no_criteria": "Write at least one criterion that the AI may read first.",
    "deciding": "The AI is still deciding the articles of the last check.",
    "not_read": "The AI has not read every article with today's criteria yet.",
    "too_few": f"Fewer than {KEPT} articles are left that a random check may draw.",
}

_WHY_NOT_ACCEPT: dict[AcceptWhyNot, str] = {
    "check_open": "Another random check is open.",
    "ai_off": "Turn on the AI match for title and abstract first.",
    "no_full_text": "The AI decides alone only where people read what it kept at full text.",
    "criteria_changed": "The AI would be asked something else now than in this random check. Put "
    "the earlier criteria and model back, or do a new check.",
    "few_left": f"Fewer than {LEFT} articles of this check are left. People answer them.",
}

Shuffle = Callable[[list[UUID]], None]


def _not_ready(why: str, message: str) -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.SCREENING_AI_CHECK_NOT_READY, message, details={"why": why}
    )


async def owned_ai_check(db: AsyncSession, *, project_id: UUID, check_id: UUID) -> ScreeningAiCheck:
    """THE check-in-its-project guard: one 404 for a missing and a foreign check."""
    check = await ScreeningAiOnlyRepository(db).by_id(project_id, check_id)
    if check is None:
        raise NotFoundError("Random check")
    return check


# --- the start -----------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Readiness:
    """Whether a check can start now, and what it would draw from."""

    why_not: CheckWhyNot | None
    pool: tuple[PhaseText, ...] | None = None  # none: something else is missing first
    identity: str = ""
    needed: int = 0


async def _readiness(db: AsyncSession, project_id: UUID) -> _Readiness:
    """THE pool: the records the AI could read that nobody answered, ruled on or was shown a
    result of, nor of a removed copy they stand for, and the AI did not decide alone; without
    extraction or quality data; and added since the last check that asked the AI the same. It
    hashes every text of the phase, so it is never asked while a check is open."""
    only = ScreeningAiOnlyRepository(db)
    if await only.is_open(project_id):
        return _Readiness("check_open")
    policy = await load_policy(db, project_id)
    needed = policy.title_abstract.required
    if not policy.title_abstract.ai_match or needed is None:
        return _Readiness("ai_off")
    if not policy.has_full_text:
        return _Readiness("no_full_text")
    identity = await identity_now(db, project_id, TITLE_ABSTRACT)
    if identity is None:
        return _Readiness("no_criteria")
    if await deciding_now(db, project_id, policy) is not None:
        return _Readiness("deciding")
    repo = ScreeningAiRepository(db)
    records = [r for r in await readable(db, project_id, TITLE_ABSTRACT) if r.has_abstract]
    readings = await repo.stored_readings(project_id, TITLE_ABSTRACT)
    if unread(records, readings, identity, failed_too=False):
        return _Readiness("not_read")
    barred = await only.barred(project_id, identity)
    stand_in = await copies_touched(db, project_id)
    pool = tuple(
        r for r in records if r.assignment_id not in barred and r.article_id not in stand_in
    )
    return _Readiness("too_few" if len(pool) < KEPT else None, pool, identity, needed)


async def start_check(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    shuffle: Shuffle = secrets.SystemRandom().shuffle,
) -> UUID:
    """Draw the order of the whole pool and store it with today's readings; flush only. No
    answer and no AI result is on its way meanwhile: both hold the project row for share."""
    await ProjectRepository(db).lock_for_update(project_id)
    ready = await _readiness(db, project_id)
    if ready.why_not == "check_open":
        raise check_open_error(_WHY_NOT["check_open"])
    if ready.why_not is not None:
        raise _not_ready(ready.why_not, _WHY_NOT[ready.why_not])
    assert ready.pool is not None  # nothing is missing
    texts = {record.assignment_id: record.input_hash for record in ready.pool}
    order = list(texts)
    readings = await readings_of(db, project_id, TITLE_ABSTRACT, order)
    judged_by: dict[UUID, UUID] = {}
    for i in order:
        now = standing(readings.get(i, []), identity=ready.identity, text=texts[i])
        if now.state == "shown" and now.reading is not None:
            judged_by[i] = now.reading.id  # none: it failed, and the AI leaves it to people
    shuffle(order)
    return await ScreeningAiOnlyRepository(db).add_check(
        project_id=project_id,
        phase=TITLE_ABSTRACT,
        identity=ready.identity,
        needed=ready.needed,
        started_by=person_id,
        drawn=[(i, judged_by.get(i)) for i in order],
    )


# --- how far it is ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Run:
    """The unbroken run of a check from its first record: as far as each has an outcome or left
    the review, and no further than the tenth that is kept."""

    counted: tuple[tuple[DrawnRecord, AssignmentSnapshot], ...]
    left: int
    gap: int | None  # the place of the record it stops at; None: it is complete

    @property
    def kept(self) -> int:
        return sum(is_kept(snapshot.state) for _, snapshot in self.counted)


@dataclass(frozen=True, slots=True)
class _Draw:
    """The drawn records still in the review, by their place, and the run over them."""

    there: dict[int, tuple[DrawnRecord, AssignmentSnapshot]]
    run: _Run


async def _draw(db: AsyncSession, check: ScreeningAiCheck) -> _Draw:
    """A record left the review when its article was deleted or moved, is a removed duplicate, or
    was selected elsewhere before it had an outcome. A possible duplicate has not left."""
    records = await ScreeningAiOnlyRepository(db).records(check.id)
    snapshots = await assignment_states(
        db,
        project_id=check.project_id,
        phase=TITLE_ABSTRACT,
        policy=await load_policy(db, check.project_id),
        assignment_ids=[record.assignment_id for record in records],
    )
    selected = await selected_without_outcome(
        db, project_id=check.project_id, phase=TITLE_ABSTRACT, snapshots=snapshots
    )
    there = {
        record.position: (record, snapshot)
        for record in records
        if (snapshot := snapshots.get(record.assignment_id)) is not None
        and snapshot.article_id not in selected
    }
    counted: list[tuple[DrawnRecord, AssignmentSnapshot]] = []
    left = kept = 0
    gap = None
    for place in range(1, check.drawn + 1):
        if kept == KEPT:
            break
        if place not in there:
            left += 1
            continue
        if there[place][1].state.outcome is None:
            gap = place
            break
        counted.append(there[place])
        kept += is_kept(there[place][1].state)
    return _Draw(there, _Run(tuple(counted), left, gap))


@dataclass(frozen=True, slots=True)
class _Mine:
    """What the check asks of one person."""

    next: list[UUID]
    passed: list[UUID]
    others: bool


def _mine(draw: _Draw, person_id: UUID) -> _Mine:
    """``others``: the run stops before the person's last answer at a record that does not wait
    for them. It is the same whether a colleague has not answered it, or did and may still undo."""
    if draw.run.gap is None:
        return _Mine([], [], False)
    mine = {
        place: record.assignment_id
        for place, (record, snapshot) in draw.there.items()
        if may_join(snapshot, person_id)
    }
    last = max((p for p, (_, s) in draw.there.items() if s.seats(person_id)), default=0)
    passed = [i for place, i in mine.items() if place < last]
    return _Mine(list(mine.values())[:NEXT], passed, not passed and draw.run.gap < last)


# --- the read --------------------------------------------------------------------------------


async def check_state(
    db: AsyncSession, *, project_id: UUID, person_id: UUID
) -> ScreeningAiCheckRead:
    """The open check, else the newest, as ``person_id`` may see it."""
    roles = await screening_roles(db, project_id, person_id)
    checks = await ScreeningAiOnlyRepository(db).checks(project_id)
    newest = checks[0] if checks else None
    if newest is None:
        read = ScreeningAiCheckRead(state="none")
    elif newest.ended_at is None:
        read = await _open_read(db, newest, person_id if roles.can_review else None)
    else:
        read = await _ended_read(db, newest, for_manager=roles.can_manage)
    in_force = next((c for c in checks if c.accepted_at and c.stopped_at is None), None)
    if in_force is not None:
        read.in_force = await _accepted(db, in_force)
    if not roles.can_manage:
        return read
    if newest is not None and newest.ended_at is None:
        why: CheckWhyNot | None = "check_open"
        pool: int | None = newest.drawn
    else:
        ready = await _readiness(db, project_id)
        why, pool = ready.why_not, None if ready.pool is None else len(ready.pool)
        read.earlier = [_earlier(check) for check in checks]
    read.can_start, read.why_not, read.pool = why is None, why, pool
    return read


async def _open_read(
    db: AsyncSession, check: ScreeningAiCheck, reviewer_id: UUID | None
) -> ScreeningAiCheckRead:
    draw = await _draw(db, check)
    state: Literal["open", "paused", "ready"] = "open" if draw.run.gap is not None else "ready"
    if check.identity != await identity_now(db, check.project_id, TITLE_ABSTRACT):
        state = "paused"
    mine = _Mine([], [], False) if reviewer_id is None else _mine(draw, reviewer_id)
    return ScreeningAiCheckRead(
        state=state,
        check_id=check.id,
        number=check.number,
        answered=len(draw.run.counted),
        kept=draw.run.kept,
        left_the_review=draw.run.left,
        waits_for_others=mine.others,
        waiting_for_me=mine.passed,
        next=mine.next,
    )


async def _ended_read(
    db: AsyncSession, check: ScreeningAiCheck, *, for_manager: bool
) -> ScreeningAiCheckRead:
    result = result_of(check)
    accepted = await _accepted(db, check)
    can_be = for_manager and result is not None and accepted is None
    return ScreeningAiCheckRead(
        state="closed" if result is None else "result",
        check_id=check.id,
        number=check.number,
        ended_how=cast("CheckEndedHow", check.ended_how),
        answered=check.answered or 0,
        kept=check.kept or 0,
        left_the_review=check.left_review or 0,
        result=result,
        accepted=accepted,
        acceptance=await _acceptance(db, check) if can_be else None,
    )


def result_of(check: ScreeningAiCheck) -> ScreeningAiCheckResult | None:
    """The result of a finished check. One that was given up, or that kept too few, tells
    nothing of the AI."""
    if check.ended_how != "finished":
        return None
    # The CHECK ``result`` of the table: a finished row holds every figure.
    assert check.answered is not None and check.kept is not None and check.dropped is not None
    assert check.placed_before is not None and check.seen_before is not None
    assert check.ended_at is not None
    return ScreeningAiCheckResult(
        answered=check.answered,
        kept=check.kept,
        dropped=check.dropped,
        shown_percent=shown_percent(upper_bound(check.dropped, check.kept)),
        placed_before=check.placed_before,
        seen_before=check.seen_before,
        at=check.ended_at,
    )


def _earlier(check: ScreeningAiCheck) -> ScreeningAiEarlierCheck:
    result = result_of(check)
    assert check.ended_at is not None  # listed only while none is open
    return ScreeningAiEarlierCheck(
        check_id=check.id,
        number=check.number,
        started_at=check.started_at,
        ended_at=check.ended_at,
        ended_how=cast("CheckEndedHow", check.ended_how),
        drawn=check.drawn,
        answered=check.answered or 0,
        kept=check.kept or 0,
        dropped=result.dropped if result else None,
        shown_percent=result.shown_percent if result else None,
    )


# --- the end ---------------------------------------------------------------------------------


async def _to_end(
    db: AsyncSession, project_id: UUID, check_id: UUID, ends: Sequence[CheckEndedHow]
) -> ScreeningAiCheck | None:
    """The open check under the project's lock; ``None`` when it already ended as asked."""
    await ProjectRepository(db).lock_for_update(project_id)
    check = await owned_ai_check(db, project_id=project_id, check_id=check_id)
    if check.ended_at is None:
        return check
    if check.ended_how in ends:
        return None
    raise _not_ready("ended", "This random check has already ended.")


async def finish(db: AsyncSession, *, project_id: UUID, person_id: UUID, check_id: UUID) -> None:
    """End the check with its result, once 10 records are kept or none is left to answer; flush
    only. Asked again it changes nothing."""
    check = await _to_end(db, project_id, check_id, ("finished", "too_few"))
    if check is None:
        return
    if check.identity != await identity_now(db, project_id, TITLE_ABSTRACT):
        raise _not_ready(
            "paused",
            "The AI would be asked something else now, so this random check is paused. Put the "
            "earlier criteria and model back, or give it up.",
        )
    run = (await _draw(db, check)).run
    if run.gap is not None:
        raise _not_ready("waiting", "Some drawn articles still wait for an outcome.")
    ids = [record.assignment_id for record, _ in run.counted]
    rows = await readings_of(db, project_id, TITLE_ABSTRACT, ids)
    dropped_by_ai = {
        reading.id: ai_decision(reading) == "exclude"
        for found in rows.values()
        for reading in found
    }
    judged = []
    dropped = 0
    for record, snapshot in run.counted:
        assert snapshot.state.outcome is not None  # else the run stops at it
        would_drop = record.suggestion_id is not None and dropped_by_ai[record.suggestion_id]
        judged.append((record.assignment_id, snapshot.state.outcome.decision, would_drop))
        dropped += would_drop and is_kept(snapshot.state)
    reached = {record.assignment_id: snapshot.reached_at for record, snapshot in run.counted}
    placed: set[UUID] = set()
    seen: set[UUID] = set()
    for view in await ScreeningAiRepository(db).views(project_id, TITLE_ABSTRACT, ids):
        if view.first_seen_at <= reached[view.assignment_id]:
            (placed if view.what == "order" else seen).add(view.assignment_id)
    await ScreeningAiOnlyRepository(db).end(
        check.id,
        by=person_id,
        how="finished" if run.kept == KEPT else "too_few",
        judged=judged,
        answered=len(judged),
        kept=run.kept,
        left_review=run.left,
        dropped=dropped,
        placed_before=len(placed),
        seen_before=len(seen),
    )


async def give_up(db: AsyncSession, *, project_id: UUID, person_id: UUID, check_id: UUID) -> None:
    """End the check without a result, paused or not; flush only. What the AI would have dropped
    is neither stored nor told."""
    check = await _to_end(db, project_id, check_id, ("given_up",))
    if check is None:
        return
    run = (await _draw(db, check)).run
    await ScreeningAiOnlyRepository(db).end(
        check.id,
        by=person_id,
        how="given_up",
        answered=len(run.counted),
        kept=run.kept,
        left_review=run.left,
    )


async def missed_records(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, check_id: UUID
) -> list[ScreeningAiMissedRead]:
    """The kept records a finished check found the AI would have dropped; the caller commits
    their marks before it replies."""
    await ProjectRepository(db).settings_for_share(project_id)
    check = await owned_ai_check(db, project_id=project_id, check_id=check_id)
    if check.ended_at is None:
        raise hidden_by_check()
    if check.ended_how != "finished":
        raise _not_ready("no_result", "This random check has no result.")
    return await read_missed(db, check, person_id=person_id)


# --- the acceptance --------------------------------------------------------------------------


async def _accepted(db: AsyncSession, check: ScreeningAiCheck) -> ScreeningAiAccepted | None:
    if check.accepted_at is None or check.accepted_by is None:
        return None
    names = await profile_names(db, {check.accepted_by})
    return ScreeningAiAccepted(
        by=names.get(check.accepted_by), at=check.accepted_at, stopped_at=check.stopped_at
    )


async def _why_not_accept(
    db: AsyncSession, check: ScreeningAiCheck, policy: ProjectPolicy
) -> AcceptWhyNot | None:
    if await ScreeningAiOnlyRepository(db).is_open(check.project_id):
        return "check_open"
    if not policy.title_abstract.ai_match:
        return "ai_off"
    if not policy.has_full_text:
        return "no_full_text"
    if check.identity != await identity_now(db, check.project_id, TITLE_ABSTRACT):
        return "criteria_changed"
    return None


async def _offer(
    db: AsyncSession, check: ScreeningAiCheck, policy: ProjectPolicy
) -> Forecast | AcceptWhyNot:
    """What an acceptance would do, or why there can be none now, and then no figure is told."""
    why = await _why_not_accept(db, check, policy)
    if why is not None:
        return why
    forecast = await foresee(db, check, policy)
    if forecast.exclude + forecast.include + forecast.person < LEFT:
        return "few_left"
    return forecast


async def _acceptance(db: AsyncSession, check: ScreeningAiCheck) -> ScreeningAiAcceptance:
    offer = await _offer(db, check, await load_policy(db, check.project_id))
    if isinstance(offer, str):
        return ScreeningAiAcceptance(can_accept=False, why_not=offer)
    return ScreeningAiAcceptance(can_accept=True, why_not=None, **asdict(offer))


async def accept(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    check_id: UUID,
    expected: ScreeningAiExpected,
) -> None:
    """Let the AI decide on the strength of a result, in the name of the person; flush only. The
    caller commits, then kicks the batches. Asked again it changes nothing."""
    await ProjectRepository(db).lock_for_update(project_id)
    check = await owned_ai_check(db, project_id=project_id, check_id=check_id)
    if check.ended_how != "finished":
        raise _not_ready("no_result", "This random check has no result.")
    if check.stopped_at is not None:
        raise _not_ready("stopped", "The AI stopped deciding on the strength of this check.")
    if check.accepted_at is not None:
        return
    policy = await load_policy(db, project_id)
    now = await _offer(db, check, policy)
    if isinstance(now, str):
        raise _not_ready(now, _WHY_NOT_ACCEPT[now])
    if expected != ScreeningAiExpected(
        dropped=check.dropped or 0,
        exclude=now.exclude,
        include=now.include,
        person=now.person,
        affected=now.affected,
    ):
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_CHECK_CHANGED,
            "The figures of this acceptance have changed. Look at the new ones.",
        )
    await ScreeningAiOnlyRepository(db).accept(check.id, by=person_id)
    if policy.title_abstract.current != "ai_only":
        await ScreeningPolicyRepository(db).add(
            project_id=project_id,
            phase=TITLE_ABSTRACT,
            decides="ai_only",
            set_by=person_id,
            ai_match=True,
        )
