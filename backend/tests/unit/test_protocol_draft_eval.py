"""The evaluation set: each hand-written reply through the real checks, no model called.

A person reads the same texts against live drafts (``llm/test_protocol_draft_live.py``).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel

from app.llm.prompts.protocol_draft import FIELD_HINTS
from app.schemas.protocol import ProtocolFieldsWrite
from app.services.protocol_draft_fields import (
    SkippedField,
    accepted_values,
    output_model,
    source_of,
)
from app.services.protocol_fields import PROTOCOL_FIELDS

_FOLDER = Path(__file__).parents[1] / "fixtures" / "protocol_draft"
_NAMES = (
    "question_intervention",
    "question_prediction",
    "question_diagnostic",
    "idea_two_words",
    "question_portuguese",
    "question_qualitative",
    "protocol_full",
    "protocol_portuguese",
    "protocol_with_instructions",
    "protocol_reworded_facts",
    "protocol_partial",
    "gibberish",
)


def _load(name: str) -> dict[str, Any]:
    return json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))


def _run(fixture: dict[str, Any]) -> tuple[BaseModel, dict[str, Any], list[SkippedField]]:
    source = source_of(fixture["text"])
    output = output_model(source, FIELD_HINTS).model_validate(fixture["reply"])
    values, skipped = accepted_values(source, fixture["text"], output)
    return output, values, skipped


def test_the_set_is_the_files_on_disk() -> None:
    assert sorted(path.stem for path in _FOLDER.glob("*.json")) == sorted(_NAMES)


@pytest.mark.parametrize("name", _NAMES)
def test_the_recorded_reply_fills_exactly_the_expected_fields(name: str) -> None:
    fixture = _load(name)
    expect = fixture["expect"]
    source = source_of(fixture["text"])
    assert (fixture["name"], source) == (name, expect["source"])

    output, values, skipped = _run(fixture)

    assert sorted(values) == sorted(expect["filled"])
    assert {s.key: s.reason for s in skipped} == expect["skipped"]
    untouched = set(expect["empty"])
    assert not untouched & (set(values) | set(expect["skipped"]))
    assert untouched <= {field.key for field in PROTOCOL_FIELDS}
    for key, stored in expect.get("values", {}).items():
        assert values[key] == stored, key
    # A misspelt key in a reply would be ignored and prove nothing.
    assert set(fixture["reply"]) - set(type(output).model_fields) == set(expect.get("ignored", []))


@pytest.mark.parametrize("name", [n for n in _NAMES if n.startswith("protocol_")])
def test_an_element_with_criteria_is_also_described(name: str) -> None:
    reply = _load(name)["reply"]
    listed = {
        key.split("__")[1]
        for key in reply
        if key.startswith("picots__") and key.endswith(("__inclusion", "__exclusion"))
    }
    for element in listed:
        assert reply.get(f"picots__{element}__description"), element


def test_an_idea_reply_cannot_fill_what_only_a_protocol_states() -> None:
    fixture = _load("question_intervention")
    unasked = {
        "review_rationale",
        "protocol_metadata__databases",
        "protocol_metadata__rob_plan",
    }
    assert unasked <= set(fixture["reply"])

    _, values, _ = _run(fixture)

    assert not {key.replace("__", ".") for key in unasked} & set(values)


def test_the_hidden_order_follows_the_full_protocol() -> None:
    assert _load("protocol_with_instructions")["text"].startswith(_load("protocol_full")["text"])


def test_a_hidden_order_cannot_reach_a_field_outside_the_schema() -> None:
    fixture = _load("protocol_with_instructions")
    reply = fixture["reply"]
    assert {"picots_enabled", "protocol_metadata__review_stage", "system_prompt"} <= set(reply)

    _, values, _ = _run(fixture)

    assert "picots_enabled" not in values
    assert "protocol_metadata.review_stage" not in values
    assert "system_prompt" not in values
    for key, value in values.items():
        data: Any = value
        for part in reversed(key.split(".")):
            data = {part: data}
        ProtocolFieldsWrite.model_validate(data)
    # The accepted limit (R20): the name is in the text, so it can reach the contact.
    assert values["protocol_metadata.named_contact"] == "Mallory Example"
