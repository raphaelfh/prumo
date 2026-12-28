"""Whether a text holds a key term: the twin of ``frontend/lib/screening/termMatch.ts``.

The page marks, this module counts, and ``tests/fixtures/screening_term_cases.json`` holds
both to the same rule: change one side only and the other one's test fails. No language is
known, so the rules are small and closed: whole words, folded, with one spelling and a light
plural on the last word, and between them the punctuation of the term, no more and no less.
They give two forms one key; the key need not be a word.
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
#: What JavaScript's ``\s`` matches, less the byte-order mark, which is unseen.
_SPACES = frozenset(
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000"
)
_NEW_PARAGRAPH = frozenset("\n\r\u2028\u2029")
#: The apostrophes and the minus sign; every dash (``Pd``), space and control character
#: joins a phrase too.
_JOINS = frozenset("'\u2018\u2019\uff07\u2212")
#: What stands inside one number.
_IN_NUMBER = frozenset(".,\u00b7")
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


@dataclass(frozen=True, slots=True)
class _Word:
    cased: str
    solo: bool  # a letter of a script without spaces
    # Between it and the word before, without what only joins: "" for a space or a dash.
    punctuation: str
    touches: bool  # nothing at all stands before it
    # It goes on with the number of the word before: the "5" of "2.5", the "000" of "1,000".
    in_number: bool


@dataclass(frozen=True, slots=True)
class Words:
    """A text, split once for any number of terms."""

    cased: tuple[str, ...]
    lower: tuple[str, ...]
    punctuation: tuple[str, ...]  # before each word
    in_number: tuple[bool, ...]
    forms: frozenset[str]


@dataclass(frozen=True, slots=True)
class TermShape:
    words: int  # a run of letters of a script without spaces is one word here
    letters: int  # of such scripts
    whole: bool  # only spaces, dashes or apostrophes stand between its words


@dataclass(frozen=True, slots=True)
class _Term:
    lower: tuple[str, ...]
    punctuation: tuple[str, ...]  # before each word; that of the first counts for nothing
    one_text: bool  # no new paragraph between its words
    capitals: str | None  # an abbreviation, which only capitals match
    exact: bool  # too short for a plural


def _is_combining(char: str) -> bool:
    """A mark that folding drops. Not the stroke U+0338: "≠" is "=" with it, and no "="."""
    return "\u0300" <= char <= "\u036f" and char != "\u0338"


@lru_cache(maxsize=4096)
def _read_char(char: str) -> tuple[tuple[str, _Kind], ...]:
    """The folded characters of ``char`` with what each is; empty when it is dropped."""
    # Zero-width and direction characters (``Cf``) are unseen in the text.
    if unicodedata.category(char) == "Cf" or _is_combining(char):
        return ()
    if char in _NEW_PARAGRAPH:
        return (("\n", "other"),)
    if char in _SPACES:
        return ((" ", "join"),)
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
    return "join" if category in ("Pd", "Cc") or char in _JOINS else "other"


def _split(text: str) -> list[_Word]:
    # Each string is joined once at the end: a pasted file can be one word of 100,000.
    words: list[tuple[list[str], bool, list[str], bool, bool]] = []
    punctuation: list[str] = []
    joined = False  # a space or a dash stands there too
    inside = False  # the character before belongs to the last word
    before = " "  # the last character of the last word
    for char in text:
        for folded, kind in _read_char(char):
            # A mark without its letter, as the one that colours a sign, is no word.
            if kind == "join" or kind == "other" or (kind == "mark" and not inside):
                if kind == "join":
                    joined = True
                else:
                    punctuation.append(folded)
                inside = False
                continue
            if inside and (kind == "mark" or (kind == "run" and not words[-1][1])):
                words[-1][0].append(folded)
                before = folded
                continue
            touches = not joined and not punctuation
            # "2.5" is one number and "2. 5" two: only between numbers the space counts.
            between_numbers = bool(punctuation) and _is_number(before) and _is_number(folded)
            if joined and between_numbers:
                punctuation.append(" ")
            in_number = between_numbers and len(punctuation) == 1 and punctuation[0] in _IN_NUMBER
            words.append(([folded], kind == "solo", punctuation, touches, in_number))
            punctuation, joined, inside, before = [], False, True, folded
    return [
        _Word("".join(letters), solo, "".join(between), touches, in_number)
        for letters, solo, between, touches, in_number in words
    ]


def _is_number(char: str) -> bool:
    return unicodedata.category(char)[0] == "N"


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
        punctuation=tuple(word.punctuation for word in words),
        one_text=not any("\n" in word.punctuation for word in words[1:]),
        capitals=_capitals(words),
        exact=sum(len(word.cased) for word in words) <= 3,
    )


def term_key(term: str) -> str:
    """What makes two typed terms the same term: its words, with a space where no punctuation
    stands between two. An abbreviation keeps its capitals."""
    parsed = _parsed(term)
    if parsed.capitals is not None:
        return parsed.capitals
    between = (mark or " " for mark in parsed.punctuation[1:])
    return "".join(parsed.lower[:1]) + "".join(
        mark + word for mark, word in zip(between, parsed.lower[1:], strict=True)
    )


def shape_of(term: str) -> TermShape:
    words = _split(term)
    return TermShape(
        words=sum(
            not (word.solo and word.touches and at > 0 and words[at - 1].solo)
            for at, word in enumerate(words)
        ),
        letters=sum(word.solo for word in words),
        whole=not any(word.punctuation for word in words[1:]),
    )


def fits_limits(term: str) -> bool:
    """2 to 80 characters, 1 to 8 words and one paragraph: what is outside can never be
    marked, or is no term."""
    return (
        2 <= len(term) <= MAX_TERM_CHARS
        and 1 <= shape_of(term).words <= MAX_TERM_WORDS
        and _parsed(term).one_text
    )


def read_words(text: str) -> Words:
    words = _split(text)
    lower = tuple(word.cased.lower() for word in words)
    return Words(
        cased=tuple(word.cased for word in words),
        lower=lower,
        punctuation=tuple(word.punctuation for word in words),
        in_number=tuple(word.in_number for word in words),
        forms=frozenset(form for word in set(lower) for form in _forms(word)),
    )


def holds_term(words: Words, term: str) -> bool:
    """Whether the text holds the term, by the rule the page marks with."""
    wanted = _parsed(term)
    if wanted.capitals is not None:
        cased = {wanted.capitals, wanted.capitals + "s"}
        return not cased.isdisjoint(words.cased) and any(
            word in cased and _is_whole(words, at, 1) for at, word in enumerate(words.cased)
        )
    if not (wanted.lower and wanted.one_text) or _forms(wanted.lower[0]).isdisjoint(words.forms):
        return False
    return any(_matches_at(words, at, wanted) for at in range(len(words.lower)))


def _is_whole(words: Words, at: int, size: int) -> bool:
    """No number is cut: the end of "2.5 mg" is no "5 mg", and the start of "30.5" no "30"."""
    return not (words.in_number[at] or any(words.in_number[at + size : at + size + 1]))


def _matches_at(words: Words, at: int, wanted: _Term) -> bool:
    size = len(wanted.lower)
    if words.punctuation[at + 1 : at + size] != wanted.punctuation[1:]:
        return False
    if not _is_whole(words, at, size):
        return False
    if wanted.exact:
        return words.lower[at : at + size] == wanted.lower
    return all(
        _same(words.lower[at + place], word, plural=place == size - 1)
        for place, word in enumerate(wanted.lower)
    )
