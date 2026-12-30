"""Records the team excluded though the AI found nothing that speaks against them.

A record is listed while its outcome is Exclude, nobody answered its full text, and nobody
behind the outcome had seen a result of the AI before answering. One reading says nothing speaks
against it: the newest at the time of the answer, or a later one. A verdict against that lost its
quote counts as against. A newer reading never clears it; an answer or a ruling given after
seeing it does, the same one too.

It is listed for one who may see the result and can act, with the door that takes their
answer. The door opens only once the person was shown it here, so no refusal and no reply of
``decide`` or ``arbitrate`` tells anybody else that a record is listed.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.repositories.screening_ai_repository import ScreeningAiRepository, ViewRow
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.screening_ai import (
    SettleByAnswer,
    SettleByRuling,
)
from app.services.screening_ai_results import Reading, check_open, may_see, readings_of
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    may_redecide,
)
from app.services.screening_outcome import by_people, is_exclude
from app.services.screening_policy import PhasePolicy, ProjectPolicy
from app.services.screening_settings import ScreeningRoles, screening_roles


@dataclass(frozen=True, slots=True)
class Difference:
    """Why a record is listed for a person, and how they settle it."""

    reading: Reading
    settle: SettleByAnswer | SettleByRuling


def had_seen(views: Iterable[ViewRow], person_id: UUID, before: datetime) -> bool:
    """THE "after seeing the AI" test, over the marks of one record: whether the person was
    shown any result of it by then. A place in the order of AI first shows none."""
    return any(
        v.person_id == person_id and v.what != "order" and v.first_seen_at <= before for v in views
    )


def speaking_against_the_exclusion(
    snapshot: AssignmentSnapshot, readings: Sequence[Reading], views: Sequence[ViewRow]
) -> Reading | None:
    """The newest reading for which the excluded record is listed, if it is."""
    if not (is_exclude(snapshot.state) and by_people(snapshot.state)):
        return None
    if snapshot.ruling is not None:
        behind = [(snapshot.ruling.decided_by, snapshot.ruling.created_at)]
    else:
        behind = [
            (d.reviewer_id, d.created_at) for d in snapshot.decisions if d.decision == "exclude"
        ]
    if any(had_seen(views, person_id, at) for person_id, at in behind):
        return None
    answered_at = max(at for _, at in behind)
    read = [r for r in readings if r.outcome == "read"]
    before = [r for r in read if r.at <= answered_at]
    asked = [*before[-1:], *(r for r in read if r.at > answered_at)]
    return next((r for r in reversed(asked) if r.nothing_against), None)


def _settle(
    snapshot: AssignmentSnapshot, choice: PhasePolicy, roles: ScreeningRoles, person_id: UUID
) -> SettleByAnswer | SettleByRuling | None:
    """The door for the person: their own answer again, else a ruling; ``None``: neither."""
    if may_redecide(snapshot, choice, person_id):
        (mine,) = snapshot.decisions
        return SettleByAnswer(by="answer", confirms_decision_id=mine.id)
    if snapshot.seats(person_id) or roles.can_arbitrate:
        ruling = snapshot.ruling
        return SettleByRuling(by="ruling", seen_ruling_id=ruling.id if ruling else None)
    return None


async def differences_for(
    db: AsyncSession,
    *,
    project_id: UUID,
    policy: ProjectPolicy,
    person_id: UUID,
    snapshots: Mapping[UUID, AssignmentSnapshot],
) -> dict[UUID, Difference]:
    """Those of the title/abstract records that are listed for the person."""
    choice = policy.title_abstract
    excluded = [i for i, s in snapshots.items() if is_exclude(s.state) and by_people(s.state)]
    if not choice.ai_match or not excluded:
        return {}
    checking = await check_open(db, project_id)
    roles = await screening_roles(db, project_id, person_id)
    screening = ScreeningRepository(db)
    answered = await screening.ever_answered(
        project_id=project_id, reviewer_id=person_id, assignment_ids=excluded
    )
    doors = {}
    for i in excluded:
        if not may_see(
            snapshots[i], choice, roles, person_id, checking=checking, answered=i in answered
        ):
            continue
        if (door := _settle(snapshots[i], choice, roles, person_id)) is not None:
            doors[i] = door
    if not doors:
        return {}
    further = await screening.answered_at_full_text(
        project_id=project_id, article_ids=[snapshots[i].article_id for i in doors]
    )
    ids = [i for i in doors if snapshots[i].article_id not in further]
    readings = await readings_of(db, project_id, TITLE_ABSTRACT, ids)
    views: dict[UUID, list[ViewRow]] = {i: [] for i in ids}
    for view in await ScreeningAiRepository(db).views(project_id, TITLE_ABSTRACT, ids):
        views[view.assignment_id].append(view)
    return {
        i: Difference(reading, doors[i])
        for i in ids
        if (reading := speaking_against_the_exclusion(snapshots[i], readings.get(i, []), views[i]))
        is not None
    }


async def show_differences(
    db: AsyncSession, person_id: UUID, listed: Mapping[UUID, Difference]
) -> None:
    """Flush the marks of what is listed; the caller commits before it replies."""
    await ScreeningAiRepository(db).store_views(
        person_id=person_id,
        what="second_look",
        shown=[(i, difference.reading.id) for i, difference in listed.items()],
    )


async def shown_difference(
    db: AsyncSession,
    *,
    project_id: UUID,
    policy: ProjectPolicy,
    person_id: UUID,
    snapshot: AssignmentSnapshot,
) -> SettleByAnswer | SettleByRuling | None:
    """The door of a listed record the person was shown in Second look, else ``None``."""
    i = snapshot.assignment_id
    views = await ScreeningAiRepository(db).views(project_id, TITLE_ABSTRACT, [i])
    if not any(v.person_id == person_id and v.what == "second_look" for v in views):
        return None
    listed = await differences_for(
        db, project_id=project_id, policy=policy, person_id=person_id, snapshots={i: snapshot}
    )
    return listed[i].settle if i in listed else None
