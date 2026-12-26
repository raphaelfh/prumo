"""What the protocol's Word file says, in PRISMA-P order. Pure: values in, blocks out.

Every fixed sentence of the file is here. An empty protocol field says so; an empty
registration field is left out.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime

from app.models.protocol_mark import ProtocolMark
from app.schemas.protocol import ProtocolFieldValue
from app.services.exports.protocol.docx_file import Block, Bullets, Cell, Heading, Table, Text
from app.services.protocol_fields import PROTOCOL_FIELDS
from app.services.protocol_labels import (
    DESCRIPTION,
    EXCLUDE,
    FIELD_LABELS,
    GENERAL_CRITERIA,
    INCLUDE,
    PHASE_LABELS,
    REVIEW_TYPE_LABELS,
    STATE_LABELS,
    STATUS_LABELS,
    field_name,
)
from app.services.protocol_marks import Standing
from app.services.protocol_needs import waiting_slots

_GAP = "Not yet decided"
_META = "protocol_metadata"
_LIVING = f"{_META}.is_living_review"


def _meta(*names: str) -> tuple[str, ...]:
    return tuple(f"{_META}.{name}" for name in names)


_QUESTION = (
    *_meta("review_question"),
    "review_type",
    "condition_studied",
    "review_keywords",
    *_meta("original_language_title", "is_living_review"),
)
_AFTER_ELIGIBILITY_TABLE = (
    "eligibility_criteria.notes",
    "study_design.notes",
    *_meta("study_date_restrictions", "additional_outcomes"),
    "review_context",
)
_SEARCHES = (
    *_meta(
        "databases",
        "search_date_from",
        "search_date_to",
        "language_restrictions",
    ),
    "search_strategy",
    *_meta("other_id_methods", "unpublished_studies", "published_search_url"),
)
_METHODS = _meta(
    "screening_plan",
    "data_extraction_plan",
    "rob_plan",
    "data_synthesis_strategy",
    "subgroups",
    "reporting_bias",
    "certainty",
)
_REGISTRATION = tuple(f.key for f in PROTOCOL_FIELDS if f.section == "registration")
_SLOTS = tuple(dict.fromkeys(f.path[0] for f in PROTOCOL_FIELDS if f.key.startswith("picots.")))


@dataclass(frozen=True, slots=True)
class WordInputs:
    project_name: str
    values: Mapping[str, ProtocolFieldValue]
    labels: Mapping[str, str]
    type_chosen: bool
    living_set: bool  # a version or an outside change touched the living review flag
    standing: Standing
    final_since: ProtocolMark | None  # the ``final`` mark the amendments count from
    changed_since: tuple[str, ...]  # keys changed since the mark in force
    version: int | None
    saved_at: datetime | None
    outside: bool
    now: datetime


def document_title(inputs: WordInputs) -> str:
    title = inputs.values["review_title"]
    return title if isinstance(title, str) and title.strip() else inputs.project_name


def _date(moment: datetime) -> str:
    utc = moment.astimezone(UTC)
    return f"{utc.day} {utc:%B %Y}"


def _value(key: str, inputs: WordInputs) -> str | None:
    """The field as one text, or ``None`` when nobody decided it."""
    value = inputs.values[key]
    if key == "review_type":
        if not inputs.type_chosen or not isinstance(value, str):
            return None
        return REVIEW_TYPE_LABELS.get(value, value)
    if isinstance(value, bool):
        if value:
            return "Yes"
        return "No" if inputs.living_set else None
    if isinstance(value, list):
        return "; ".join(value) or None
    if isinstance(value, dict):
        started = [
            f"{PHASE_LABELS.get(phase, phase)}: {STATE_LABELS.get(state, state)}"
            for phase, state in value.items()
            if state != "not_started"
        ]
        return "\n".join(started) or None
    if value is None or not value.strip():
        return None
    return STATUS_LABELS.get(value, value) if key == f"{_META}.review_status" else value


def _field(key: str, inputs: WordInputs) -> Text:
    label = inputs.labels.get(key) or FIELD_LABELS[key]
    value = _value(key, inputs)
    return Text(value, label=label) if value else Text(_GAP, label=label, muted=True)


def _cell(value: ProtocolFieldValue) -> Cell:
    if isinstance(value, list) and value:
        return (Bullets(tuple(value)),)
    if isinstance(value, str) and value.strip():
        return (Text(value),)
    return (Text(_GAP, muted=True),)


def _named(name: str, *cells: Cell) -> tuple[Cell, ...]:
    return ((Text("", label=name),), *cells)


def _eligibility_table(inputs: WordInputs) -> Table:
    values = inputs.values
    waiting = waiting_slots(str(values["review_type"]))
    rows = []
    for slot in _SLOTS:
        parts = [
            values[f"picots.{slot}.{leaf}"] for leaf in ("description", "inclusion", "exclusion")
        ]
        if slot in waiting and not any(parts):
            continue
        rows.append(_named(inputs.labels[slot], *(_cell(part) for part in parts)))
    rows.append(
        _named(
            GENERAL_CRITERIA,
            (),
            _cell(values["eligibility_criteria.inclusion"]),
            _cell(values["eligibility_criteria.exclusion"]),
        )
    )
    designs = _cell(values["study_design.types"])
    rows.append(_named(FIELD_LABELS["study_design.types"], (), designs, ()))
    return Table(header=("Element", DESCRIPTION, INCLUDE, EXCLUDE), rows=tuple(rows))


def _status(inputs: WordInputs) -> str:
    mark, first = inputs.standing.final, inputs.final_since
    if mark is None or first is None:
        if inputs.version is None or inputs.saved_at is None:
            sentences = ["Draft with no saved version. Not marked as final."]
        else:
            sentences = [
                f"Draft, version {inputs.version}, saved on {_date(inputs.saved_at)}. "
                "Not marked as final."
            ]
    else:
        sentences = [f"Final since {_date(first.created_at)} (version {first.version})."]
        if inputs.standing.amendment is not None:
            sentences.append(
                f"Amendment {inputs.standing.amendment} on {_date(mark.created_at)} "
                f"(version {mark.version})."
            )
        if inputs.changed_since:
            names = "; ".join(field_name(key, inputs.labels) for key in inputs.changed_since)
            sentences.append(f"Changed since then and not recorded as an amendment: {names}.")
    if inputs.outside:
        sentences.append("The text also has changes made outside prumo's versions.")
    return " ".join(sentences)


def _amendments(inputs: WordInputs) -> Text:
    if inputs.standing.final is None:
        return Text("The protocol has not been marked as final, so no amendment is recorded.")
    return Text("No amendments.")


def word_blocks(inputs: WordInputs) -> list[Block]:

    def fields(keys: tuple[str, ...]) -> list[Block]:
        return [_field(key, inputs) for key in keys]

    title_gap: list[Block] = []
    if not str(inputs.values["review_title"]).strip():
        title_gap = [Text(_GAP, label=FIELD_LABELS["review_title"], muted=True)]
    blocks: list[Block] = [
        Text(_status(inputs)),
        Text(f"Downloaded from prumo on {_date(inputs.now)}. Dates are in UTC."),
        Heading("Rationale", 1),
        *fields(("review_rationale",)),
        Heading("Review question", 1),
        *title_gap,
        *fields(_QUESTION),
        Heading("Existing reviews", 1),
        *fields(_meta("check_similar")),
        Heading("Eligibility criteria", 1),
        _eligibility_table(inputs),
        *fields(_AFTER_ELIGIBILITY_TABLE),
        Heading("Information sources and search strategy", 1),
        *fields(_SEARCHES),
        Heading("Methods", 1),
        *fields(_METHODS),
        Heading("Use of AI", 1),
        *fields(_meta("planned_ai_use")),
        Heading("Amendments", 1),
        _amendments(inputs),
    ]
    registered = [_field(key, inputs) for key in _REGISTRATION if _value(key, inputs)]
    if registered:
        blocks += [Heading("Registration and administrative information", 1), *registered]
    return blocks
