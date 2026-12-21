"""The quote check of spec §6.1: a model quote counts only when it is a
whitespace-normalized substring of the title or abstract that was SENT."""

from __future__ import annotations


def _squash(value: str) -> str:
    return " ".join(value.split())


def verify_quote(quote: str | None, *, title: str, abstract: str | None) -> bool:
    needle = _squash(quote or "")
    if not needle:
        return False
    return needle in _squash(title) or needle in _squash(abstract or "")
