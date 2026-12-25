"""What can be told about a PubMed query without asking PubMed. Pure; reads in linear time."""

from __future__ import annotations

import re

from app.schemas.pubmed_search import QueryWarning

# A quoted phrase, a whole field tag, one bracket, or the text between them.
_PARTS = re.compile(r'"[^"]*"|\[[^\[\]"]*\]|[()\[\]]|[^"()\[\]]+')
_OPERATOR = re.compile(r"\b(?:AND|OR|NOT)\b")
_OPENING = {")": "(", "]": "["}
# PubMed drops the ``*`` of a term with fewer characters than this before it.
_MIN_STEM = 4


def _is_short_wildcard(term: str) -> bool:
    stem, star, _ = term.partition("*")
    return bool(star) and len(stem) < _MIN_STEM


def query_warnings(query: str) -> list[QueryWarning]:
    """The warnings of ``query``, each once.

    An odd number of quotes is the only warning told: what is inside a phrase is unknown.
    """
    if query.count('"') % 2:
        return [QueryWarning(code="UNBALANCED_QUOTES", text=None)]
    found: dict[tuple[str, str | None], None] = {}
    open_brackets: list[str] = []
    unbalanced = False
    for part in _PARTS.findall(query):
        if part.startswith('"'):
            phrase = part[1:-1]
            if _OPERATOR.search(phrase):
                found["OPERATOR_IN_PHRASE", phrase] = None
            if _is_short_wildcard(phrase):
                found["SHORT_WILDCARD", phrase] = None
        elif part in ("(", "["):
            open_brackets.append(part)
        elif part in _OPENING:
            if open_brackets and open_brackets[-1] == _OPENING[part]:
                open_brackets.pop()
            else:
                unbalanced = True
        elif not part.startswith("["):
            for term in map(str.strip, _OPERATOR.split(part)):
                if _is_short_wildcard(term):
                    found["SHORT_WILDCARD", term] = None
    if unbalanced or open_brackets:
        found["UNBALANCED_BRACKETS", None] = None
    return [QueryWarning.model_validate({"code": code, "text": text}) for code, text in found]
