"""What Methods says of the random checks and of what the AI decided alone: a recount of rows.

The same for every member. An open check has no figures, and only outcomes are counted.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from typing import cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import RunRow, ScreeningAiRepository
from app.schemas.reporting_methods import MethodsAiCheck, MethodsAiDecisions, MethodsAiLeft
from app.schemas.screening_ai_only import CheckEndedHow
from app.services.ai_start import model_label
from app.services.profile_names import profile_names
from app.services.screening_ai_decisions import decided_alone
from app.services.screening_ai_only import result_of
from app.services.screening_ai_reading import identity_now
from app.services.screening_assignment_states import AssignmentSnapshot
from app.services.screening_outcome import by_people, is_exclude


async def check_facts(
    db: AsyncSession,
    project_id: UUID,
    checks: Sequence[ScreeningAiCheck],
    records: dict[UUID, AssignmentSnapshot],
) -> list[MethodsAiCheck]:
    """Every check of the project, the oldest first, with the figures of its end. An open one
    tells only that it is there. ``records``: the title/abstract states. An answer counts as
    changed later only by an outcome of people that stands: one taken back would tell that a
    record waits again."""
    if not checks:
        return []
    runs = await ScreeningAiRepository(db).runs_of_phase(project_id, TITLE_ABSTRACT)
    asked = {run.identity: run for run in runs}
    names = await profile_names(db, {c.accepted_by for c in checks if c.accepted_by is not None})
    changed: Counter[UUID] = Counter()
    for check_id, record, said in await ScreeningAiOnlyRepository(db).judged(
        [check.id for check in checks]
    ):
        snapshot = records.get(record)  # none: a removed duplicate
        now = snapshot.state.outcome if snapshot and by_people(snapshot.state) else None
        changed[check_id] += now is not None and now.decision != said
    return [
        _check(check, asked[check.identity], names, changed[check.id])
        for check in sorted(checks, key=lambda check: check.number)
    ]


def _check(
    check: ScreeningAiCheck, run: RunRow, names: dict[UUID, str | None], changed: int
) -> MethodsAiCheck:
    result = result_of(check)
    judged = check.ended_how in ("finished", "too_few")
    return MethodsAiCheck(
        number=check.number,
        started_at=check.started_at,
        ended_at=check.ended_at,
        ended_how=cast("CheckEndedHow | None", check.ended_how),
        people=2 if check.needed == 2 else 1,
        model=model_label(run.provider, run.model),
        prompt_version=run.prompt_version,
        drawn=check.drawn,
        answered=check.answered,
        kept=check.kept,
        left_the_review=check.left_review,
        dropped=result.dropped if result else None,
        shown_percent=result.shown_percent if result else None,
        placed_before=check.placed_before,
        seen_before=check.seen_before,
        changed_later=changed if judged else None,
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
