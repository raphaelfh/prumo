"""``nul_path``: where the first U+0000 sits in a nested value."""

from __future__ import annotations

from app.utils.nul import nul_path


def test_the_path_runs_through_mappings_and_lists() -> None:
    assert nul_path({"a": [{"b": "x\x00"}]}) == ("a", 0, "b")


def test_a_nul_in_a_key_is_found() -> None:
    assert nul_path({"fields": {"bad\x00key": "v"}}) == ("fields", "bad\x00key")


def test_a_bare_string_has_the_empty_path() -> None:
    assert nul_path("x\x00") == ()


def test_clean_input_gives_none() -> None:
    assert nul_path({"a": ["x", {"b": "y"}], "c": 1, "d": None}) is None
