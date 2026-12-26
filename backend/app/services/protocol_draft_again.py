"""Whether an idea draft may be drawn again, which text of the protocol is still its own, and
what the redraw then writes.

The one answer to "is another question offered": everything that relies on it asks
``again_basis``. A field's text is *idea text* when the version that last wrote it is one
an idea draft wrote and nothing changed it since. Reads only, and checks no membership:
the caller has passed the gate. The question is the author's: it is compared, never logged.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.protocol_draft_repository import IdeaDraft, ProtocolDraftRepository
from app.schemas.protocol import ProtocolFieldValue
from app.services.protocol_draft_fields import drafted_fields
from app.services.protocol_fields import canonical_value, field_values
from app.services.protocol_history import changed_since, field_is_empty, last_writes
from app.services.protocol_marks import is_final
from app.services.protocol_page_service import LiveState, live_state
from app.services.screening_policy import screening_began_at

#: Why it is not offered. Each is also the code of the refusal a client reads.
RefusedAgain = Literal["DRAFTED_AGAIN", "QUESTION_CHANGED", "SCREENING_BEGUN", "PROTOCOL_FINAL"]
_QUESTION = "protocol_metadata.review_question"


@dataclass(frozen=True, slots=True)
class Basis:
    draft: IdeaDraft
    state: LiveState
    idea_fields: frozenset[str]  # every field whose text is idea text now


@dataclass(frozen=True, slots=True)
class Redraw:
    edits: dict[str, ProtocolFieldValue]  # to write, cleared fields included; empty: write nothing
    filled: list[str]  # fields the reply gave a value for, changed or not; empty with no edits
    kept: list[str]


def redraw(
    basis: Basis,
    values: Mapping[str, ProtocolFieldValue],
    empty: Mapping[str, ProtocolFieldValue],
    *,
    replied: Collection[str],
    seen_version: int,
) -> Redraw:
    """What a redraw does to the protocol of ``basis``.

    ``values``: what the draft is to say. ``empty``: today's answer for the fields still
    empty (``_still_empty``). ``replied``: the fields the reply itself gave a value for.
    Only idea text that no version after ``seen_version`` changed is replaced, and emptied
    where ``values`` has nothing for it. ``kept``: what a person wrote and still stands.
    """
    state = basis.state
    current = field_values(state.snapshot)
    fillable = drafted_fields("idea")
    meanwhile = changed_since(state.history, seen_version)
    replaceable = {field.key for field in fillable} & basis.idea_fields - meanwhile
    edits: dict[str, ProtocolFieldValue] = {}
    # A reply with nothing to put in place of the old text empties none of it.
    if replaceable.intersection(replied):
        edits = dict(empty)
        for key in replaceable:
            value = values[key] if key in values else canonical_value(key, None)
            if value != current[key]:
                edits[key] = value
    filled = [
        field.key
        for field in fillable
        if edits and (field.key in empty or (field.key in replaceable and field.key in values))
    ]
    # A person's field is written only while it is empty, so none of ``edits`` is named.
    writers = last_writes(state.history)
    kept = [
        field.key
        for field in fillable
        if field.key in writers
        and writers[field.key].origin == "edit"
        and field.key not in state.stale
        and not field_is_empty(field, current[field.key], was_set=True)
    ]
    return Redraw(edits, filled, kept)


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
    if await is_final(db, project_id):
        return "PROTOCOL_FINAL"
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
