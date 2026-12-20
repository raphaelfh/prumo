"""Who may see the AI's suggestion for a record: THE one visibility predicate.

``visible_suggestion`` is asked by the assignment read, ``decide`` and ``arbitrate``;
the server derives ``ai_visible_at_decision`` from the same answer, so the flag can
never under-report what the caller was shown. Hidden means never returned, to anyone,
even after the outcome: there is no manager bypass.

A manager who can review (every manager can) and has no decision of their own on the
record is blinded like a reviewer, which keeps their decisions valid calibration data.
A manager-arbitrator is never seated, so a ruling of theirs is stored hidden.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.screening import ScreeningAssignmentRef
from app.schemas.screening_ai import (
    RunPrompt,
    ScreeningAiCriterionRead,
    ScreeningAiEngineRead,
    ScreeningAiSuggestionRead,
)
from app.services.screening_settings import ai_visible_of


@dataclass(frozen=True, slots=True)
class Caller:
    """Who asks: ``seated`` is a current decision of theirs on this assignment."""

    user_id: UUID
    is_manager: bool
    can_review: bool
    seated: bool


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
