"""The line between more and less relevant records, of the AI match.

It comes from the records the team kept: each that the AI read with today's criteria and model
gives its match, and 5% of them may fall below the line. A manager may move it by hand. It
says nothing of a record nobody decided, and there is none while two people decide.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.services.screening_ai_results import check_open
from app.services.screening_assignment_states import assignment_states
from app.services.screening_outcome import is_kept
from app.services.screening_policy import ProjectPolicy

#: Fewer kept records than this give no line of their own.
LINE_FROM = 10
#: How many of the kept records in a hundred may fall below the suggested line.
BELOW_PERCENT = 5


def suggested_line(matches: Sequence[int]) -> int | None:
    """The line the matches of the kept records give; a match at the line is above it."""
    if len(matches) < LINE_FROM:
        return None
    return sorted(matches)[len(matches) * BELOW_PERCENT // 100]


@dataclass(frozen=True, slots=True)
class Line:
    value: int | None
    by_hand: bool
    suggested: int | None
    kept: int
    kept_above: int | None  # None too while so few are kept that it would tell of each


def line_of(kept: Sequence[int], by_hand: int | None) -> Line:
    suggested = suggested_line(kept)
    value = suggested if by_hand is None else by_hand
    above = None
    if value is not None and len(kept) >= LINE_FROM:
        above = sum(match >= value for match in kept)
    return Line(value, by_hand is not None, suggested, len(kept), above)


async def line_now(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy, identity: str | None
) -> Line | None:
    """THE line of title/abstract under today's ``identity``; ``None`` where there can be none:
    the AI is off, two people decide, or a random check is open. It compares no article text."""
    choice = policy.title_abstract
    if not choice.ai_match or choice.current != "one_person" or await check_open(db, project_id):
        return None
    matches = await ScreeningAiRepository(db).kept_candidates(project_id, TITLE_ABSTRACT, identity)
    kept: list[int] = []
    if matches:
        states = await assignment_states(
            db,
            project_id=project_id,
            phase=TITLE_ABSTRACT,
            policy=policy,
            assignment_ids=list(matches),
        )
        kept = [match for i, match in matches.items() if i in states and is_kept(states[i].state)]
    return line_of(kept, await line_by_hand(db, project_id, policy, identity))


async def line_by_hand(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy, identity: str | None
) -> int | None:
    """The line a manager set, while the AI is asked what it was asked then."""
    latest = policy.title_abstract.latest
    if latest is None or latest.line is None:
        return None
    then = await ScreeningAiRepository(db).identity_at(
        project_id, TITLE_ABSTRACT, latest.created_at
    )
    return latest.line if then == identity else None
