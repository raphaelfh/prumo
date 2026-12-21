"""Registration completeness: which PROSPERO submission fields a protocol leaves empty.

Kept apart from ``project_protocol`` (which owns the revision bump): this is a read-only
rule the Overview counts. The list is ours to edit; ``ProtocolMetadata`` has ~35 fields.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

REGISTRATION_FIELDS: tuple[str, ...] = (
    "review_question",
    "databases",
    "screening_plan",
    "data_extraction_plan",
    "data_synthesis_strategy",
    "start_date",
    "named_contact",
    "named_contact_email",
    "organisational_affiliation",
    "funding",
    "conflicts_of_interest",
    "country",
)


def _is_blank(value: object) -> bool:
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, list):
        return not any(isinstance(item, str) and item.strip() for item in value)
    return not value


def missing_registration_fields(metadata: Mapping[str, Any] | None) -> int:
    """How many of :data:`REGISTRATION_FIELDS` the protocol metadata leaves empty."""
    values = metadata or {}
    return sum(1 for key in REGISTRATION_FIELDS if _is_blank(values.get(key)))
