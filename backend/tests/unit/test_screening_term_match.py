"""The key-term matcher, held to the cases it shares with ``termMatch.ts``."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.services.screening_term_match import fits_limits, holds_term, read_words, term_key

_SHARED: dict[str, list[dict[str, Any]]] = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "screening_term_cases.json").read_text("utf-8")
)


@pytest.mark.parametrize("case", _SHARED["cases"], ids=lambda case: case["name"])
def test_a_text_holds_the_terms_the_page_marks(case: dict[str, Any]) -> None:
    words = read_words(case["text"])
    held = {term for term in case["terms"] if holds_term(words, term)}
    assert held == {found["term"] for found in case["found"]} | set(case.get("covered", []))


@pytest.mark.parametrize("case", _SHARED["terms"], ids=lambda case: case["key"][:30])
def test_the_key_and_the_limits_of_a_term(case: dict[str, Any]) -> None:
    assert term_key(case["term"]) == case["key"]
    assert fits_limits(case["term"]) is case["fits"]


def test_no_term_without_a_word_is_held() -> None:
    assert not holds_term(read_words("a - b"), "-")
