"""Documents for the search strategy suites, in the shape a client sends them."""

from __future__ import annotations

from typing import Any

from pydantic import TypeAdapter

from app.schemas.search_strategy import StrategyDocument

_ADAPTER: TypeAdapter[StrategyDocument] = TypeAdapter(StrategyDocument)


def blocks(*terms: str, **fields: Any) -> dict[str, Any]:
    """A strategy with one concept of word terms; ``fields`` replaces its parts."""
    concept = {
        "id": "c1",
        "name": "Population",
        "element": "population",
        "terms": [{"kind": "word", "text": term} for term in terms],
    }
    return {
        "version": 1,
        "mode": "blocks",
        "concepts": [concept],
        "known_articles": [],
        "reused": [],
    } | fields


def text_mode(query: str) -> dict[str, Any]:
    return {
        "version": 1,
        "mode": "text",
        "query_text": query,
        "known_articles": [],
        "reused": [],
    }


def document(raw: dict[str, Any]) -> StrategyDocument:
    return _ADAPTER.validate_python(raw)
