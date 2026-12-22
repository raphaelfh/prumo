"""What a protocol still needs: one list, asked by the page and by the Overview.

The registry (``protocol_fields``) says which fields are needed and how many items
each wants; this module only counts what a protocol holds against that. A pure
rule: nothing here touches the database.
"""

from __future__ import annotations

from collections.abc import Mapping

from app.schemas.protocol import ProtocolFieldValue, ProtocolNeed
from app.services.protocol_fields import PROTOCOL_FIELDS


def _items(value: ProtocolFieldValue) -> int:
    """Non-blank items a value holds: one for a filled text, each non-blank list entry."""
    if isinstance(value, str):
        return int(bool(value.strip()))
    if isinstance(value, list):
        return sum(1 for item in value if item.strip())
    return 0


def protocol_needs(values: Mapping[str, ProtocolFieldValue]) -> list[ProtocolNeed]:
    """Every needed field with whether it is still short, in registry order."""
    return [
        ProtocolNeed(
            key=field.key,
            section=field.section,
            minimum=field.needed,
            missing=_items(values[field.key]) < field.needed,
        )
        for field in PROTOCOL_FIELDS
        if field.needed
    ]
