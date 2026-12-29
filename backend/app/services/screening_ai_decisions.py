"""What the AI decides alone once a manager accepted the result of a random check.

``_judge`` is THE rule of which record it decides, asked by the forecast a manager accepts
(``foresee``) and by the batches that store the decisions (``decide_batch``). It speaks only of
records the check drew that no person touched, by the reading the check pinned to each. A batch
locks as an answer does: the project row for share, the articles, the title/abstract records. It
asks everything again under those locks and handles each record once; it calls no model.

Nothing here changes a row of a person, and a take-back adds rows: no decision is ever deleted.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import get_args
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_only_repository import (
    Deciding,
    DrawnRecord,
    LeftBecause,
    NewDecision,
    ScreeningAiOnlyRepository,
)
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import ScreeningPolicyChange
from app.schemas.screening_ai_only import (
    ScreeningAiDecisionsRead,
    ScreeningAiTakeBack,
)
from app.services.duplicate_read_service import held_copies
from app.services.duplicate_rules import live_record
from app.services.screening_ai_reading import identity_now
from app.services.screening_ai_results import Reading, readings_of
from app.services.screening_ai_rule import ai_decision
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    selected_without_outcome,
)
from app.services.screening_errors import ScreeningStateError
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_policy_service import ScreeningPolicyService

#: How many records one batch handles, under one set of locks.
BATCH = 200
#: Decisions that made no step for so long read as stalled: a kick was lost.
STALLED_AFTER = timedelta(minutes=10)

#: The records the AI leaves that still wait for a person's answer.
WAITS_FOR_PEOPLE: tuple[LeftBecause, ...] = ("rule", "seen", "text", "duplicate", "work")
assert set(WAITS_FOR_PEOPLE) < set(get_args(LeftBecause))


# --- which records it decides ------------------------------------------------------------------


async def copies_touched(db: AsyncSession, project_id: UUID) -> dict[UUID, LeftBecause]:
    """The articles that stand for a removed copy which somebody answered or was shown a result
    of, and which of the two."""
    into = await DuplicateRepository(db).removed_into(project_id=project_id)
    if not into:
        return {}
    found: dict[UUID, LeftBecause] = {}
    for copy, how in (
        await ScreeningAiOnlyRepository(db).touched_among(project_id, list(into))
    ).items():
        kept = live_record(copy, into)
        if kept is not None and found.get(kept) != "answered":
            found[kept] = how
    return found


async def _judge(
    db: AsyncSession, project_id: UUID, records: Sequence[DrawnRecord], *, two_people: bool
) -> dict[UUID, Reading | LeftBecause]:
    """For each record the reading by which the AI decides it, or why it leaves the record.

    ``two_people``: they decide now, so an answer to a record that still waits is not looked at.
    The figures of a forecast would else move with one answer, and tell what the AI found in the
    record before the other person answered. A batch runs only where one answer is enough.
    """
    only = ScreeningAiOnlyRepository(db)
    ids = [record.assignment_id for record in records]
    facts = await only.record_facts(project_id, ids)
    copies = await copies_touched(db, project_id)
    held = await held_copies(db, project_id)
    kept_live = await ScreeningRepository(db).live_among(
        project_id=project_id, article_ids=list(held.values())
    )
    texts = await ScreeningAiRepository(db).input_hashes(project_id, TITLE_ABSTRACT, ids)
    readings = {
        reading.id: reading
        for found in (await readings_of(db, project_id, TITLE_ABSTRACT, ids)).values()
        for reading in found
    }

    def of(record: DrawnRecord) -> Reading | LeftBecause:
        now = facts.get(record.assignment_id)
        if now is None:
            return "gone"
        if now.decided:
            return "decided"
        if now.answered and not two_people:
            return "answered"
        if now.article_id in copies:
            return copies[now.article_id]
        if now.seen:
            return "seen"
        if now.selected:
            return "selected"
        if held.get(now.article_id) in kept_live:
            return "duplicate"
        if now.work:
            return "work"
        if record.suggestion_id is None:
            return "rule"  # the reading failed
        reading = readings[record.suggestion_id]
        if reading.input_hash != texts[record.assignment_id]:
            return "text"
        return "rule" if ai_decision(reading) == "person" else reading

    return {record.assignment_id: of(record) for record in records}


# --- before the acceptance ---------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Forecast:
    """What an acceptance of a check would do now."""

    exclude: int
    include: int
    person: int
    not_covered: int
    stop_waiting: int
    affected: int


async def foresee(db: AsyncSession, check: ScreeningAiCheck, policy: ProjectPolicy) -> Forecast:
    """Counted as the acceptance and its batches would do it. While two people decide no figure
    moves with the answer of one of them, but ``stop_waiting``, which names no side of the AI."""
    project_id = check.project_id
    pool = await ScreeningAiOnlyRepository(db).unhandled(check.id)
    two_people = policy.title_abstract.required == 2
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
    )
    waiting = await _waiting(db, project_id, snapshots)
    open_ = [record for record in pool if record.assignment_id in waiting]
    judged = await _judge(db, project_id, open_, two_people=two_people)
    sides = [ai_decision(j) for j in judged.values() if isinstance(j, Reading)]
    assert policy.full_text.current is not None  # ``why_not_accept`` asks for the step first
    preview = await ScreeningPolicyService(db).preview(
        project_id,
        ScreeningPolicyChange(title_abstract="ai_only", full_text=policy.full_text.current),
    )
    return Forecast(
        exclude=sides.count("exclude"),
        include=sides.count("include"),
        person=len(open_) - len(sides),
        not_covered=len(waiting) - len(open_),
        stop_waiting=preview.title_abstract.stop_waiting,
        affected=preview.affected,
    )


async def _waiting(
    db: AsyncSession, project_id: UUID, snapshots: dict[UUID, AssignmentSnapshot]
) -> set[UUID]:
    """The title/abstract records without an outcome that people are asked about."""
    selected = await selected_without_outcome(
        db, project_id=project_id, phase=TITLE_ABSTRACT, snapshots=snapshots
    )
    return {
        i
        for i, snapshot in snapshots.items()
        if snapshot.state.outcome is None and snapshot.article_id not in selected
    }


# --- the batches -------------------------------------------------------------------------------


async def deciding_now(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy
) -> Deciding | None:
    """The accepted check whose decisions can be made now, if any. Not while the AI would be asked
    something else, nor during a later random check."""
    if policy.title_abstract.current != "ai_only" or not policy.has_full_text:
        return None
    only = ScreeningAiOnlyRepository(db)
    left = await only.deciding(project_id)
    if not left or await only.is_open(project_id):
        return None
    identity = await identity_now(db, project_id, TITLE_ABSTRACT)
    return next((check for check in left if check.identity == identity), None)


async def decide_batch(db: AsyncSession, project_id: UUID) -> bool:
    """Decide the next records, or leave them to people; flush only. ``False``: there is nothing
    to do now, and nothing was handled."""
    await ProjectRepository(db).settings_for_share(project_id)
    check = await deciding_now(db, project_id, await load_policy(db, project_id))
    if check is None:
        return False
    only, screening = ScreeningAiOnlyRepository(db), ScreeningRepository(db)
    ids = [r.assignment_id for r in await only.unhandled(check.check_id, limit=BATCH)]
    await DuplicateRepository(db).lock_articles(
        project_id=project_id,
        article_ids=list(
            (await screening.articles_of(project_id=project_id, assignment_ids=ids)).values()
        ),
    )
    await screening.lock_assignments(ids)
    # Another batch may have handled some while this one waited for the locks.
    records = await only.unhandled(check.check_id, among=ids)
    judged = await _judge(db, project_id, records, two_people=False)
    by = {i: reading for i, reading in judged.items() if isinstance(reading, Reading)}
    words = await ScreeningAiRepository(db).words([reading.id for reading in by.values()])
    await only.store_decisions(
        check.check_id,
        [_decision(i, reading, words[reading.id][0]) for i, reading in by.items()],
    )
    done: defaultdict[LeftBecause | None, list[UUID]] = defaultdict(list)
    for i, found in judged.items():
        done[None if isinstance(found, Reading) else found].append(i)
    for why, handled in done.items():
        await only.handled(check.check_id, handled, why)
    return True


def _decision(
    assignment_id: UUID, reading: Reading, stored: list[dict[str, object]]
) -> NewDecision:
    if ai_decision(reading) == "include":
        return NewDecision(assignment_id, reading.id, "include")
    criterion, quote = reading.grounds(stored)
    return NewDecision(assignment_id, reading.id, "exclude", criterion, quote)


# --- how far it is, and taking it back ----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DecidedAlone:
    """What the accepted checks of a project came to so far."""

    excluded: int
    kept: int
    left: dict[LeftBecause, int]
    not_covered: int

    @property
    def left_to_people(self) -> int:
        return sum(self.left.get(why, 0) for why in WAITS_FOR_PEOPLE)


async def decided_alone(
    db: AsyncSession, project_id: UUID, snapshots: dict[UUID, AssignmentSnapshot]
) -> DecidedAlone:
    only = ScreeningAiOnlyRepository(db)
    by_ai = [s.ai.decision for s in snapshots.values() if s.ai is not None]
    waiting = await _waiting(db, project_id, snapshots)
    return DecidedAlone(
        excluded=by_ai.count("exclude"),
        kept=by_ai.count("include"),
        left=await only.left(project_id),
        not_covered=len(waiting - await only.covered(project_id)),
    )


@dataclass(frozen=True, slots=True)
class _Undoing:
    """The standing decisions a take-back withdraws, and what it says of them."""

    decision_ids: list[UUID]
    says: ScreeningAiTakeBack


async def _undoing(
    db: AsyncSession, project_id: UUID, snapshots: dict[UUID, AssignmentSnapshot]
) -> _Undoing:
    """All but those of a record that only the AI decided and whose report has an answer at full
    text: people read it because the AI kept it."""
    rows = await ScreeningAiOnlyRepository(db).decisions(project_id)
    withdrawn = {row.withdraws_id for row in rows}
    standing = {
        row.assignment_id: row.id
        for row in rows
        if row.decision != "withdrawn" and row.id not in withdrawn
    }
    if not standing:
        return _Undoing([], ScreeningAiTakeBack(returned=0, answered=0, read_at_full_text=0))
    screening = ScreeningRepository(db)
    article_of = await screening.articles_of(project_id=project_id, assignment_ids=list(standing))
    read_further = await screening.answered_at_full_text(
        project_id=project_id, article_ids=list(article_of.values())
    )
    taken: list[UUID] = []
    returned = answered = stay = 0
    for i, decision_id in standing.items():
        snapshot = snapshots.get(i)  # none: the record is a removed duplicate
        by_person = snapshot is not None and bool(snapshot.decisions or snapshot.ruling)
        if article_of[i] in read_further and not by_person:
            stay += 1
            continue
        taken.append(decision_id)
        answered += by_person
        returned += snapshot is not None and snapshot.ai is not None
    return _Undoing(
        taken, ScreeningAiTakeBack(returned=returned, answered=answered, read_at_full_text=stay)
    )


async def decisions_state(db: AsyncSession, project_id: UUID) -> ScreeningAiDecisionsRead:
    """For managers: how far the AI is, what it decided, and what a take-back would do."""
    only = ScreeningAiOnlyRepository(db)
    policy = await load_policy(db, project_id)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
    )
    now = await deciding_now(db, project_id, policy)
    # While it pauses, a record that people answered since is not to go any more.
    to_go = (
        now.to_go
        if now is not None
        else len(await only.to_go(project_id) & await _waiting(db, project_id, snapshots))
    )
    made = await decided_alone(db, project_id, snapshots)
    return ScreeningAiDecisionsRead(
        to_go=to_go,
        paused=to_go > 0 and now is None,
        stalled=now is not None and await _stalled(db, now.last_at),
        excluded=made.excluded,
        kept=made.kept,
        left_to_people=made.left_to_people,
        not_covered=made.not_covered,
        take_back=(await _undoing(db, project_id, snapshots)).says,
    )


async def _stalled(db: AsyncSession, last_at: datetime) -> bool:
    return await ScreeningRepository(db).clock() - last_at > STALLED_AFTER


async def take_back(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, expected: ScreeningAiTakeBack
) -> None:
    """Withdraw what the AI decided, stop every accepted check, and let one person decide; flush
    only. Every answer stays, and every row. It may be done during a later random check: a record
    needs one answer before and after."""
    await ProjectRepository(db).lock_for_update(project_id)
    policy = await load_policy(db, project_id)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
    )
    undoing = await _undoing(db, project_id, snapshots)
    if undoing.says != expected:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_CHECK_CHANGED,
            "What this would take back has changed. Look at the new figures.",
        )
    only = ScreeningAiOnlyRepository(db)
    await only.take_back(undoing.decision_ids, by=person_id)
    await only.stop(project_id, why="taken_back")
    if policy.title_abstract.current == "ai_only":
        await ScreeningPolicyRepository(db).add(
            project_id=project_id,
            phase=TITLE_ABSTRACT,
            decides="one_person",
            set_by=person_id,
            ai_match=True,
        )
