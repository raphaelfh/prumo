"""What a protocol still needs: one list, asked by the page and by the Overview.

The registry (``protocol_fields``) says which fields are needed and how many items
each wants; this module drops those the review type does without and counts what a
protocol holds against the rest. A field that still holds a blank of a starting text is
short too, needed or not. A pure rule: nothing here touches the database.
"""

from __future__ import annotations

from collections.abc import Mapping

from app.schemas.project_protocol import PicotsSlotKey
from app.schemas.protocol import ProtocolFieldValue, ProtocolNeed
from app.services.protocol_blanks import holds_blank
from app.services.protocol_fields import PROTOCOL_FIELDS

#: The needed fields a review type does without. A type not listed needs them all.
_NOT_NEEDED_BY_TYPE: Mapping[str, frozenset[str]] = {
    "scoping": frozenset({"picots.outcomes.description", "protocol_metadata.rob_plan"}),
}


#: The PICOTS slots a review type keeps behind "More details". A type not listed keeps none.
_WAITING_BY_TYPE: Mapping[str, tuple[PicotsSlotKey, ...]] = {
    "scoping": ("comparator_models", "outcomes", "timing"),
}


def waiting_slots(review_type: str | None) -> list[PicotsSlotKey]:
    return list(_WAITING_BY_TYPE.get(review_type or "", ()))


def _items(value: ProtocolFieldValue) -> int:
    """Non-blank items a value holds: one for a filled text, each non-blank list entry."""
    if isinstance(value, str):
        return int(bool(value.strip()))
    if isinstance(value, list):
        return sum(1 for item in value if item.strip())
    return 0


def protocol_needs(
    values: Mapping[str, ProtocolFieldValue], *, type_chosen: bool
) -> list[ProtocolNeed]:
    """Every needed field with whether it is still short, in registry order, and any other
    field with a blank to fill (its ``minimum`` is 0).

    ``type_chosen`` says whether somebody chose the review type: a new project starts
    with a value nobody picked, so the type is missing by that, not by its content.
    """
    not_needed = _NOT_NEEDED_BY_TYPE.get(str(values["review_type"]), frozenset())
    return [
        ProtocolNeed(
            key=field.key,
            section=field.section,
            minimum=minimum,
            missing=not type_chosen
            if field.key == "review_type"
            else holds_blank(values[field.key]) or _items(values[field.key]) < minimum,
        )
        for field in PROTOCOL_FIELDS
        for minimum in (0 if field.key in not_needed else field.needed,)
        if minimum or holds_blank(values[field.key])
    ]
