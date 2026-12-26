"""Where a protocol's marks stand, and what changed since the marked text.

The rule and its reads. The page, the facts, the versions list and "try another question"
ask here, so this module imports none of them. It checks no membership: the caller has passed
the gate.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.protocol_mark import ProtocolMark
from app.models.protocol_version import ProtocolVersion
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.schemas.protocol import ProtocolVersionPage
from app.schemas.protocol_mark import ProtocolMarkKind, ProtocolMarkRead
from app.services.profile_names import profile_names
from app.services.protocol_fields import PROTOCOL_FIELDS, changed_keys
from app.services.protocol_version_service import list_versions, owned_protocol_version

#: Changes to these are never counted: the registration details and the AI switch.
_UNCOUNTED = frozenset(
    field.key
    for field in PROTOCOL_FIELDS
    if field.section == "registration" or field.kind == "switch"
)


def _amendment_numbers(marks: Sequence[ProtocolMark]) -> dict[int, int]:
    """By mark number: an amendment counts from the last ``final`` before it."""
    final, numbers = 0, {}
    for mark in marks:
        if mark.kind == "final":
            final = mark.number
        elif mark.kind == "amendment":
            numbers[mark.number] = mark.number - final
    return numbers


@dataclass(frozen=True, slots=True)
class Standing:
    last: ProtocolMark | None  # the newest mark of any kind
    final: ProtocolMark | None  # the mark in force; None when never marked or withdrawn
    amendment: int | None  # 1 for the first amendment; None for the first mark
    marked: Mapping[str, Any] | None  # the snapshot of ``final.version``
    row: ProtocolVersion | None = None  # that version as ``standing`` read it


def standing_of(marks: Sequence[ProtocolMark], marked: Mapping[str, Any] | None) -> Standing:
    """``marks`` oldest first; ``marked`` is the text of the mark in force, if there is one."""
    last = marks[-1] if marks else None
    if last is None or last.kind == "withdrawn":
        return Standing(last, None, None, None)
    return Standing(last, last, _amendment_numbers(marks).get(last.number), marked)


async def standing(db: AsyncSession, project_id: UUID) -> Standing:
    result = standing_of(await ProtocolMarkRepository(db).marks(project_id), None)
    if result.final is None:
        return result
    version = await owned_protocol_version(db, project_id=project_id, number=result.final.version)
    return replace(result, marked=version.snapshot, row=version)


async def is_final(db: AsyncSession, project_id: UUID) -> bool:
    """Whether a mark is in force now. It reads the marks only, never the marked text."""
    return standing_of(await ProtocolMarkRepository(db).marks(project_id), None).final is not None


def changes_since(marked: Mapping[str, Any], live: Mapping[str, Any]) -> list[str]:
    """The fields that count whose text differs from the marked one, in registry order."""
    return [key for key in changed_keys(marked, live) if key not in _UNCOUNTED]


async def versions_with_marks(
    db: AsyncSession, project_id: UUID, *, before: int | None, limit: int
) -> ProtocolVersionPage:
    """``list_versions`` with the marks of the versions on that page, oldest first."""
    page = await list_versions(db, project_id, before=before, limit=limit)
    marks = await ProtocolMarkRepository(db).marks(project_id)
    numbers = {item.number for item in page.items}
    shown = [mark for mark in marks if mark.version in numbers]
    if not shown:
        return page
    authors = {mark.author_id for mark in shown}
    names = await profile_names(db, authors)
    members = await ProtocolVersionRepository(db).members_among(project_id, authors)
    amendments = _amendment_numbers(marks)
    page.marks = [
        ProtocolMarkRead(
            number=mark.number,
            kind=cast(ProtocolMarkKind, mark.kind),
            amendment=amendments.get(mark.number),
            version=mark.version,
            reason=mark.reason,
            author_name=names.get(mark.author_id),
            author_is_member=mark.author_id in members,
            screening_begun=mark.screening_begun,
            open_fields=list(mark.open_fields),
            created_at=mark.created_at,
        )
        for mark in shown
    ]
    return page
