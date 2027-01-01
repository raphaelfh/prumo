"""The list by match of "One person, AI first", for one person.

It is asked for by itself and never comes with the records: it hashes every text of the phase.
Of each record it places it flushes the mark ``order``: the match gave the record its place and
nothing of it was shown, so it is no result seen. The caller commits before it replies. What a
person's own sorting stored is neither read nor changed.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import ScreeningAiOrderRead
from app.services.screening_ai_line import line_now
from app.services.screening_ai_reading import identity_now, refuse_phase
from app.services.screening_ai_results import check_open, may_see, readings_of, standing
from app.services.screening_assignment_states import assignment_states
from app.services.screening_errors import ScreeningStateError, hidden_by_check
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_settings import screening_roles


async def _under_ai_first(db: AsyncSession, project_id: UUID) -> ProjectPolicy:
    policy = await load_policy(db, project_id)
    if not policy.title_abstract.ai_first:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOT_IN_PHASE,
            "Articles come by AI match only under AI first.",
        )
    if await check_open(db, project_id):
        raise hidden_by_check()
    return policy


async def read_order(
    db: AsyncSession, *, project_id: UUID, phase: ScreeningPhase, person_id: UUID
) -> ScreeningAiOrderRead:
    """Every live record of the phase once: by today's match from high to low, cut by the line,
    a tie as the queue has it, then the rest as the queue has it. A record the person may not
    see a result of is among the rest, like one that is not read."""
    refuse_phase(phase)
    policy = await _under_ai_first(db, project_id)
    repo = ScreeningAiRepository(db)
    roles = await screening_roles(db, project_id, person_id)
    snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
    visible = [
        i
        for i, snapshot in snapshots.items()
        # Under AI first it does not matter who answered.
        if may_see(
            snapshot, policy.title_abstract, roles, person_id, checking=False, answered=False
        )
    ]
    identity = await identity_now(db, project_id, phase)
    readings = await readings_of(db, project_id, phase, visible)
    placed: list[tuple[int, UUID, UUID]] = []
    rest: list[UUID] = []
    for record in await repo.phase_texts(project_id, phase):
        i = record.assignment_id
        now = standing(readings.get(i, []), identity=identity, text=record.input_hash)
        if now.state == "shown" and now.reading is not None and now.reading.match is not None:
            placed.append((now.reading.match, i, now.reading.id))
        else:
            rest.append(i)
    placed.sort(key=lambda p: -p[0])  # stable: a tie stays in the order of the queue
    line = await line_now(db, project_id, policy, identity)
    cut = line.value if line else None
    # Still? All of this takes seconds in a large project, so its row is held only from here.
    await ProjectRepository(db).settings_for_share(project_id)
    await _under_ai_first(db, project_id)
    await repo.store_views(
        person_id=person_id, what="order", shown=[(i, reading) for _, i, reading in placed]
    )
    return ScreeningAiOrderRead(
        line=cut,
        above=[i for match, i, _ in placed if cut is None or match >= cut],
        below=[i for match, i, _ in placed if cut is not None and match < cut],
        not_scored=rest,
    )
