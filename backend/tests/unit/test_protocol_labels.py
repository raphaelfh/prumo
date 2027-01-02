"""The server's English labels are the page's own, label by label."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.schemas.protocol import ProtocolFieldValue
from app.services import protocol_labels as labels
from app.services.protocol_fields import PROTOCOL_FIELDS
from app.services.protocol_page_service import page_labels

_FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
_PAIR = re.compile(r"""^\s*(\w+):\s*'((?:[^'\\]|\\.)*)'""", re.MULTILINE)


def _copy(name: str) -> dict[str, str]:
    return dict(_PAIR.findall((_FRONTEND / "lib" / "copy" / name).read_text()))


def _page_keys() -> dict[str, str]:
    """Each field's copy key, as the page's registry has it: the third argument of ``field``."""
    registry = (_FRONTEND / "lib" / "protocol" / "fields.ts").read_text()
    return dict(
        re.findall(
            r"""^  '?([\w.]+)'?: field\(\s*'\w+',\s*'\w+',\s*'(\w+)'""", registry, re.MULTILINE
        )
    )


def test_every_label_is_the_pages_own() -> None:
    fields = _copy("protocolFields.ts")
    page = _copy("protocol.ts")
    keys = _page_keys()
    assert set(keys) == {f.key for f in PROTOCOL_FIELDS}

    named = [f.key for f in PROTOCOL_FIELDS if not f.key.startswith("picots.")]
    named = [key for key in named if key != "picots_enabled"]
    assert set(labels.FIELD_LABELS) == set(named)
    for key in named:
        assert labels.FIELD_LABELS[key] == fields[keys[key]], key
    for leaf, ours in (
        ("description", labels.DESCRIPTION),
        ("inclusion", labels.INCLUDE),
        ("exclusion", labels.EXCLUDE),
    ):
        for key in (k for k in keys if k.startswith("picots.") and k.endswith(leaf)):
            assert fields[keys[key]] == ours, key
    assert page["generalCriteria"] == labels.GENERAL_CRITERIA

    types = dict(
        re.findall(r"(\w+): \{label: '([^']+)'", (_FRONTEND / "types" / "project.ts").read_text())
    )
    assert types == labels.REVIEW_TYPE_LABELS
    assert {
        phase: page[f"stage{phase.title()}"]
        for phase in ("pilot", "searching", "screening", "extraction", "rob", "synthesis")
    } == labels.PHASE_LABELS
    assert {
        "not_started": page["stageNotStarted"],
        "started": page["stageStarted"],
        "completed": page["stageCompleted"],
    } == labels.STATE_LABELS
    assert {
        "ongoing": page["statusOngoing"],
        "completed_not_published": page["statusCompletedNotPublished"],
        "completed_published": page["statusCompletedPublished"],
        "completed_published_being_updated": page["statusCompletedUpdating"],
        "discontinued": page["statusDiscontinued"],
    } == labels.STATUS_LABELS


@pytest.mark.parametrize("key", [f.key for f in PROTOCOL_FIELDS if f.kind != "switch"])
def test_every_registry_key_has_a_name(key: str) -> None:
    assert labels.field_name(key, page_labels("interventional")).strip()


@pytest.mark.parametrize(
    ("key", "review_type", "name"),
    [
        ("picots.population.inclusion", "interventional", "Population: Include"),
        ("picots.population.description", "interventional", "Population"),
        ("eligibility_criteria.exclusion", "interventional", "General criteria: Exclude"),
        ("condition_studied", "diagnostic", "Target condition"),
        ("condition_studied", "interventional", "Condition"),
    ],
)
def test_names_of_lists_and_elements(key: str, review_type: str, name: str) -> None:
    assert labels.field_name(key, page_labels(review_type)) == name


_QUERIES = "protocol_metadata.database_queries"


def _shown(value: ProtocolFieldValue) -> str | None:
    return labels.printed(_QUERIES, value, type_chosen=True, living_set=True)


def test_the_queries_print_by_database() -> None:
    value: ProtocolFieldValue = {
        "Scopus": {"query": "c", "state": "edited", "base": "1"},
        "LILACS": {"query": "b\nAND d", "state": "written", "base": ""},
        "Embase": {"query": "a", "state": "converted", "base": "1"},
    }
    assert _shown(value) == (
        "Embase (converted from PubMed, not run on the site):\na\n\n"
        "LILACS:\nb\nAND d\n\n"
        "Scopus (converted from PubMed, then edited, not run on the site):\nc"
    )
    assert _shown({}) is None
