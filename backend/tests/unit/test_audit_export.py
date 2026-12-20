"""CSV and JSON serialization of audit entries (same model as the page read)."""

from __future__ import annotations

import csv
import io
import json
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest

from app.schemas.audit import AuditEntryRead
from app.services.audit_export import to_csv, to_json


def _entry(**over: Any) -> AuditEntryRead:
    base: dict[str, Any] = {
        "id": uuid4(),
        "occurred_at": datetime(2026, 12, 1, tzinfo=UTC),
        "source": "agent",
        "actor_name": "Ana Silva",
        "via": "Claude",
        "action": "propose_extraction",
        "outcome": "applied",
        "error_code": None,
        "target_label": "PROBAST",
        "provider": None,
        "model": None,
        "prompt_tokens": None,
        "completion_tokens": None,
    }
    base.update(over)
    return AuditEntryRead(**base)


def test_csv_has_a_header_and_one_row_per_entry() -> None:
    rows = list(csv.DictReader(io.StringIO(to_csv([_entry(), _entry(source="ai")]))))
    assert len(rows) == 2
    assert set(rows[0]) == set(AuditEntryRead.model_fields)
    assert rows[0]["actor_name"] == "Ana Silva" and rows[0]["via"] == "Claude"
    assert rows[0]["error_code"] == ""


def test_csv_keeps_token_counts_as_numbers() -> None:
    rows = list(
        csv.DictReader(io.StringIO(to_csv([_entry(prompt_tokens=11, completion_tokens=7)])))
    )
    assert (rows[0]["prompt_tokens"], rows[0]["completion_tokens"]) == ("11", "7")


@pytest.mark.parametrize("lead", ["=", "+", "-", "@", "\t", "\r"])
def test_csv_neutralizes_formula_cells(lead: str) -> None:
    payload = f"{lead}HYPERLINK(1)"
    rows = list(csv.DictReader(io.StringIO(to_csv([_entry(actor_name=payload, via=payload)]))))
    assert rows[0]["actor_name"] == "'" + payload
    assert rows[0]["via"] == "'" + payload


def test_csv_leaves_ordinary_text_alone() -> None:
    rows = list(csv.DictReader(io.StringIO(to_csv([_entry(actor_name="Ana-Maria @ Lab")]))))
    assert rows[0]["actor_name"] == "Ana-Maria @ Lab"


def test_json_round_trips_the_entries() -> None:
    entry = _entry()
    parsed = json.loads(to_json([entry]))
    assert parsed[0]["id"] == str(entry.id)
    assert set(parsed[0]) == set(AuditEntryRead.model_fields)
