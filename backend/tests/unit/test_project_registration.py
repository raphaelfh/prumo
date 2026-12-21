"""Registration completeness: which PROSPERO submission fields a protocol still leaves empty."""

from __future__ import annotations

from app.schemas.project_protocol import ProtocolMetadata
from app.services.project_registration import REGISTRATION_FIELDS, missing_registration_fields


def test_twelve_fields_are_counted() -> None:
    assert len(REGISTRATION_FIELDS) == 12
    assert len(set(REGISTRATION_FIELDS)) == 12


def test_empty_or_absent_metadata_misses_every_field() -> None:
    assert missing_registration_fields(None) == 12
    assert missing_registration_fields({}) == 12


def test_blank_strings_and_blank_databases_count_as_missing() -> None:
    metadata = {"review_question": "   ", "databases": ["", "  "], "country": ""}
    assert missing_registration_fields(metadata) == 12


def test_filled_fields_are_not_missing() -> None:
    metadata = {"review_question": "Does X predict Y?", "databases": ["PubMed"], "country": "BR"}
    assert missing_registration_fields(metadata) == 9


def test_a_field_outside_the_list_changes_nothing() -> None:
    assert missing_registration_fields({"additional_info": "note", "is_living_review": True}) == 12


def test_every_registration_field_is_a_protocol_metadata_field() -> None:
    assert set(REGISTRATION_FIELDS) <= set(ProtocolMetadata.model_fields)
