"""What Methods says of the random checks and of what the AI decided alone: a recount of rows.

The same for every member. An open check is not told of, and only outcomes are counted.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import RunRow, ScreeningAiRepository
from app.schemas.reporting_methods import MethodsAiCheck, MethodsAiDecisions, MethodsAiLeft
from app.services.ai_start import model_label
from app.services.profile_names import profile_names
from app.services.screening_ai_decisions import decided_alone
from app.services.screening_ai_only import ended_check
from app.services.screening_ai_reading import identity_now
from app.services.screening_assignment_states import AssignmentSnapshot
from app.services.screening_outcome import by_people, is_exclude


async def check_facts(
    db: AsyncSession,
    project_id: UUID,
    checks: Sequence[ScreeningAiCheck],
    records: dict[UUID, AssignmentSnapshot],
) -> list[MethodsAiCheck]:
    """``checks``: every one of the project; ``records``: its title/abstract states."""
    ended = sorted((c for c in checks if c.ended_at is not None), key=lambda c: c.number)
    if not ended:
        return []
    asked = {
        run.identity: run
        for run in await ScreeningAiRepository(db).runs_of_phase(project_id, TITLE_ABSTRACT)
    }
    names = await profile_names(db, {c.accepted_by for c in ended if c.accepted_by is not None})
    changed: Counter[UUID] = Counter()
    for check_id, record, was in await ScreeningAiOnlyRepository(db).judged([c.id for c in ended]):
        snapshot = records.get(record)  # none: a removed duplicate
        now = snapshot.state.outcome if snapshot and by_people(snapshot.state) else None
        changed[check_id] += now is not None and now.decision != was
    return [_check(c, asked.get(c.identity), names, changed[c.id]) for c in ended]


def _check(
    check: ScreeningAiCheck, run: RunRow | None, names: dict[UUID, str | None], changed: int
) -> MethodsAiCheck:
    told = ended_check(check)
    return MethodsAiCheck(
        number=told.number,
        started_at=told.started_at,
        ended_at=told.ended_at,
        ended_how=told.ended_how,
        model=model_label(run.provider, run.model) if run else None,
        prompt_version=run.prompt_version if run else None,
        people=check.needed,
        drawn=told.drawn,
        answered=told.answered,
        kept=told.kept,
        dropped=told.dropped,
        shown_percent=told.shown_percent,
        placed_before=check.placed_before if told.dropped is not None else None,
        seen_before=check.seen_before if told.dropped is not None else None,
        changed_later=changed,
        accepted_by=names.get(check.accepted_by) if check.accepted_by else None,
        accepted_at=check.accepted_at,
        stopped_at=check.stopped_at,
    )


async def decision_facts(
    db: AsyncSession, project_id: UUID, records: dict[UUID, AssignmentSnapshot]
) -> MethodsAiDecisions | None:
    only = ScreeningAiOnlyRepository(db)
    checks = {c.id: c for c in await only.checks(project_id) if c.accepted_at is not None}
    if not checks:
        return None
    rows = await only.decisions(project_id)
    withdrawn = {row.withdraws_id for row in rows if row.withdraws_id is not None}
    identity = await identity_now(db, project_id, TITLE_ABSTRACT)
    counted: Counter[str] = Counter(taken_back=len(withdrawn))
    for row in rows:
        snapshot = records.get(row.assignment_id)
        if row.decision == "withdrawn" or row.id in withdrawn or snapshot is None:
            continue
        if snapshot.ai is not None:
            counted["earlier_criteria"] += checks[row.check_id].identity != identity
        elif by_people(snapshot.state):
            same = is_exclude(snapshot.state) == (row.decision == "exclude")
            counted["confirmed" if same else "changed"] += 1
    made = await decided_alone(db, project_id, records)
    return MethodsAiDecisions(
        excluded=made.excluded,
        kept=made.kept,
        left_to_people=MethodsAiLeft(
            rule=made.left.get("rule", 0),
            seen=made.left.get("seen", 0),
            text=made.left.get("text", 0),
            duplicate=made.left.get("duplicate", 0),
            work=made.left.get("work", 0),
        ),
        changed=counted["changed"],
        confirmed=counted["confirmed"],
        taken_back=counted["taken_back"],
        earlier_criteria=counted["earlier_criteria"],
        not_covered=made.not_covered,
    )
