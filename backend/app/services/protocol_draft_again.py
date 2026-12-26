"""Whether an idea draft may be drawn again, and which text of the protocol is still its own.

The one answer to "is another question offered": everything that relies on it asks
``again_basis``. A field's text is *idea text* when the version that last wrote it is one
an idea draft wrote and nothing changed it since. Reads only, and checks no membership:
the caller has passed the gate. The question is the author's: it is compared, never logged.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.protocol_draft_repository import IdeaDraft, ProtocolDraftRepository
from app.services.protocol_fields import field_values
from app.services.protocol_history import last_writes
from app.services.protocol_page_service import LiveState, live_state
from app.services.screening_policy import screening_began_at

#: Why it is not offered. Each is also the code of the refusal a client reads.
RefusedAgain = Literal["DRAFTED_AGAIN", "QUESTION_CHANGED", "SCREENING_BEGUN"]
_QUESTION = "protocol_metadata.review_question"


@dataclass(frozen=True, slots=True)
class Basis:
    draft: IdeaDraft
    state: LiveState
    idea_fields: frozenset[str]  # every field whose text is idea text now


async def again_basis(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, draft_id: UUID | None
) -> Basis | RefusedAgain:
    """What ``user_id`` may draw again from, or why not; cheap checks first.

    ``draft_id``: the draft the caller named; None, in the state read, takes the last one.
    It is only compared, never looked up, so a missing, foreign and older id are one answer.
    """
    drafts = await ProtocolDraftRepository(db).idea_drafts(project_id)
    if not drafts or drafts[0].created_by != user_id or draft_id not in (None, drafts[0].id):
        return "DRAFTED_AGAIN"
    if await screening_began_at(db, project_id) is not None:
        return "SCREENING_BEGUN"
    last = drafts[0]
    state = await live_state(db, project_id)
    written = {draft.version for draft in drafts}
    idea_fields = frozenset(
        key
        for key, version in last_writes(state.history).items()
        if version.number in written and key not in state.stale
    )
    # Its own proposal too: a restore can bring back the question of an older idea.
    if _QUESTION not in idea_fields or field_values(state.snapshot)[_QUESTION] != last.question:
        return "QUESTION_CHANGED"
    return Basis(draft=last, state=state, idea_fields=idea_fields)
