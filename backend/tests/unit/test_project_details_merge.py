"""A metadata key left out of a details write is kept (the pure merge)."""

from __future__ import annotations

from copy import deepcopy

from app.services.project_details_service import merged_metadata


def test_a_key_left_out_is_kept_and_an_empty_one_clears() -> None:
    stored = {"funding": "A", "databases": ["X"], "is_living_review": True}

    merged = merged_metadata(stored, {"databases": [], "is_living_review": False})

    assert merged == {"funding": "A", "databases": [], "is_living_review": False}


def test_a_review_phase_left_out_is_kept() -> None:
    stored = {"review_stage": {"searching": "started"}}

    merged = merged_metadata(stored, {"review_stage": {"pilot": "completed"}})

    assert merged == {"review_stage": {"searching": "started", "pilot": "completed"}}
    # An empty stage changes nothing, whether or not one is stored.
    assert merged_metadata(stored, {"review_stage": {}}) == stored
    assert merged_metadata({}, {"review_stage": {}}) == {}


def test_an_unknown_stored_key_stays_and_a_broken_column_reads_as_empty() -> None:
    assert merged_metadata({"legacy": 1}, {"funding": "A"}) == {"legacy": 1, "funding": "A"}
    assert merged_metadata("text", {"funding": "A"}) == {"funding": "A"}
    assert merged_metadata(None, {"funding": "A"}) == {"funding": "A"}
    broken_stage = {"review_stage": "text"}
    assert merged_metadata(broken_stage, {"review_stage": {"pilot": "started"}}) == {
        "review_stage": {"pilot": "started"}
    }


def test_the_stored_object_is_not_changed() -> None:
    stored = {"funding": "A", "review_stage": {"searching": "started"}}
    original = deepcopy(stored)

    merged = merged_metadata(stored, {"funding": "B", "review_stage": {"pilot": "completed"}})

    assert stored == original
    assert merged is not stored
    assert merged["review_stage"] is not stored["review_stage"]
