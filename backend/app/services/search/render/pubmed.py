"""The strategy document as PubMed text. Pure.

The humans limit is ``NOT ("Animals"[mh] NOT "Humans"[mh])``: ``"Humans"[mh]`` alone
would lose the records that are not indexed yet.
"""

from datetime import date

from app.schemas.search_strategy import (
    BlocksStrategy,
    Concept,
    Limits,
    MeshTerm,
    NearbyTerm,
    StrategyDocument,
    Term,
    TextStrategy,
)

_HUMANS = '("Animals"[mh] NOT "Humans"[mh])'
# The open ends of a date range.
_FIRST_DATE = "1800"
_LAST_DATE = "3000"


def render_term(term: Term) -> str:
    if isinstance(term, MeshTerm):
        return f'"{term.heading}"[mh{"" if term.narrower else ":noexp"}]'
    if isinstance(term, NearbyTerm):
        return f'"{term.text}"[tiab:~0]'
    # PubMed truncates a single word without quotes.
    if "*" in term.text and all(char.isalnum() or char in "-*" for char in term.text):
        return f"{term.text}[tiab]"
    return f'"{term.text}"[tiab]'


def _any_of(parts: list[str]) -> str:
    return f"({' OR '.join(parts)})"


def render_concept(concept: Concept) -> str:
    """The terms of ``concept`` joined by OR, each once; ``""`` without terms."""
    printed = list(dict.fromkeys(render_term(term) for term in concept.terms))
    return _any_of(printed) if printed else ""


def render_concepts(document: BlocksStrategy) -> str:
    """The concepts joined by AND, without the limits."""
    return " AND ".join(filter(None, map(render_concept, document.concepts)))


def _day(value: date) -> str:
    # Not strftime: its %Y does not pad a short year on every platform.
    return value.isoformat().replace("-", "/")


def _restrictions(limits: Limits) -> list[str]:
    """The limits that are joined by AND; humans is not one of them."""
    found: list[str] = []
    if dates := limits.dates:
        start = _day(dates.from_date) if dates.from_date else _FIRST_DATE
        end = _day(dates.to_date) if dates.to_date else _LAST_DATE
        found.append(f"{start}:{end}[dp]")
    if limits.languages:
        found.append(_any_of([f"{language}[la]" for language in limits.languages.languages]))
    if limits.types:
        found.append(_any_of([f'"{kind}"[pt]' for kind in limits.types.types]))
    return found


def render_query(document: StrategyDocument) -> str:
    """The whole query; ``""`` when no concept has a term."""
    if isinstance(document, TextStrategy):
        return document.query_text
    query = render_concepts(document)
    restrictions = _restrictions(document.limits)
    humans = document.limits.humans
    if not query or not (restrictions or humans):
        return query
    query = " AND ".join([f"({query})", *restrictions])
    if not humans:
        return query
    if restrictions:
        query = f"({query})"
    return f"{query} NOT {_HUMANS}"
