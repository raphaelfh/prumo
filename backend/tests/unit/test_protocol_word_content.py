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
from app.services.exports.protocol.docx_file import Block, Bullets, Heading, Table, Text
from app.services.protocol_fields import PROTOCOL_FIELDS, field_values
from app.services.protocol_labels import FIELD_LABELS
from app.services.protocol_marks import Standing
from app.services.protocol_page_service import page_labels
from app.services.protocol_word_content import WordInputs, document_title, word_blocks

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


def _filled() -> dict[str, Any]:
    values: dict[str, Any] = {}
    for field in PROTOCOL_FIELDS:
        if field.kind in ("list",):
            values[field.key] = [_marker(field.key)]
        elif field.kind == "stage":
            values[field.key] = {"pilot": _marker(field.key)}
        elif field.kind == "bool":
            values[field.key] = True
        elif field.kind != "switch":
            values[field.key] = _marker(field.key)
    return values


def test_the_order_of_the_headings() -> None:
    blocks = word_blocks(_inputs(values=_filled(), type_chosen=True))

    assert [b.text for b in blocks if isinstance(b, Heading) and b.level == 1] == _HEADINGS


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


@pytest.mark.parametrize("key", [k for k in _SECTIONS_1_TO_7 if k != "review_type"])
def test_an_empty_protocol_field_says_so(key: str) -> None:
    blocks = word_blocks(_inputs())

    if key in _CELLS:
        row, column = _CELLS[key]
        assert _rows(blocks)[row][column] == _GAP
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
    headings = [b.text for b in blocks if isinstance(b, Heading)]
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
        "The protocol has not been marked as final, so no amendment is recorded."
    )


def test_no_fixed_sentence_says_a_forbidden_word() -> None:
    states = [_inputs(), _inputs(**_IS_FINAL, outside=True, changed_since=("review_title",))]
    states.append(replace(states[1], standing=Standing(_AMENDED, _AMENDED, 1, {})))
    for inputs in states:
        printed = _all(word_blocks(inputs)).lower()
        assert not re.search(r"approved|validated|locked", printed)
