"""The rows of the Word file's amendments table. Pure: history, marks and texts in.

An amendment is compared with the mark before it. When screening had begun before the
first mark, the changes made in between come first; with nothing final, the changes made
since screening began. It reads nothing: the caller reads the versions
``versions_compared`` names, under the lock it holds, and checks no membership here.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from itertools import pairwise
from typing import Any, Literal

from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_version_repository import VersionFacts
from app.schemas.protocol import ProtocolFieldValue
from app.services.protocol_fields import field_values
from app.services.protocol_labels import gap_fields
from app.services.protocol_marks import changes_since, standing_of
from app.services.protocol_page_service import LiveState


@dataclass(frozen=True, slots=True)
class AmendmentRow:
    number: int | Literal["before_final", "not_final"]
    date: datetime | None  # None, "Not recorded": the change was made outside prumo
    key: str
    before: ProtocolFieldValue  # None: nobody had decided it in that text
    after: ProtocolFieldValue
    before_version: int  # named by a cut cell
    after_version: int | None  # None: text no version holds
    reason: str | None
    screening_begun: bool


@dataclass(frozen=True, slots=True)
class Amendments:
    rows: tuple[AmendmentRow, ...]
    began: datetime | None  # set only when first rows are looked for
    recorded_from: datetime | None  # history starts after screening began
    start_lost: bool


@dataclass(frozen=True, slots=True)
class _Start:
    """Where the first rows start."""

    version: int | None = None
    began: datetime | None = None
    history_is_later: bool = False  # no version is as old as the start of screening
    lost: bool = False


def _chain(marks: Sequence[ProtocolMark]) -> Sequence[ProtocolMark]:
    """The mark in force's last ``final`` and the amendments after it; empty when none is."""
    if standing_of(marks, None).final is None:
        return ()
    first = max(index for index, mark in enumerate(marks) if mark.kind == "final")
    return marks[first:]


def _start(
    history: Sequence[VersionFacts], chain: Sequence[ProtocolMark], began: datetime | None
) -> _Start:
    if chain:
        first = chain[0]
        if not first.screening_begun:
            return _Start()
        # The mark says screening had begun; a start that is gone or later is not that one.
        if began is None or began > first.created_at:
            return _Start(lost=True)
        history = [version for version in history if version.number <= first.version]
    if began is None:
        return _Start()
    if not history:
        return _Start(began=began)
    old_enough = [version.number for version in history if version.created_at <= began]
    return _Start(
        version=old_enough[-1] if old_enough else history[0].number,
        began=began,
        history_is_later=not old_enough,
    )


def versions_compared(
    history: Sequence[VersionFacts], marks: Sequence[ProtocolMark], began: datetime | None
) -> set[int]:
    """The versions whose text the table needs: those of the chain, and where it starts."""
    chain = _chain(marks)
    start = _start(history, chain, began).version
    return {mark.version for mark in chain} | ({start} if start is not None else set())


def _decided(
    snapshot: Mapping[str, Any], changed: Collection[str]
) -> dict[str, ProtocolFieldValue]:
    """The fields of one text, ``None`` where nobody had decided it. ``changed``: the
    fields written up to that text."""
    values = field_values(snapshot)
    gaps = gap_fields(values, changed)
    return {key: None if key in gaps else value for key, value in values.items()}


def amendments(
    state: LiveState,
    marks: Sequence[ProtocolMark],
    *,
    began: datetime | None,
    stored: Mapping[int, Mapping[str, Any]],
    history_from: datetime | None,
) -> Amendments:
    """``began`` is when screening began; ``stored`` the snapshots of
    ``versions_compared``; ``history_from`` when the history starts, if text was there
    before it (else ``None``: nothing went unrecorded)."""
    history = state.history
    chain = _chain(marks)
    start = _start(history, chain, began)
    rows: list[AmendmentRow] = []

    def written_up_to(number: int) -> set[str]:
        return {key for v in history if v.number <= number for key in v.changed_fields}

    if start.version is not None:
        end = chain[0].version if chain else None  # None: the text being downloaded
        old = stored[start.version]
        new = stored[end] if end is not None else state.snapshot
        before = _decided(old, written_up_to(start.version))
        after = _decided(
            new,
            written_up_to(end)
            if end is not None
            else {key for v in history for key in v.changed_fields}.union(state.stale),
        )
        for key in changes_since(old, new):
            if before[key] is None and after[key] is None:
                continue  # only blanks moved: nothing to show
            unsaved = end is None and key in state.stale
            written = [
                v
                for v in history
                if v.number > start.version
                and (end is None or v.number <= end)
                and key in v.changed_fields
            ]
            latest = history[-1].number
            # An ``external`` version is dated when prumo noticed the change, not when
            # it was made.
            undated = unsaved or not written or written[-1].origin == "external"
            rows.append(
                AmendmentRow(
                    number="before_final" if chain else "not_final",
                    date=None if undated else written[-1].created_at,
                    key=key,
                    before=before[key],
                    after=after[key],
                    before_version=start.version,
                    after_version=end if end is not None else None if unsaved else latest,
                    reason=None,
                    screening_begun=True,
                )
            )

    for number, (previous, mark) in enumerate(pairwise(chain), start=1):
        old, new = stored[previous.version], stored[mark.version]
        before = _decided(old, written_up_to(previous.version))
        after = _decided(new, written_up_to(mark.version))
        rows.extend(
            AmendmentRow(
                number=number,
                date=mark.created_at,
                key=key,
                before=before[key],
                after=after[key],
                before_version=previous.version,
                after_version=mark.version,
                reason=mark.reason,
                screening_begun=mark.screening_begun,
            )
            for key in changes_since(old, new)
        )

    return Amendments(
        rows=tuple(rows),
        began=start.began,
        recorded_from=history_from if start.history_is_later else None,
        start_lost=start.lost,
    )
