"""Who may see the AI's suggestion for a record: THE one visibility predicate.

``visible_suggestion`` is asked by the assignment read, ``decide`` and ``arbitrate``;
the server derives ``ai_visible_at_decision`` from the same answer, so the flag can
never under-report what the caller was shown. Hidden means never returned, to anyone,
even after the outcome: there is no manager bypass.

A manager who can review (every manager can) and has never answered the
record is blinded like a reviewer, which keeps their decisions valid calibration data.
A ruling by someone who never answered the record is therefore stored hidden; one by
someone who did (a seated manager too) is flagged like their answers.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import ScreeningAssignmentRef
from app.schemas.screening_ai import (
    RunPrompt,
    ScreeningAiCriterionRead,
    ScreeningAiEngineRead,
    ScreeningAiSuggestionRead,
)
from app.services.screening_errors import ScreeningStateError
from app.services.screening_settings import ScreeningRoles, ai_visible_of


@dataclass(frozen=True, slots=True)
class Caller:
    """Who asks: ``seated`` is having ever answered this assignment, a withdrawn answer
    included, so what was seen before an undo still marks the next answer."""

    user_id: UUID
    is_manager: bool
    can_review: bool
    seated: bool

    @classmethod
    def of(cls, user_id: UUID, roles: ScreeningRoles, *, seated: bool) -> Caller:
        return cls(
            user_id=user_id, is_manager=roles.can_manage, can_review=roles.can_review, seated=seated
        )


async def visible_suggestion(
    db: AsyncSession, *, assignment: ScreeningAssignmentRef, caller: Caller
) -> ScreeningAiSuggestionRead | None:
    """THE predicate: the current ``ok`` suggestion iff the assignment is title/abstract,
    ``ai_visible`` is on, and the caller is not a blinded manager."""
    if assignment.phase != TITLE_ABSTRACT:
        return None
    if caller.is_manager and caller.can_review and not caller.seated:
        return None
    repo = ScreeningAiRepository(db)
    if not ai_visible_of(await repo.project_settings(assignment.project_id)):
        return None
    found = await repo.current_suggestion(
        project_id=assignment.project_id, assignment_id=assignment.id
    )
    if found is None:
        return None
    row, run = found
    prompt = RunPrompt.model_validate(run.prompt)
    snapshot = {c.n: c for c in prompt.criteria}
    return ScreeningAiSuggestionRead(
        id=row.id,
        suggestion=row.suggestion,  # type: ignore[arg-type]  # CHECK-constrained text, set when ok
        confidence=row.confidence or 0.0,
        reason=row.reason or "",
        created_at=row.created_at,
        engine=ScreeningAiEngineRead(provider=run.engine["provider"], model=run.engine["model"]),
        prompt_version=prompt.version,
        criteria=[
            ScreeningAiCriterionRead(
                n=c["n"],
                kind=snapshot[c["n"]].kind,
                text=snapshot[c["n"]].text,
                verdict=c["verdict"],
                quote=c["quote"],
                quote_verified=c["quote_verified"],
            )
            for c in (row.criteria or [])
            if c["n"] in snapshot
        ],
    )


async def suggestion_to_record(
    db: AsyncSession,
    *,
    assignment: ScreeningAssignmentRef,
    caller: Caller,
    claimed_id: UUID | None,
) -> UUID | None:
    """The suggestion id a decision or ruling stores: the one the caller may see, else ``None``.

    ``claimed_id`` is only a staleness check: any id other than the visible one (or any id
    while nothing is visible) is refused. ``ai_visible_at_decision`` is ``result is not None``.
    """
    visible = await visible_suggestion(db, assignment=assignment, caller=caller)
    if claimed_id is not None and (visible is None or claimed_id != visible.id):
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_SUGGESTION_STALE,
            "The AI suggestion changed or is no longer shown. Reload the record.",
        )
    return None if visible is None else visible.id
