"""The server's English labels are the page's own, label by label."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.services import protocol_labels as labels
from app.services.protocol_fields import PROTOCOL_FIELDS
from app.services.protocol_page_service import page_labels

_FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
_PAIR = re.compile(r"""^\s*(\w+):\s*'((?:[^'\\]|\\.)*)'""", re.MULTILINE)


def _copy(name: str) -> dict[str, str]:
    return dict(_PAIR.findall((_FRONTEND / "lib" / "copy" / name).read_text()))


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part.title() for part in rest)


def _copy_key(key: str) -> str:
    special = {
        "eligibility_criteria.notes": "criteriaNotesLabel",
        "study_design.notes": "designNotesLabel",
    }
    return special.get(key, f"{_camel(key.split('.')[-1])}Label")


def test_every_label_is_the_pages_own() -> None:
    fields = _copy("protocolFields.ts")
    page = _copy("protocol.ts")

    named = [f.key for f in PROTOCOL_FIELDS if not f.key.startswith("picots.")]
    named = [key for key in named if key != "picots_enabled"]
    assert set(labels.FIELD_LABELS) == set(named)
    for key in named:
        assert labels.FIELD_LABELS[key] == fields[_copy_key(key)], key
    assert fields["descriptionLabel"] == labels.DESCRIPTION
    assert fields["inclusionLabel"] == labels.INCLUDE
    assert fields["exclusionLabel"] == labels.EXCLUDE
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
