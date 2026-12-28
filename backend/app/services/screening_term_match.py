"""Whether a text holds a key term: the twin of ``frontend/lib/screening/termMatch.ts``.

The page marks, this module counts, and ``tests/fixtures/screening_term_cases.json`` holds
both to the same rule: change one side only and the other one's test fails. No language is
known, so the rules are small and closed: whole words, folded, with one spelling and a light
plural on the last word. They give two forms one key; the key need not be a word.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal

MAX_TERM_CHARS = 80
MAX_TERM_WORDS = 8

_LIGATURES = {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st"}
#: The soft hyphen and the zero-width characters: unseen in the text, never part of a word.
_UNSEEN = frozenset("\u00ad\u200b\u200c\u200d\u2060\ufeff")
#: What JavaScript's ``\s`` matches, less the byte-order mark, which is unseen.
_SPACES = frozenset(
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000"
)
_NEW_PARAGRAPH = frozenset("\n\r\u2028\u2029")
#: The apostrophes and the minus sign; every dash (``Pd``) and space joins a phrase too.
_JOINS = frozenset("'\u2018\u2019\uff07\u2212")
#: Scripts written without spaces, where each letter is one word.
_NO_SPACES = (
    (0x0E01, 0x0EDF),  # Thai, Lao
    (0x1000, 0x109F),  # Burmese
    (0x1780, 0x17FF),  # Khmer
    (0x2E80, 0x2FDF),  # Han radicals
    (0x3005, 0x3007),
    (0x3021, 0x3029),
    (0x3038, 0x303B),
    (0x3041, 0x30FF),  # Hiragana, Katakana
    (0x31F0, 0x31FF),
    (0x3400, 0x4DBF),  # Han
    (0x4E00, 0x9FFF),
    (0xA9E0, 0xA9FF),  # Burmese
    (0xAA60, 0xAA7F),
    (0xF900, 0xFAFF),  # Han
    (0xFF66, 0xFF9F),  # Katakana
    (0x20000, 0x323AF),  # Han
)
_IRREGULAR = {
    "women": "woman",
    "men": "man",
    "children": "child",
    "mice": "mouse",
    "feet": "foot",
    "teeth": "tooth",
    "analyses": "analysis",
    "diagnoses": "diagnosis",
    "metastases": "metastasis",
    "criteria": "criterion",
}

_Kind = Literal["run", "solo", "mark", "join", "other"]
_Gap = Literal["none", "join", "break"]


@dataclass(frozen=True, slots=True)
class _Word:
    cased: str
    solo: bool  # a letter of a script without spaces
    gap: _Gap  # what stands between it and the word before


@dataclass(frozen=True, slots=True)
class Words:
    """A text, split once for any number of terms."""

    cased: tuple[str, ...]
    lower: tuple[str, ...]
    joined: tuple[bool, ...]  # with the word before: nothing else stands between them
    forms: frozenset[str]


@dataclass(frozen=True, slots=True)
class TermShape:
    words: int  # a run of letters of a script without spaces is one word here
    letters: int  # of such scripts
    whole: bool  # only spaces, dashes or apostrophes stand between its words


@dataclass(frozen=True, slots=True)
class _Term:
    lower: tuple[str, ...]
    capitals: str | None  # an abbreviation, which only capitals match
    exact: bool  # too short for a plural


def _is_combining(char: str) -> bool:
    return "\u0300" <= char <= "\u036f"


@lru_cache(maxsize=4096)
def _read_char(char: str) -> tuple[tuple[str, _Kind], ...]:
    """The folded characters of ``char`` with what each is; empty when it is dropped."""
    if char in _UNSEEN or _is_combining(char):
        return ()
    if char in _SPACES:
        return ((" ", "other" if char in _NEW_PARAGRAPH else "join"),)
    folded = _LIGATURES.get(char) or "".join(
        c for c in unicodedata.normalize("NFD", char) if not _is_combining(c)
    )
    return tuple((c, _kind_of(c)) for c in folded)


def _kind_of(char: str) -> _Kind:
    category = unicodedata.category(char)
    if category[0] == "M":
        return "mark"
    if category[0] == "L":
        code = ord(char)
        return "solo" if any(low <= code <= high for low, high in _NO_SPACES) else "run"
    if category[0] == "N":
        return "run"
    return "join" if category == "Pd" or char in _JOINS else "other"


def _split(text: str) -> list[_Word]:
    # The letters are joined once at the end: a pasted file can be one word of 100,000.
    words: list[tuple[list[str], bool, _Gap]] = []
    gap: _Gap = "none"
    inside = False  # the character before belongs to the last word
    for char in text:
        for folded, kind in _read_char(char):
            if kind == "join" or kind == "other":
                gap = "break" if kind == "other" else ("join" if gap == "none" else gap)
                inside = False
                continue
            if inside and (kind == "mark" or (kind == "run" and not words[-1][1])):
                words[-1][0].append(folded)
                continue
            words.append(([folded], kind == "solo", gap))
            gap, inside = "none", True
    return [_Word("".join(letters), solo, gap) for letters, solo, gap in words]


@lru_cache(maxsize=4096)
def _spelled(word: str) -> str:
    """The one spelling of a folded word: British and American forms give the same text."""
    if len(word) < 5:
        return word
    spelled = re.sub("[ao]e", "e", word)
    if len(word) >= 6:
        spelled = re.sub(r"our(?=(?:s|al|ed)?\Z)", "or", spelled)
    spelled = re.sub(r"is(?=(?:e|ed|es|er|ers|ing|ation|ations)\Z)", "iz", spelled)
    return re.sub(r"ys(?=(?:e|ed|es|er|ers|ing)\Z)", "yz", spelled)


@lru_cache(maxsize=4096)
def _singulars(word: str) -> frozenset[str]:
    """What ``word`` may be the plural of, in the one spelling."""
    found = []
    size = len(word)
    if word in _IRREGULAR:
        found.append(_IRREGULAR[word])
    if size >= 4 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        found.append(word[:-1])
    if (size >= 6 and word.endswith(("ses", "xes", "ches", "shes"))) or (
        size >= 7 and word.endswith(("res", "nes"))
    ):
        found.append(word[:-2])
    if size >= 5 and word.endswith("ies"):
        found.append(word[:-3] + "y")
    return frozenset(_spelled(singular) for singular in found)


def _forms(word: str) -> frozenset[str]:
    return _singulars(word) | {_spelled(word)}


def _same(one: str, other: str, *, plural: bool) -> bool:
    if _spelled(one) == _spelled(other):
        return True
    return plural and (_spelled(one) in _singulars(other) or _spelled(other) in _singulars(one))


def _capitals(words: list[_Word]) -> str | None:
    """The one word of an abbreviation: 2 to 5 capitals or digits, one capital at least."""
    if len(words) != 1 or not 2 <= len(words[0].cased) <= 5:
        return None
    kinds = [unicodedata.category(c) for c in words[0].cased]
    written = all(kind == "Lu" or kind[0] == "N" for kind in kinds) and "Lu" in kinds
    return words[0].cased if written else None


@lru_cache(maxsize=1024)
def _parsed(term: str) -> _Term:
    words = _split(term)
    return _Term(
        lower=tuple(word.cased.lower() for word in words),
        capitals=_capitals(words),
        exact=sum(len(word.cased) for word in words) <= 3,
    )


def term_key(term: str) -> str:
    """What makes two typed terms the same term; an abbreviation keeps its capitals."""
    parsed = _parsed(term)
    return parsed.capitals or " ".join(parsed.lower)


def shape_of(term: str) -> TermShape:
    words = _split(term)
    return TermShape(
        words=sum(
            not (word.solo and word.gap == "none" and at > 0 and words[at - 1].solo)
            for at, word in enumerate(words)
        ),
        letters=sum(word.solo for word in words),
        whole=all(word.gap != "break" for word in words[1:]),
    )


def fits_limits(term: str) -> bool:
    """2 to 80 characters and at most 8 words."""
    return 2 <= len(term) <= MAX_TERM_CHARS and 1 <= shape_of(term).words <= MAX_TERM_WORDS


def read_words(text: str) -> Words:
    words = _split(text)
    lower = tuple(word.cased.lower() for word in words)
    return Words(
        cased=tuple(word.cased for word in words),
        lower=lower,
        joined=tuple(word.gap != "break" for word in words),
        forms=frozenset(form for word in set(lower) for form in _forms(word)),
    )


def holds_term(words: Words, term: str) -> bool:
    """Whether the text holds the term, by the rule the page marks with."""
    wanted = _parsed(term)
    if wanted.capitals is not None:
        return not {wanted.capitals, wanted.capitals + "s"}.isdisjoint(words.cased)
    if not wanted.lower or _forms(wanted.lower[0]).isdisjoint(words.forms):
        return False
    return any(_matches_at(words, at, wanted) for at in range(len(words.lower)))


def _matches_at(words: Words, at: int, wanted: _Term) -> bool:
    size = len(wanted.lower)
    if at + size > len(words.lower) or not all(words.joined[at + 1 : at + size]):
        return False
    if wanted.exact:
        return words.lower[at : at + size] == wanted.lower
    return all(
        _same(words.lower[at + place], word, plural=place == size - 1)
        for place, word in enumerate(wanted.lower)
    )
