"""Who last wrote each protocol field, and when the protocol counts as empty.

Pure rules over the facts of the versions. The page uses them to mark the text an
AI wrote and nobody has touched since, and to tell a protocol never written to
from one a person left blank on purpose. The Word file also says which text an AI
drafted and what happened to it afterwards.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from functools import partial
from typing import Literal, TypeVar

from app.repositories.protocol_version_repository import VersionFacts
from app.schemas.protocol import ProtocolFieldValue
from app.services.protocol_fields import (
    ELIGIBILITY_CHANGE_KEYS,
    PROTOCOL_FIELDS,
    SEARCH_KEYS,
    ProtocolField,
)

Writer = Literal["person", "ai"]

AI_ORIGINS = ("ai_draft", "agent")
#: What a choice holds in a project where nobody made it, when that is not blank. For
#: ``review_type``: the column's default and that of ``create_project_with_member``.
_UNCHOSEN: Mapping[str, tuple[ProtocolFieldValue, ...]] = {
    "review_type": (None, "interventional", "other")
}


_T = TypeVar("_T")


def _replay(
    history: Sequence[VersionFacts], step: Callable[[dict[str, _T], VersionFacts], None]
) -> dict[str, _T]:
    """``step`` folded over the versions in order, by field.

    A ``restore`` brings back the whole state as it stood after the version it copies.
    """
    after: dict[int, dict[str, _T]] = {}
    state: dict[str, _T] = {}
    for version in history:
        if version.origin == "restore":
            state = dict(after.get(version.restored_from or 0, {}))
        else:
            step(state, version)
        after[version.number] = dict(state)
    return state


def _write_step(state: dict[str, VersionFacts], version: VersionFacts) -> None:
    if version.origin == "edit" or version.origin in AI_ORIGINS:
        state.update(dict.fromkeys(version.changed_fields, version))
    else:
        for key in version.changed_fields:
            state.pop(key, None)


def last_writes(history: Sequence[VersionFacts]) -> dict[str, VersionFacts]:
    """The version that last wrote each field the history knows a writer of, folded in order.

    ``baseline`` and ``external`` are nobody's: they forget the fields they changed.
    """
    return _replay(history, _write_step)


@dataclass(frozen=True, slots=True)
class AiDraft:
    """The newest AI version that wrote a field, and what happened to its text afterwards."""

    version: VersionFacts
    since: Literal["untouched", "person", "outside"]


def _draft_step(
    blanked: Mapping[int, Collection[str]], state: dict[str, AiDraft], version: VersionFacts
) -> None:
    for key in version.changed_fields:
        if version.origin in AI_ORIGINS and key not in blanked.get(version.number, ()):
            state[key] = AiDraft(version, "untouched")
        elif version.origin in AI_ORIGINS or version.origin == "baseline":
            state.pop(key, None)
        elif key in state:
            since: Literal["person", "outside"] = (
                "person" if version.origin == "edit" else "outside"
            )
            state[key] = replace(state[key], since=since)


def ai_drafts(
    history: Sequence[VersionFacts],
    stale: Collection[str],
    blanked: Mapping[int, Collection[str]],
) -> dict[str, AiDraft]:
    """The fields an AI drafted, over the whole ``history``.

    Unlike ``last_writes``, a later edit does not forget the draft. An AI version that
    left a field empty does: ``blanked`` names those fields by version number, and what
    somebody writes there afterwards is not the AI's. ``stale`` is the fields changed
    outside the versions since the latest one.
    """
    drafts = _replay(history, partial(_draft_step, blanked))
    for key in drafts.keys() & set(stale):
        drafts[key] = replace(drafts[key], since="outside")
    return drafts


def field_origins(history: Sequence[VersionFacts]) -> dict[str, Writer]:
    """Whose the last write of each field was (``last_writes``)."""
    return {
        key: "person" if version.origin == "edit" else "ai"
        for key, version in last_writes(history).items()
    }


def changed_since(history: Sequence[VersionFacts], number: int) -> set[str]:
    """The fields any version after ``number`` changed."""
    return {key for version in history if version.number > number for key in version.changed_fields}


def ai_marked_fields(history: Sequence[VersionFacts], stale: Collection[str]) -> list[str]:
    """Fields whose text is an AI's. Not the switch, and not a field changed since the
    latest version (``stale``): that text is somebody's unsaved or outside change."""
    origins = field_origins(history)
    return [
        field.key
        for field in PROTOCOL_FIELDS
        if origins.get(field.key) == "ai" and field.kind != "switch" and field.key not in stale
    ]


def field_is_empty(field: ProtocolField, value: ProtocolFieldValue, *, was_set: bool) -> bool:
    """Text, lists and queries are empty by content; a choice, flag or stage only once
    someone set it."""
    if field.kind == "switch":
        return True
    if field.kind == "text":
        return not (isinstance(value, str) and value.strip())
    if field.kind == "list":
        return not (isinstance(value, list) and any(item.strip() for item in value))
    if field.kind == "queries":
        return not value
    return not was_set or value is None or value == ""


def was_chosen(
    key: str,
    value: ProtocolFieldValue,
    *,
    history: Sequence[VersionFacts],
    stale: Collection[str],
) -> bool:
    """Whether somebody chose the ``value`` of the field ``key``.

    A choice can hold a value nobody chose, because a new project starts with it. It
    counts as chosen when a version or a change outside the versions (``stale``) touched
    the field, or when it is not a value the field starts with.
    """
    return (
        key in stale
        or any(key in version.changed_fields for version in history)
        or value not in _UNCHOSEN.get(key, ("",))
    )


def review_type_chosen(
    value: ProtocolFieldValue, *, history: Sequence[VersionFacts], stale: Collection[str]
) -> bool:
    """Whether the project has a review type somebody chose. No type is never one."""
    return value is not None and was_chosen("review_type", value, history=history, stale=stale)


def _all_empty(
    fields: Iterable[ProtocolField],
    values: Mapping[str, ProtocolFieldValue],
    history: Sequence[VersionFacts],
) -> bool:
    origins = field_origins(history)
    return all(
        field_is_empty(field, values[field.key], was_set=field.key in origins) for field in fields
    )


def protocol_is_empty(
    values: Mapping[str, ProtocolFieldValue], history: Sequence[VersionFacts]
) -> bool:
    return _all_empty(PROTOCOL_FIELDS, values, history)


def protocol_is_unstarted(
    values: Mapping[str, ProtocolFieldValue], history: Sequence[VersionFacts]
) -> bool:
    """Empty but for the search part (the section ``searches``): a search alone does not
    start the protocol."""
    return _all_empty(
        (field for field in PROTOCOL_FIELDS if field.key not in SEARCH_KEYS), values, history
    )


def eligibility_changes_since(history: Sequence[VersionFacts], began: datetime) -> list[datetime]:
    """When the criteria or a PICOTS slot changed after ``began``, oldest first.

    A restore counts by the fields it changed, like any other version; funding, review
    type and the rest of the protocol do not move what articles are judged against.
    An ``external`` version is dated when prumo noticed the change, so one made outside
    before ``began`` may be counted after it.
    """
    return sorted(
        version.created_at
        for version in history
        if version.created_at > began
        and ELIGIBILITY_CHANGE_KEYS.intersection(version.changed_fields)
    )
