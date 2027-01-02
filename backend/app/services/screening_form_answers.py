"""Whom it is told that an included article has answers in data extraction or quality assessment.

Only to who can take the article out of the included ones now, because it tells that somebody began
its form: on its row, by an answer or a ruling; of Undo, for the one answer it takes back. Never
whose the answers are, or what they say.
"""

from __future__ import annotations

from collections.abc import Collection
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.duplicate_repository import DuplicateRepository
from app.schemas.screening import ScreeningPhase
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    may_redecide,
    may_rule,
)
from app.services.screening_outcome import is_include
from app.services.screening_policy import ProjectPolicy
from app.services.screening_settings import ScreeningRoles


async def taken_out_by_an_answer(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    viewer_id: UUID,
    roles: ScreeningRoles,
    snapshots: Collection[AssignmentSnapshot],
) -> set[UUID]:
    """The articles with form answers that ``viewer_id`` can take out with another answer or a
    ruling. Not with Undo: it takes back their newest answer, which a record does not tell."""
    asks = roles.can_review and policy.configured and phase == policy.gives_included
    return await DuplicateRepository(db).with_form_answers(
        project_id=project_id,
        article_ids=[
            snap.article_id
            for snap in snapshots
            if asks
            and is_include(snap.state)
            and (
                may_redecide(snap, policy.phase(phase), viewer_id)
                or may_rule(
                    snap, phase, seated=snap.seats(viewer_id), is_arbitrator=roles.can_arbitrate
                )
            )
        ],
    )


async def taken_out_by_undo(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    snapshot: AssignmentSnapshot,
    decision_id: UUID,
) -> bool:
    """Whether the article has form answers and leaves the included ones once that answer, which
    its author can take back, is gone."""
    if phase != policy.gives_included or not is_include(snapshot.state):
        return False
    left = await assignment_states(
        db,
        project_id=project_id,
        phase=phase,
        policy=policy,
        assignment_ids=[snapshot.assignment_id],
        without_answer=decision_id,
    )
    if any(is_include(after.state) for after in left.values()):
        return False
    return bool(
        await DuplicateRepository(db).with_form_answers(
            project_id=project_id, article_ids=[snapshot.article_id]
        )
    )
