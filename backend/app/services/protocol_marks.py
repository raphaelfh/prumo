"""Where a protocol's marks stand, and what changed since the marked text.

The rule and its reads. The page, the facts and "try another question" ask here, so
this module imports none of them. It checks no membership: the caller has passed the gate.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.services.protocol_fields import PROTOCOL_FIELDS, changed_keys
from app.services.protocol_version_service import owned_protocol_version

#: Changes to these are never counted: the registration details and the AI switch.
_UNCOUNTED = frozenset(
    field.key
    for field in PROTOCOL_FIELDS
    if field.section == "registration" or field.kind == "switch"
)


@dataclass(frozen=True, slots=True)
class Standing:
    last: ProtocolMark | None  # the newest mark of any kind
    final: ProtocolMark | None  # the mark in force; None when never marked or withdrawn
    amendment: int | None  # 1 for the first amendment; None for the first mark
    marked: Mapping[str, Any] | None  # the snapshot of ``final.version``


def standing_of(marks: Sequence[ProtocolMark], marked: Mapping[str, Any] | None) -> Standing:
    """``marks`` oldest first; ``marked`` is the text of the mark in force, if there is one."""
    last = marks[-1] if marks else None
    if last is None or last.kind == "withdrawn":
        return Standing(last, None, None, None)
    amendment = None
    if last.kind == "amendment":
        amendment = last.number - max(mark.number for mark in marks if mark.kind == "final")
    return Standing(last, last, amendment, marked)


async def standing(db: AsyncSession, project_id: UUID) -> Standing:
    result = standing_of(await ProtocolMarkRepository(db).marks(project_id), None)
    if result.final is None:
        return result
    version = await owned_protocol_version(db, project_id=project_id, number=result.final.version)
    return replace(result, marked=version.snapshot)


def changes_since(marked: Mapping[str, Any], live: Mapping[str, Any]) -> list[str]:
    """The fields that count whose text differs from the marked one, in registry order."""
    return [key for key in changed_keys(marked, live) if key not in _UNCOUNTED]
