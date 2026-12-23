"""What one AI draft asks the model for, and what of the reply is kept.

The output schema is generated from the registry: a field the source may not fill
has no place in it, and no property is bounded. Each value is checked alone
afterwards, so one bad value never costs the rest of a paid call.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, create_model

from app.schemas.project_details import ReviewTypeValue
from app.schemas.protocol import ProtocolFieldsWrite, ProtocolFieldValue
from app.schemas.protocol_draft import SkipReason
from app.services.protocol_draft_quotes import quoted_fact
from app.services.protocol_fields import DRAFT_RULES, PROTOCOL_FIELDS, ProtocolField
from app.utils.nul import nul_path

DraftSource = Literal["idea", "protocol"]
PROTOCOL_MIN_CHARS = 1_000


@dataclass(frozen=True, slots=True)
class SkippedField:
    key: str
    reason: SkipReason


def source_of(text: str) -> DraftSource:
    return "protocol" if len(text) >= PROTOCOL_MIN_CHARS else "idea"


def drafted_fields(source: DraftSource) -> tuple[ProtocolField, ...]:
    """The fields a draft from ``source`` may fill, in registry order."""
    rules = ("idea",) if source == "idea" else ("idea", "paste", "quote")
    return tuple(field for field in PROTOCOL_FIELDS if DRAFT_RULES[field.key] in rules)


def _property(key: str) -> str:
    return key.replace(".", "__")


def _definition(field: ProtocolField, hint: str) -> tuple[Any, Any]:
    if field.kind == "list":
        return list[str], Field(default_factory=list, description=hint)
    if field.key == "review_type":
        return ReviewTypeValue | None, Field(default=None, description=hint)
    # ``review_status`` too: the model quotes the text, code maps the phrase.
    return str, Field(default="", description=hint)


def output_model(source: DraftSource, hints: Mapping[str, str]) -> type[BaseModel]:
    """The flat reply schema for ``source``; ``hints`` describe the fields by key."""
    definitions: dict[str, Any] = {
        _property(field.key): _definition(field, hints[field.key])
        for field in drafted_fields(source)
    }
    return create_model("ProtocolDraft", __config__=ConfigDict(extra="ignore"), **definitions)


def _tidied(raw: Any) -> ProtocolFieldValue:
    """``raw`` without outer space; a list also without blank or repeated items."""
    if isinstance(raw, list):
        items: dict[str, str] = {}
        for item in raw:
            if line := " ".join(item.split()):
                items.setdefault(line.casefold(), line)
        return list(items.values())
    return raw.strip() if isinstance(raw, str) else raw


def _refusal(key: str, value: ProtocolFieldValue) -> Literal["too_long", "invalid"] | None:
    """Why the protocol would not store ``value``, or ``None``."""
    if nul_path(value) is not None:
        return "invalid"
    data: Any = value
    for part in reversed(key.split(".")):
        data = {part: data}
    try:
        ProtocolFieldsWrite.model_validate(data)
    except ValidationError as error:
        kinds = {detail["type"] for detail in error.errors()}
        return "too_long" if kinds <= {"string_too_long", "too_long"} else "invalid"
    return None


def accepted_values(
    source: DraftSource, text: str, output: BaseModel
) -> tuple[dict[str, ProtocolFieldValue], list[SkippedField]]:
    """The reply's values that may be written, by field key, and those left out."""
    values: dict[str, ProtocolFieldValue] = {}
    skipped: list[SkippedField] = []
    for field in drafted_fields(source):
        value = _tidied(getattr(output, _property(field.key)))
        if not value:
            continue
        if DRAFT_RULES[field.key] == "quote":
            value = quoted_fact(field.key, str(value), text)
            if value is None:
                skipped.append(SkippedField(field.key, "not_in_text"))
                continue
        if reason := _refusal(field.key, value):
            skipped.append(SkippedField(field.key, reason))
        else:
            values[field.key] = value
    return values, skipped
