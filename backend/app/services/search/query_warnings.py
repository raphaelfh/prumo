"""What can be told about a PubMed query without asking PubMed. Pure; reads in linear time.

PubMed's help asks for at least 4 characters before the first ``*`` of a term, and makes a
phrase only of words in quotes, before a tag or joined by hyphens: such a phrase is one term,
any other word is a term of its own. The help does not settle these, so they give no warning:
a later ``*`` of a phrase (``"colo* ca*"``), a wildcard after a closing quote (``"heart"*``),
and which words a tag after a group (``(asthma hea*)[tiab]``) makes a phrase of. A query with
such a tag has its words read as phrases throughout.
"""

from __future__ import annotations

import re
from itertools import zip_longest

from app.schemas.pubmed_search import QueryWarning

# A quoted phrase, a whole field tag, one bracket, or the text between them.
_PARTS = re.compile(r'"[^"]*"|\[[^\[\]"]*\]|[()\[\]]|[^"()\[\]]+')
_OPERATOR = re.compile(r"\b(?:AND|OR|NOT)\b")
# PubMed reads ``&`` and ``|`` as AND and OR.
_BETWEEN_TERMS = re.compile(r"\b(?:AND|OR|NOT)\b|[&|]")
# Spaces, and the characters PubMed converts to one.
_BETWEEN_WORDS = re.compile(r"[\s!#$%+.,;<>=?\\^_{}~']+")
_TAG_AFTER_GROUP = re.compile(r"\)\s*\[")
_OPENING = {")": "(", "]": "["}
# PubMed drops the ``*`` of a term with fewer characters than this before it.
_MIN_STEM = 4


def _is_short_wildcard(term: str) -> bool:
    stem, star, _ = term.partition("*")
    return bool(star) and len(stem) < _MIN_STEM and bool(term.strip("* "))


def _terms(run: str, *, tagged: bool, all_phrases: bool) -> list[str]:
    """The terms of the text between two quotes, tags or brackets; a tag takes the last one."""
    parts = _BETWEEN_TERMS.split(run)
    if all_phrases:
        return [part.strip() for part in parts]
    last = [parts.pop().strip()] if tagged else []
    return [word for part in parts for word in _BETWEEN_WORDS.split(part)] + last


def query_warnings(query: str) -> list[QueryWarning]:
    """The warnings of ``query``, each once.

    An odd number of quotes is the only warning told: what is inside a phrase is unknown.
    """
    if query.count('"') % 2:
        return [QueryWarning(code="UNBALANCED_QUOTES", text=None)]
    found: dict[tuple[str, str | None], None] = {}
    open_brackets: list[str] = []
    unbalanced = False
    all_phrases = _TAG_AFTER_GROUP.search(query) is not None
    parts = _PARTS.findall(query)
    for part, following in zip_longest(parts, parts[1:], fillvalue=""):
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
            tagged = following.startswith("[")
            for term in _terms(part, tagged=tagged, all_phrases=all_phrases):
                if _is_short_wildcard(term):
                    found["SHORT_WILDCARD", term] = None
    if unbalanced or open_brackets:
        found["UNBALANCED_BRACKETS", None] = None
    return [QueryWarning.model_validate({"code": code, "text": text}) for code, text in found]
