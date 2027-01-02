"""What the file says: blocks only, no docx."""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest

from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_draft_repository import WrittenBy
from app.repositories.protocol_version_repository import VersionFacts
from app.schemas.search_strategy import TextStrategy
from app.services.exports.protocol.docx_file import Block, Bullets, Heading, Table, Text
from app.services.protocol_amendments import AmendmentRow, Amendments
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values
from app.services.protocol_history import AiDraft
from app.services.protocol_labels import FIELD_LABELS
from app.services.protocol_marks import Standing
from app.services.protocol_page_service import page_labels
from app.services.protocol_word_content import WordInputs, document_title, word_blocks
from app.services.search.strategy import CurrentStrategy

_NOW = datetime(2027, 1, 10, 9, 0, tzinfo=UTC)
_HEADINGS = [
    "Rationale",
    "Review question",
    "Existing reviews",
    "Eligibility criteria",
    "Information sources and search strategy",
    "Methods",
    "Use of AI",
    "Amendments",
    "Registration and administrative information",
]
_NOTHING = Standing(None, None, None, None)
_UNAMENDED = Amendments((), None, None, False)


def _inputs(review_type: str = "interventional", **over: Any) -> WordInputs:
    values = field_values({"review_type": review_type})
    values.update(over.pop("values", {}))
    base: dict[str, Any] = {
        "project_name": "Project name",
        "values": values,
        "labels": page_labels(review_type),
        "type_chosen": False,
        "living_set": False,
        "standing": _NOTHING,
        "final_since": None,
        "changed_since": (),
        "version": None,
        "saved_at": None,
        "outside": False,
        "now": _NOW,
        "drafts": {},
        "written_by": {},
        "recorded_from": None,
        "strategy": None,
        "working_in_protocol": False,
        "amendments": _UNAMENDED,
    }
    return WordInputs(**{**base, **over})


def _texts(block: Block) -> Iterator[str]:
    if isinstance(block, Heading):
        yield block.text
    elif isinstance(block, Text):
        yield from (part for part in (block.label, block.text) if part)
    elif isinstance(block, Bullets):
        yield from block.items
    else:
        yield from block.header
        for row in block.rows:
            for cell in row:
                for part in cell:
                    yield from _texts(part)


def _all(blocks: list[Block]) -> str:
    return "\n".join(text for block in blocks for text in _texts(block))


def _labelled(blocks: list[Block]) -> dict[str, Text]:
    return {b.label: b for b in blocks if isinstance(b, Text) and b.label}


def _marker(key: str) -> str:
    return "<" + key + ">"


def _entry(query: str, state: str = "written", base: str = "") -> dict[str, str]:
    return {"query": query, "state": state, "base": base}


def _filled() -> dict[str, Any]:
    values: dict[str, Any] = {}
    for field in PROTOCOL_FIELDS:
        if field.kind in ("list",):
            values[field.key] = [_marker(field.key)]
        elif field.kind == "stage":
            values[field.key] = {"pilot": _marker(field.key)}
        elif field.kind == "queries":
            values[field.key] = {"Embase": _entry(_marker(field.key))}
        elif field.kind == "bool":
            values[field.key] = True
        elif field.kind != "switch":
            values[field.key] = _marker(field.key)
    return values


def test_the_order_of_the_headings() -> None:
    blocks = word_blocks(_inputs(values=_filled(), type_chosen=True))

    assert [b.text for b in blocks if isinstance(b, Heading) and b.level == 1] == _HEADINGS


def _under(blocks: list[Block], heading: str) -> Block:
    return blocks[blocks.index(Heading(heading, 1)) + 1]


@pytest.mark.parametrize("value", ["Why", ""], ids=["filled", "empty"])
def test_a_label_that_repeats_the_heading_above_it_is_left_out(value: str) -> None:
    values = {
        "review_title": "T",
        "review_rationale": value,
        "protocol_metadata.review_question": value,
    }
    blocks = word_blocks(_inputs(values=values))

    said = Text(value) if value else Text("Not yet decided", muted=True)
    assert _under(blocks, "Rationale") == said
    assert _under(blocks, "Review question") == said
    # Every other label stays, also one that repeats a heading further up.
    assert {"Review type", "Search strategy", "Study selection"} <= set(_labelled(blocks))
    # With the title's gap between them, the label is not directly under the heading.
    untitled = word_blocks(_inputs(values={**values, "review_title": ""}))
    assert _labelled(untitled)["Review question"].muted is not bool(value)


def test_a_label_is_compared_with_its_heading_without_case() -> None:
    inputs = _inputs(labels={**page_labels("interventional"), "review_rationale": "RATIONALE"})

    assert _under(word_blocks(inputs), "Rationale") == Text("Not yet decided", muted=True)


def test_every_field_is_printed_once() -> None:
    inputs = _inputs(values=_filled(), type_chosen=True, living_set=True)
    printed = document_title(inputs) + "\n" + _all(word_blocks(inputs))

    for field in PROTOCOL_FIELDS:
        if field.kind in ("switch", "bool"):
            continue
        assert printed.count(_marker(field.key)) == 1, field.key
    assert len(re.findall(r"^Living review\nYes$", printed, re.MULTILINE)) == 1
    assert "Send to the AI" not in printed


_SECTIONS_1_TO_7 = [
    f.key
    for f in PROTOCOL_FIELDS
    if f.section != "registration" and f.kind != "switch" and f.key != "review_title"
]


#: Where a key prints in the eligibility table: its row, and Description, Include or Exclude.
_CELLS = {
    **{
        f"picots.{slot}.{leaf}": (row, column)
        for slot, row in page_labels("interventional").items()
        for column, leaf in enumerate(("description", "inclusion", "exclusion"))
    },
    "eligibility_criteria.inclusion": ("General criteria", 1),
    "eligibility_criteria.exclusion": ("General criteria", 2),
    "study_design.types": ("Study designs", 1),
}


_QUERIES = "protocol_metadata.database_queries"


# No query for another database is no gap: nothing is printed for it.
@pytest.mark.parametrize("key", [k for k in _SECTIONS_1_TO_7 if k not in ("review_type", _QUERIES)])
def test_an_empty_protocol_field_says_so(key: str) -> None:
    blocks = word_blocks(_inputs())

    if key in _CELLS:
        row, column = _CELLS[key]
        assert _rows(blocks)[row][column] == _GAP
    elif key == "review_rationale":  # its label is the heading above it
        assert _under(blocks, "Rationale") == Text("Not yet decided", muted=True)
    else:
        label = FIELD_LABELS[key]
        assert _labelled(blocks).get(label) == Text("Not yet decided", label=label, muted=True)


def test_an_empty_review_type_says_so() -> None:
    blocks = word_blocks(_inputs(values={"review_type": None}, type_chosen=True))

    assert _labelled(blocks)["Review type"] == Text(
        "Not yet decided", label="Review type", muted=True
    )


def test_an_empty_registration_field_is_left_out() -> None:
    blocks = word_blocks(_inputs())
    headings = [b.text for b in blocks if isinstance(b, Heading) and b.level == 1]
    assert headings == _HEADINGS[:-1]

    stage = dict.fromkeys(("pilot", "screening"), "not_started")
    only_stage = _inputs(values={"protocol_metadata.review_stage": stage})
    assert _HEADINGS[-1] not in _all(word_blocks(only_stage))

    some = _inputs(
        values={
            "protocol_metadata.review_stage": {**stage, "screening": "started"},
            "protocol_metadata.review_status": "ongoing",
        }
    )
    labelled = _labelled(word_blocks(some))
    assert labelled["Stage of the review"].text == "Screening against inclusion criteria: Started"
    assert labelled["Status"].text == "Ongoing"
    assert "Funding" not in labelled


_GAP = ["Not yet decided"]


def _rows(blocks: list[Block]) -> dict[str, list[list[str]]]:
    table = next(b for b in blocks if isinstance(b, Table))
    assert table.header == ("Element", "Description", "Include", "Exclude")
    assert not table.landscape
    rows = {}
    for row in table.rows:
        name, *cells = [[t for part in cell for t in _texts(part)] for cell in row]
        rows[name[0]] = cells
    return rows


_ALWAYS = ["General criteria", "Study designs"]


@pytest.mark.parametrize(
    ("review_type", "values", "rows"),
    [
        (
            "interventional",
            {},
            ["Population", "Intervention", "Comparator", "Outcome(s)", "Timing"]
            + ["Setting and intended use", *_ALWAYS],
        ),
        ("scoping", {}, ["Population", "Concept", "Context", *_ALWAYS]),
        (
            "scoping",
            {"picots.timing.inclusion": ["year one"]},
            ["Population", "Concept", "Timing", "Context", *_ALWAYS],
        ),
        (
            "diagnostic",
            {},
            ["Population", "Index test", "Reference standard", "Outcome(s)", "Timing"]
            + ["Setting and intended use", *_ALWAYS],
        ),
    ],
    ids=["picots", "scoping", "scoping-with-timing", "diagnostic"],
)
def test_the_eligibility_table(review_type: str, values: dict[str, Any], rows: list[str]) -> None:
    filled = {
        "picots.population.description": "adults",
        "picots.population.inclusion": ["a", "b"],
        "study_design.types": ["RCT"],
        **values,
    }
    blocks = word_blocks(_inputs(review_type, values=filled))
    table = _rows(blocks)

    assert list(table) == rows
    assert table["Population"] == [["adults"], ["a", "b"], _GAP]
    assert table["General criteria"] == [[], _GAP, _GAP]
    assert table["Study designs"] == [[], ["RCT"], []]
    if review_type == "diagnostic":
        assert "Target condition" in _labelled(blocks)


def test_a_choice_nobody_made_is_not_decided() -> None:
    def shown(label: str, **over: Any) -> str:
        return _labelled(word_blocks(_inputs(**over)))[label].text

    assert shown("Review type") == "Not yet decided"
    assert shown("Review type", type_chosen=True) == "Interventions"
    assert shown("Living review") == "Not yet decided"
    on = {"protocol_metadata.is_living_review": True}
    assert shown("Living review", values=on) == "Yes"
    assert shown("Living review", living_set=True) == "No"


def test_no_title_prints_the_projects_name_and_the_gap() -> None:
    inputs = _inputs()
    blocks = word_blocks(inputs)
    second = blocks.index(Heading("Review question", 1))

    assert document_title(inputs) == "Project name"
    assert blocks[second + 1] == Text("Not yet decided", label="Title", muted=True)
    titled = _inputs(values={"review_title": "My review"})
    assert document_title(titled) == "My review"
    assert "Title" not in _labelled(word_blocks(titled))


def _mark(kind: str, version: int, day: datetime) -> ProtocolMark:
    return ProtocolMark(project_id=uuid4(), number=1, kind=kind, version=version, created_at=day)


_FINAL = _mark("final", 14, datetime(2026, 12, 24, 23, 30, tzinfo=UTC))
_AMENDED = _mark("amendment", 19, datetime(2027, 1, 9, 8, 0, tzinfo=UTC))
_IS_FINAL = {"standing": Standing(_FINAL, _FINAL, None, {}), "final_since": _FINAL, "version": 14}


@pytest.mark.parametrize(
    ("state", "text"),
    [
        (_IS_FINAL, "Final since 24 December 2026 (version 14)."),
        (
            {
                "standing": Standing(_AMENDED, _AMENDED, 2, {}),
                "final_since": _FINAL,
                "version": 19,
            },
            "Final since 24 December 2026 (version 14). "
            "Amendment 2 on 9 January 2027 (version 19).",
        ),
        (
            {
                **_IS_FINAL,
                "changed_since": (
                    "picots.population.inclusion",
                    "protocol_metadata.data_synthesis_strategy",
                ),
            },
            "Final since 24 December 2026 (version 14). Changed since then and not recorded "
            "as an amendment: Population: Include; Synthesis.",
        ),
        (
            {"version": 19, "saved_at": datetime(2027, 1, 9, tzinfo=UTC)},
            "Draft, version 19, saved on 9 January 2027. Not marked as final.",
        ),
        ({}, "Draft with no saved version. Not marked as final."),
        (
            {"outside": True},
            "Draft with no saved version. Not marked as final. "
            "The text also has changes made outside prumo's versions.",
        ),
    ],
    ids=["final", "amended", "changed-since", "draft", "no-version", "outside"],
)
def test_the_status_line(state: dict[str, Any], text: str) -> None:
    blocks = word_blocks(_inputs(**state))

    assert blocks[0] == Text(text)
    assert blocks[1] == Text("Downloaded from prumo on 10 January 2027. Dates are in UTC.")


def test_the_amendments_sentence_follows_the_mark() -> None:
    def said(inputs: WordInputs) -> Block:
        blocks = word_blocks(inputs)
        return blocks[blocks.index(Heading("Amendments", 1)) + 1]

    assert said(_inputs(**_IS_FINAL)) == Text("No amendments.")
    assert said(_inputs()) == Text(
        "The protocol is not marked as final, so no amendment is recorded."
    )


def test_no_fixed_sentence_says_a_forbidden_word() -> None:
    states = [_inputs(), _inputs(**_IS_FINAL, outside=True, changed_since=("review_title",))]
    states.append(replace(states[1], standing=Standing(_AMENDED, _AMENDED, 1, {})))
    everything = _found(
        "before_final", began=datetime(2027, 1, 2, tzinfo=UTC), late=True, lost=True
    )
    states += [replace(state, amendments=everything) for state in states[:2]]
    for inputs in states:
        printed = _all(word_blocks(inputs)).lower()
        assert not re.search(r"approved|validated|locked", printed)


def _version(number: int, origin: str = "ai_draft", day: int = 24) -> VersionFacts:
    return VersionFacts(number, origin, None, [], datetime(2026, 12, day, 23, 30, tzinfo=UTC))


def _by(number: int, source: str = "idea", model: str = "claude-sonnet-5-6") -> WrittenBy:
    return WrittenBy(version=number, model=model, source=source)


def _how(inputs: WordInputs) -> list[Block]:
    """What stands under "How this text was drafted", up to the next part."""
    blocks = word_blocks(inputs)
    start = blocks.index(Heading("How this text was drafted", 2))
    return blocks[start + 1 : blocks.index(Heading("Amendments", 1))]


_DRAFTED_VALUES = {
    "review_rationale": "Why",
    "picots.population.inclusion": ["adults"],
    "condition_studied": "Stroke",
}
_NONE = "No text of this version of the protocol is recorded as drafted by AI."
_LATE = "Changes made before 3 January 2027 were not recorded."
_FROM = datetime(2027, 1, 3, 12, tzinfo=UTC)


def test_the_two_lists_with_model_and_date() -> None:
    first, second = _version(3), _version(5, day=26)
    drafts = {
        # Not in registry order, and the later version first.
        "condition_studied": AiDraft(second, "untouched"),
        "picots.population.inclusion": AiDraft(first, "untouched"),
        "review_rationale": AiDraft(first, "untouched"),
        "review_title": AiDraft(first, "person"),
    }
    inputs = _inputs(
        values={**_DRAFTED_VALUES, "review_title": "T"},
        drafts=drafts,
        written_by={3: _by(3), 5: _by(5, model="other-model")},
    )

    assert _how(inputs) == [
        Text("Drafted by AI:"),
        Bullets(
            (
                "claude-sonnet-5-6, 24 December 2026, version 3: Rationale; Population: Include",
                "other-model, 26 December 2026, version 5: Condition",
            )
        ),
        Text("Drafted by AI, then edited by a person:"),
        Bullets(("claude-sonnet-5-6, 24 December 2026, version 3: Title",)),
    ]
    assert _how(_inputs()) == [Text(_NONE)]
    assert _how(_inputs(recorded_from=_FROM)) == [Text(_NONE), Text(_LATE)]
    assert _how(replace(inputs, recorded_from=_FROM))[-1] == Text(_LATE)
    blocks = word_blocks(inputs)
    heading = blocks.index(Heading("How this text was drafted", 2))
    assert blocks[heading - 1].label == "Planned use of AI"


def test_a_pasted_text_an_agent_and_a_missing_model() -> None:
    pasted, agent, unknown = _version(3), _version(5, "agent"), _version(7)
    inputs = _inputs(
        values=_DRAFTED_VALUES,
        drafts={
            "review_rationale": AiDraft(pasted, "untouched"),
            "picots.population.inclusion": AiDraft(agent, "untouched"),
            "condition_studied": AiDraft(unknown, "untouched"),
        },
        # The agent's version has no draft row; one for its number must not be read.
        written_by={3: _by(3, source="protocol"), 5: _by(5, model="never-printed")},
    )

    assert _how(inputs) == [
        Text("Drafted by AI:"),
        Bullets(
            (
                "claude-sonnet-5-6, 24 December 2026, version 3, "
                "from a text a person pasted: Rationale",
                "a connected agent, whose model is not recorded, 24 December 2026, "
                "version 5: Population: Include",
                "model not recorded, 24 December 2026, version 7: Condition",
            )
        ),
    ]


def test_an_outside_change_is_in_neither_list() -> None:
    inputs = _inputs(
        values=_DRAFTED_VALUES,
        drafts={"review_rationale": AiDraft(_version(3), "outside")},
        written_by={3: _by(3)},
    )

    assert _how(inputs) == [
        Text("Drafted by AI, then changed outside prumo. Who changed it is not recorded:"),
        Bullets(("claude-sonnet-5-6, 24 December 2026, version 3: Rationale",)),
    ]


def test_an_empty_field_and_the_switch_are_not_listed() -> None:
    version = _version(3)
    drafts = {
        key: AiDraft(version, "untouched")
        for key in (
            "picots_enabled",
            "picots.population.inclusion",
            "review_rationale",
            "review_type",
        )
    }

    assert _how(_inputs(values={"picots_enabled": True}, drafts=drafts)) == [Text(_NONE)]


_WORKING = "Working strategy, not in the protocol (PubMed, version 4):"
_UNREADABLE = "The query saved in Search could not be read when this file was made."
_LONG = "(stroke[tiab]) OR " * 3000


def _query(text: str) -> CurrentStrategy:
    written = TextStrategy(version=1, mode="text", query_text="any", known_articles=[], reused=[])
    return CurrentStrategy(query_text=text, version=4, mode="text", document=written)


def _strategy_part(blocks: list[Block]) -> list[Block]:
    """From the search strategy field to the field after it."""
    labels = [b.label if isinstance(b, Text) else None for b in blocks]
    return blocks[labels.index("Search strategy") : labels.index("Other sources")]


def _field(value: str) -> Text:
    return Text(value, label="Search strategy")


_GAP_FIELD = Text("Not yet decided", label="Search strategy", muted=True)


@pytest.mark.parametrize(
    ("field", "search", "printed"),
    [
        pytest.param(
            "a AND\n  b ", _query("a  AND b"), [_field("a AND\n  b ")], id="equal-but-for-spacing"
        ),
        pytest.param(
            "a AND b",
            _query("a OR b"),
            [_field("a AND b"), Text(_WORKING), Text("a OR b")],
            id="differ",
        ),
        pytest.param(
            "",
            _query("a OR b"),
            [Text(_WORKING, label="Search strategy"), Text("a OR b")],
            id="search-only",
        ),
        pytest.param(
            "Note: a OR b",
            _query("a  OR b"),
            [_field("Note: a OR b"), Text(_WORKING), Text("a  OR b")],
            id="spacing-and-a-note",
        ),
        pytest.param("a AND b", None, [_field("a AND b")], id="field-only"),
        pytest.param("", None, [_GAP_FIELD], id="none"),
        pytest.param(
            "a AND b", "unreadable", [_field("a AND b"), Text(_UNREADABLE)], id="unreadable"
        ),
        pytest.param("", "unreadable", [_GAP_FIELD, Text(_UNREADABLE)], id="unreadable-only"),
        pytest.param(
            "", _query(_LONG), [Text(_WORKING, label="Search strategy"), Text(_LONG)], id="long"
        ),
    ],
)
def test_the_search_strategy(field: str, search: Any, printed: list[Block]) -> None:
    assert len(_LONG) > 50_000
    inputs = _inputs(values={"search_strategy": field}, strategy=search)

    assert _strategy_part(word_blocks(inputs)) == printed


@pytest.mark.parametrize(
    ("field", "in_protocol", "printed"),
    [
        pytest.param(
            "Note\n\na OR b\n\nEmbase: x",
            True,
            [_field("Note\n\na OR b\n\nEmbase: x")],
            id="in-the-protocol",
        ),
        pytest.param(
            "c AND d",
            False,
            [_field("c AND d"), Text(_WORKING), Text("a OR b")],
            id="other-in-the-protocol",
        ),
    ],
)
def test_the_working_strategy_beside_the_field(
    field: str, in_protocol: bool, printed: list[Block]
) -> None:
    inputs = _inputs(
        values={"search_strategy": field},
        strategy=_query("a OR b"),
        working_in_protocol=in_protocol,
    )

    assert _strategy_part(word_blocks(inputs)) == printed


def test_each_query_follows_the_strategy_uncut() -> None:
    value = {
        "Scopus": _entry("c", "edited", "1"),
        "LILACS": _entry("b"),
        "Embase": _entry(_LONG, "converted", "1"),
    }
    inputs = _inputs(
        values={"search_strategy": "a AND b", _QUERIES: value}, strategy=_query("a OR b")
    )

    assert _strategy_part(word_blocks(inputs)) == [
        _field("a AND b"),
        Text(_WORKING),
        Text("a OR b"),
        Text(_LONG, label="Embase (converted from PubMed, not run on the site)"),
        Text("b", label="LILACS"),
        Text("c", label="Scopus (converted from PubMed, then edited, not run on the site)"),
    ]


def _row(**over: Any) -> AmendmentRow:
    base: dict[str, Any] = {
        "number": 1,
        "date": datetime(2027, 1, 9, 23, 0, tzinfo=UTC),
        "key": "review_rationale",
        "before": "Old",
        "after": "New",
        "before_version": 3,
        "after_version": 14,
        "reason": "Why",
        "screening_begun": True,
    }
    return AmendmentRow(**{**base, **over})


def _final() -> Standing:
    mark = ProtocolMark(number=1, kind="final", version=14, created_at=_FROM)
    return Standing(mark, mark, None, None)


def _section(inputs: WordInputs) -> list[Block]:
    blocks = word_blocks(inputs)
    start = blocks.index(Heading("Amendments", 1))
    return blocks[start + 1 :]


def _cells(rows: tuple[AmendmentRow, ...]) -> list[list[Any]]:
    inputs = _inputs(standing=_final(), amendments=Amendments(rows, None, None, False))
    table = _section(inputs)[-1]
    assert isinstance(table, Table) and table.landscape
    return [[list(cell) for cell in row] for row in table.rows]


def test_the_seven_columns_and_the_words() -> None:
    rows = (
        _row(),
        _row(
            number="before_final",
            reason=None,
            key="picots.population.inclusion",
            before=None,
            after=["adults", "stroke"],
        ),
        _row(
            number="not_final",
            date=None,
            reason=None,
            screening_begun=False,
            key="protocol_metadata.is_living_review",
            before=False,
            after=True,
        ),
        _row(number=2, key="review_type", before="scoping", after="diagnostic"),
    )
    inputs = _inputs(standing=_final(), amendments=Amendments(rows, None, None, False))

    (table,) = _section(inputs)

    assert isinstance(table, Table)
    assert table.header == (
        "No.",
        "Date",
        "Field",
        "Before",
        "After",
        "Reason",
        "Screening had begun",
    )
    printed = [[[t for part in cell for t in _texts(part)] for cell in row] for row in table.rows]
    assert printed == [
        [["1"], ["9 January 2027"], ["Rationale"], ["Old"], ["New"], ["Why"], ["Yes"]],
        [
            ["Before final"],
            ["9 January 2027"],
            ["Population: Include"],
            ["Not yet decided"],
            ["adults", "stroke"],
            ["Reason not given"],
            ["Yes"],
        ],
        [
            ["Not final"],
            ["Not recorded"],
            ["Living review"],
            ["No"],
            ["Yes"],
            ["Reason not given"],
            ["No"],
        ],
        [
            ["2"],
            ["9 January 2027"],
            ["Review type"],
            ["Scoping review"],
            ["Diagnostic tests"],
            ["Why"],
            ["Yes"],
        ],
    ]
    assert table.rows[1][3] == (Text("Not yet decided", muted=True),)
    assert table.rows[1][4] == (Bullets(("adults", "stroke")),)


def test_a_long_cell_is_cut_and_names_its_version() -> None:
    whole, long = "x" * 4000, "y" * 4001
    named = "… (cut here; the whole text is in version {} in prumo)"
    unversioned = "… (cut here; the whole text is in prumo)"

    (row,) = _cells((_row(before=whole, after=long),))
    assert row[3] == [Text(whole)]
    assert row[4] == [Text("y" * 4000 + named.format(14))]
    (row,) = _cells((_row(before=long, after=long, after_version=None),))
    assert row[3] == [Text("y" * 4000 + named.format(3))]
    assert row[4] == [Text("y" * 4000 + unversioned)]

    # A list counts one character for each line break between its items.
    fits, over = ["a" * 2000, "b" * 1999], ["a" * 2000, "b" * 2000, "c"]
    (row,) = _cells((_row(before=fits, after=over),))
    assert row[3] == [Bullets(tuple(fits))]
    assert row[4] == [Bullets(("a" * 2000, "b" * 1999 + named.format(14)))]
    (row,) = _cells((_row(before=["a" * 4000, "b"], after=["a" * 4001]),))
    assert row[3] == [Bullets(("a" * 4000, named.format(3)))]
    assert row[4] == [Bullets(("a" * 4000 + named.format(14),))]


def test_an_amendment_of_the_queries_prints_by_database() -> None:
    before = {"Embase": _entry("a", "converted", "1"), "LILACS": _entry("b")}
    after = {"Embase": _entry("a", "edited", "1"), "Scopus": _entry("x" * 5000)}

    (row,) = _cells((_row(key=_QUERIES, before=before, after=after),))

    assert row[2] == [Text("Search strategies for other databases")]
    assert row[3] == [Text("Embase (converted from PubMed, not run on the site):\na\n\nLILACS:\nb")]
    whole = (
        "Embase (converted from PubMed, then edited, not run on the site):\na\n\n"
        "Scopus:\n" + "x" * 5000
    )
    cut = "… (cut here; the whole text is in version 14 in prumo)"
    assert row[4] == [Text(whole[:4000] + cut)]


def test_a_change_of_the_base_alone_is_told() -> None:
    before = {"Embase": _entry("a", "edited", "1"), "Scopus": _entry("b", "converted", "1")}
    after = {"Embase": _entry("a", "edited", "2"), "Scopus": _entry("c", "converted", "2")}

    (row,) = _cells((_row(key=_QUERIES, before=before, after=after),))

    assert len(row[3]) == 1
    assert row[4][0] == Text("Embase: same text, kept for a changed PubMed strategy.")
    assert len(row[4]) == 2

    (row,) = _cells((_row(key=_QUERIES, before=None, after=after),))
    assert row[3] == [Text("Not yet decided", muted=True)]
    assert len(row[4]) == 1


_BEGAN = datetime(2027, 1, 2, 12, tzinfo=UTC)
_NOT_FINAL = "The protocol is not marked as final, so no amendment is recorded."
_NONE_YET = "No amendments."
_FINAL_LEAD = "Screening began on 2 January 2027, before the protocol was marked as final. "
_DRAFT_LEAD = "Screening began on 2 January 2027 and the protocol is not marked as final. "
_FIRST_FINAL = _FINAL_LEAD + "The first rows are the changes made in between."
_FIRST_DRAFT = _DRAFT_LEAD + "The rows are the changes made since."
_NO_NET_FINAL = _FINAL_LEAD + "No net change was recorded in between."
_NO_NET_DRAFT = _DRAFT_LEAD + "No net change has been recorded since."
_NEVER_SAVED = (
    _DRAFT_LEAD + "No version of the protocol was saved, so changes made since are not recorded."
)
_UNDATED = (
    "A change whose date is not recorded was made outside prumo and may be older than the "
    "start of screening."
)
_GONE = (
    "Screening had begun when the protocol was marked as final. When it began is no longer "
    "recorded, so changes made in between are not listed."
)


def _found(
    *numbers: Any,
    began: datetime | None = None,
    late: bool = False,
    lost: bool = False,
    undated: bool = False,
) -> Amendments:
    rows = tuple(_row(number=n, **({"date": None} if undated else {})) for n in numbers)
    return Amendments(rows, began, _FROM if late else None, lost)


@pytest.mark.parametrize(
    ("final", "found", "sentences"),
    [
        pytest.param(False, _found(), [_NOT_FINAL], id="not-final"),
        pytest.param(True, _found(), [_NONE_YET], id="final-unamended"),
        pytest.param(True, _found(1), [], id="amended"),
        pytest.param(
            True,
            _found("before_final", began=_BEGAN),
            [_FIRST_FINAL, _NONE_YET],
            id="first-rows-unamended",
        ),
        pytest.param(
            True, _found("before_final", 1, began=_BEGAN), [_FIRST_FINAL], id="first-rows"
        ),
        pytest.param(
            False, _found("not_final", began=_BEGAN), [_FIRST_DRAFT], id="first-rows-not-final"
        ),
        pytest.param(
            True,
            _found("before_final", 1, began=_BEGAN, undated=True),
            [_FIRST_FINAL, _UNDATED],
            id="undated-first-row",
        ),
        pytest.param(
            False,
            _found("not_final", began=_BEGAN, undated=True, late=True),
            [_FIRST_DRAFT, _UNDATED, _LATE],
            id="undated-not-final",
        ),
        pytest.param(
            True,
            _found("before_final", began=_BEGAN, late=True),
            [_FIRST_FINAL, _NONE_YET, _LATE],
            id="history-starts-later",
        ),
        pytest.param(
            True,
            _found(began=_BEGAN, late=True),
            [_NO_NET_FINAL, _NONE_YET, _LATE],
            id="later-and-nothing-changed",
        ),
        pytest.param(
            True, _found(began=_BEGAN), [_NO_NET_FINAL, _NONE_YET], id="nothing-in-between"
        ),
        pytest.param(True, _found(1, began=_BEGAN), [_NO_NET_FINAL], id="nothing-before-amendment"),
        pytest.param(False, _found(began=_BEGAN), [_NO_NET_DRAFT], id="nothing-since"),
        pytest.param(
            False,
            _found(began=_BEGAN, late=True),
            [_NO_NET_DRAFT, _LATE],
            id="nothing-since-later",
        ),
        pytest.param(True, _found(lost=True), [_NONE_YET, _GONE], id="start-gone"),
        pytest.param(True, _found(1, lost=True), [_GONE], id="start-gone-amended"),
    ],
)
def test_each_sentence_of_the_amendments_section(
    final: bool, found: Amendments, sentences: list[str]
) -> None:
    standing = _final() if final else _NOTHING
    inputs = _inputs(
        standing=standing,
        amendments=found,
        version=None if final else 19,
        saved_at=None if final else _FROM,
    )
    section = _section(inputs)

    assert [b.text for b in section if isinstance(b, Text)] == sentences
    # The sentences first; a table only when there are rows.
    assert [type(b) for b in section] == [Text] * len(sentences) + [Table] * bool(found.rows)


def test_screening_begun_with_no_saved_version() -> None:
    section = _section(_inputs(amendments=_found(began=_BEGAN)))

    assert section == [Text(_NEVER_SAVED)]
