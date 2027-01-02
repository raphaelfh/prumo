"""What the protocol's Word file says, in PRISMA-P order. Pure: values in, blocks out.

Every fixed sentence of the file is here. An empty protocol field says so; an empty
registration field is left out.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Literal

from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_draft_repository import WrittenBy
from app.repositories.protocol_version_repository import VersionFacts
from app.schemas.protocol import ProtocolFieldValue
from app.services.exports.protocol.docx_file import Block, Bullets, Cell, Heading, Table, Text
from app.services.protocol_amendments import AmendmentRow, Amendments
from app.services.protocol_fields import PROTOCOL_FIELDS
from app.services.protocol_history import AiDraft
from app.services.protocol_labels import (
    DATABASE_QUERIES,
    DESCRIPTION,
    EXCLUDE,
    FIELD_LABELS,
    GENERAL_CRITERIA,
    INCLUDE,
    field_name,
    labelled_queries,
    printed,
    rebased_queries,
)
from app.services.protocol_marks import Standing
from app.services.protocol_needs import waiting_slots
from app.services.search.strategy import CurrentStrategy

_GAP = "Not yet decided"
_NO_REASON = "Reason not given"
_ROW_NUMBERS = {"before_final": "Before final", "not_final": "Not final"}
_AMENDMENT_COLUMNS = (
    "No.",
    "Date",
    "Field",
    "Before",
    "After",
    "Reason",
    "Screening had begun",
)
_CELL_LIMIT = 4000  # characters of a Before or After cell
_META = "protocol_metadata"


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
_BEFORE_THE_STRATEGY = _meta(
    "databases",
    "search_date_from",
    "search_date_to",
    "language_restrictions",
)
_AFTER_THE_STRATEGY = _meta("other_id_methods", "unpublished_studies", "published_search_url")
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
    drafts: Mapping[str, AiDraft]
    written_by: Mapping[int, WrittenBy]  # by version number
    recorded_from: datetime | None  # when the history starts at a baseline that held text
    strategy: CurrentStrategy | Literal["unreadable"] | None  # the working query of Search
    working_in_protocol: bool  # it stands in the search text: the resolver's ``holds_working``
    amendments: Amendments


def document_title(inputs: WordInputs) -> str:
    title = inputs.values["review_title"]
    return title if isinstance(title, str) and title.strip() else inputs.project_name


def _date(moment: datetime) -> str:
    utc = moment.astimezone(UTC)
    return f"{utc.day} {utc:%B %Y}"


def _value(key: str, inputs: WordInputs) -> str | None:
    return printed(
        key, inputs.values[key], type_chosen=inputs.type_chosen, living_set=inputs.living_set
    )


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


def _cut(items: list[str], version: int | None) -> list[str]:
    """``items`` up to the cell's limit, a line break between two counting as one. What
    is cut ends by saying where the whole text is."""
    left = _CELL_LIMIT
    for index, item in enumerate(items):
        if len(item) > left:
            where = f" in version {version}" if version is not None else ""
            said = f"… (cut here; the whole text is{where} in prumo)"
            return [*items[:index], item[: max(left, 0)] + said]
        left -= len(item) + 1
    return items


def _compared(key: str, value: ProtocolFieldValue, version: int | None) -> Cell:
    """A Before or After cell. ``value`` is ``None`` when nobody had decided it."""
    if isinstance(value, list):
        return (Bullets(tuple(_cut(value, version))),)
    text = printed(key, value, type_chosen=True, living_set=True)
    if text is None:
        return (Text(_GAP, muted=True),)
    return (Text(_cut([text], version)[0]),)


def _amendment_row(row: AmendmentRow, inputs: WordInputs) -> tuple[Cell, ...]:
    def plain(text: str) -> Cell:
        return (Text(text),)

    after = _compared(row.key, row.after, row.after_version)
    if row.key == DATABASE_QUERIES:
        after = (*(Text(said) for said in rebased_queries(row.before, row.after)), *after)
    return (
        plain(_ROW_NUMBERS.get(str(row.number), str(row.number))),
        plain(_date(row.date) if row.date else "Not recorded"),
        plain(field_name(row.key, inputs.labels)),
        _compared(row.key, row.before, row.before_version),
        after,
        plain(row.reason or _NO_REASON),
        plain("Yes" if row.screening_begun else "No"),
    )


def _screening_sentence(inputs: WordInputs, began: datetime, *, rows: bool) -> str:
    final = inputs.standing.final is not None
    lead = f"Screening began on {_date(began)}" + (
        ", before the protocol was marked as final."
        if final
        else " and the protocol is not marked as final."
    )
    if rows:
        rest = (
            "The first rows are the changes made in between."
            if final
            else "The rows are the changes made since."
        )
    elif final:
        rest = "No net change was recorded in between."
    elif inputs.version is None:
        rest = "No version of the protocol was saved, so changes made since are not recorded."
    else:
        rest = "No net change has been recorded since."
    return f"{lead} {rest}"


def _amendment_sentences(inputs: WordInputs) -> list[str]:
    found, final = inputs.amendments, inputs.standing.final is not None
    first = [row for row in found.rows if row.number in _ROW_NUMBERS]
    sentences = []
    if found.began:
        sentences.append(_screening_sentence(inputs, found.began, rows=bool(first)))
        if any(row.date is None for row in first):
            sentences.append(
                "A change whose date is not recorded was made outside prumo and may be older "
                "than the start of screening."
            )
    elif not final:
        sentences.append("The protocol is not marked as final, so no amendment is recorded.")
    if final and len(first) == len(found.rows):  # no numbered amendment
        sentences.append("No amendments.")
    if found.start_lost:
        sentences.append(
            "Screening had begun when the protocol was marked as final. When it began is no "
            "longer recorded, so changes made in between are not listed."
        )
    if found.recorded_from:
        sentences.append(f"Changes made before {_date(found.recorded_from)} were not recorded.")
    return sentences


def _amendments(inputs: WordInputs) -> list[Block]:
    """The sentences, then the table when there is a row for it."""
    blocks: list[Block] = [Text(sentence) for sentence in _amendment_sentences(inputs)]
    if inputs.amendments.rows:
        rows = tuple(_amendment_row(row, inputs) for row in inputs.amendments.rows)
        blocks.append(Table(header=_AMENDMENT_COLUMNS, rows=rows, landscape=True))
    return blocks


def _strategy(inputs: WordInputs) -> list[Block]:
    """The protocol's strategy, then the working query when the text does not hold it.

    Only the first is versioned and amended, so the second never takes its place.
    """
    field = _field("search_strategy", inputs)
    working = inputs.strategy
    if working is None:
        return [field]
    if working == "unreadable":
        return [field, Text("The query saved in Search could not be read when this file was made.")]
    if inputs.working_in_protocol:
        return [field]
    written = _value("search_strategy", inputs)
    if written is not None and written.split() == working.query_text.split():
        return [field]
    line = f"Working strategy, not in the protocol (PubMed, version {working.version}):"
    if written is None:
        return [Text(line, label=field.label), Text(working.query_text)]
    return [field, Text(line), Text(working.query_text)]


_LEADS: Mapping[str, str] = {
    "untouched": "Drafted by AI:",
    "person": "Drafted by AI, then edited by a person:",
    "outside": "Drafted by AI, then changed outside prumo. Who changed it is not recorded:",
}


def _writer(version: VersionFacts, inputs: WordInputs) -> str:
    """Who drafted ``version``, when, and from what. An agent's own name is not printed:
    it is what the client calls itself."""
    when = f"{_date(version.created_at)}, version {version.number}"
    if version.origin == "agent":
        return f"a connected agent, whose model is not recorded, {when}"
    draft = inputs.written_by.get(version.number)
    if draft is None:
        return f"model not recorded, {when}"
    pasted = ", from a text a person pasted" if draft.source == "protocol" else ""
    return f"{draft.model}, {when}{pasted}"


def _how_drafted(inputs: WordInputs) -> list[Block]:
    """One list per thing that happened since, one bullet per version, oldest first."""
    listed: dict[str, dict[int, tuple[VersionFacts, list[str]]]] = {since: {} for since in _LEADS}
    for field in PROTOCOL_FIELDS:  # so the names are in registry order
        draft = inputs.drafts.get(field.key)
        if draft is None or field.kind == "switch" or _value(field.key, inputs) is None:
            continue
        _, names = listed[draft.since].setdefault(draft.version.number, (draft.version, []))
        names.append(field_name(field.key, inputs.labels))
    blocks: list[Block] = [Heading("How this text was drafted", 2)]
    for since, versions in listed.items():
        if not versions:
            continue
        bullets = tuple(
            f"{_writer(version, inputs)}: {'; '.join(names)}"
            for _, (version, names) in sorted(versions.items())
        )
        blocks += [Text(_LEADS[since]), Bullets(bullets)]
    if len(blocks) == 1:
        blocks.append(Text("No text of this version of the protocol is recorded as drafted by AI."))
    if inputs.recorded_from is not None:
        blocks.append(Text(f"Changes made before {_date(inputs.recorded_from)} were not recorded."))
    return blocks


def _unrepeated(blocks: list[Block]) -> list[Block]:
    """``blocks`` with no label that says again the heading directly above it."""

    def under(above: Block | None, block: Block) -> Block:
        if not (isinstance(above, Heading) and isinstance(block, Text) and block.label):
            return block
        if block.label.casefold() != above.text.casefold():
            return block
        return replace(block, label=None)

    return [under(above, block) for above, block in zip([None, *blocks], blocks, strict=False)]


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
        *fields(_BEFORE_THE_STRATEGY),
        *_strategy(inputs),
        *(
            Text(query, label=label)
            for label, query in labelled_queries(inputs.values[DATABASE_QUERIES])
        ),
        *fields(_AFTER_THE_STRATEGY),
        Heading("Methods", 1),
        *fields(_METHODS),
        Heading("Use of AI", 1),
        *fields(_meta("planned_ai_use")),
        *_how_drafted(inputs),
        Heading("Amendments", 1),
        *_amendments(inputs),
    ]
    registered = [_field(key, inputs) for key in _REGISTRATION if _value(key, inputs)]
    if registered:
        blocks += [Heading("Registration and administrative information", 1), *registered]
    return _unrepeated(blocks)
