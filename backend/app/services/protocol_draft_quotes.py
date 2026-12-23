"""Is a fact written in the person's text? Pure code, never the model.

The words must stand in the text, both sides folded the same way (Unicode form,
invisible marks, case, curly quotes, dashes, white space). That proves they were
written, not that they are about the field they are put in. A review status is
stricter: it must follow "review" or "status", in English, Portuguese or Spanish.
Everything here fails closed: a fact it cannot find is left out.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from datetime import date

from app.schemas.project_protocol import ReviewStatusValue

_MIN_CHARS = 3

# An em dash joins two clauses, not two parts of a word: it is read with spaces.
_PUNCTUATION = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2010": "-",
        "\u2012": "-",
        "\u2013": "-",
        "\u2212": "-",
        "\u2014": " - ",
        "\u2015": " - ",
    }
)

# Whole words. A mark with a letter or digit on both sides (a hyphen, the dot or
# slash of an address, the comma of a number) does not end one: without this a
# shortened number, address or name would pass.
_JOINERS = r"[.\-_/@+?#=&%]"
# A registry number is also read off the end of a link or after "ID=".
_ID_JOINERS_BEFORE = r"[.\-_@+?#&%]"
_WORD_END = rf"(?!\w)(?!{_JOINERS}\w)(?!(?<=\d),\d)"

# A link ends where only closing punctuation is left of its run of characters,
# and it was not cut where a line wraps: before or after a mark of the link.
_TAIL = r"""[/.,;:!?)\]}>"']*"""
_LINK_END = (
    rf"(?!{_TAIL}[^\s/.,;:!?)\]}}>\"'])"
    rf"(?!{_TAIL}(?<=[/\-_=?&#%])\n)"
    rf"(?!{_TAIL}\n[/?&=#_.\-:~%]\S)"
)

_REGISTRATION_KEY = "protocol_metadata.registration_id"
_EMAIL_KEY = "protocol_metadata.named_contact_email"
_URL_KEYS = frozenset(
    f"protocol_metadata.{name}" for name in ("published_search_url", "published_protocol_url")
)
# Facts that are prose; every other one is stored on one line.
_LONG_KEYS = frozenset(
    f"protocol_metadata.{name}"
    for name in (
        "funding",
        "conflicts_of_interest",
        "other_registration_details",
        "same_author_existing_review",
    )
)

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (
    r"(?P<month>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
)
_DAY = r"(?P<day>\d{1,2})(?:st|nd|rd|th)?"
_YEAR = r"(?P<year>\d{4})"
_DATE_FORMS = tuple(
    re.compile(form)
    for form in (
        rf"{_YEAR}-(?P<month>\d{{2}})-(?P<day>\d{{2}})",
        rf"{_DAY} {_MONTH} {_YEAR}",
        rf"{_MONTH} {_DAY},? {_YEAR}",
        rf"(?P<first>\d{{1,2}})(?P<sep>[./\-])(?P<second>\d{{1,2}})(?P=sep){_YEAR}",
    )
)
# A date inside running text: a hyphen may join the two ends of a range.
_DATE_IN_TEXT = tuple(
    re.compile(rf"(?<!\w)(?<!\d[./])(?:{form.pattern})(?!\w)(?![./]\d)") for form in _DATE_FORMS
)
_DATE_KEYS = frozenset(
    f"protocol_metadata.{name}"
    for name in ("search_date_from", "search_date_to", "start_date", "completion_date")
)

_DIGIT_KEYS = _DATE_KEYS | {_REGISTRATION_KEY}

_STATUS_KEY = "protocol_metadata.review_status"
# Keys without commas. "Completed" alone, in any language, says nothing about
# publication, and no status means "not started": both are left out.
_STATUS_PHRASES: dict[str, ReviewStatusValue] = {
    "ongoing": "ongoing",
    "in progress": "ongoing",
    "em andamento": "ongoing",
    "en curso": "ongoing",
    "completed not published": "completed_not_published",
    "completed but not published": "completed_not_published",
    "concluída não publicada": "completed_not_published",
    "concluída mas não publicada": "completed_not_published",
    "concluida no publicada": "completed_not_published",
    "concluida pero no publicada": "completed_not_published",
    "finalizada no publicada": "completed_not_published",
    "finalizada pero no publicada": "completed_not_published",
    "completed and published": "completed_published",
    "completed published": "completed_published",
    "concluída e publicada": "completed_published",
    "concluida y publicada": "completed_published",
    "finalizada y publicada": "completed_published",
    "published and being updated": "completed_published_being_updated",
    "completed published and being updated": "completed_published_being_updated",
    "discontinued": "discontinued",
    "interrompida": "discontinued",
    "interrumpida": "discontinued",
}

# What introduces a status: "review" or "status", a linking verb or a mark.
_STATUS_LEAD = (
    r"(?:review|revisão|revisión|status|situação|estado)(?: status)?"
    r"(?: (?:is|was|has been|é|está|foi|encontra-se|se encontra|es|fue|ha sido|se encuentra))?"
    r"(?: ?: ?| - | )(?:review )?"
)
_VALUE_LEAD = re.compile(rf"(?:(?:the|this|a|la|esta) )?{_STATUS_LEAD}")
# No review at all, or "review" as a verb.
_NOT_A_STATUS_BEFORE = "".join(
    rf"(?<!\b{words} )"
    for words in (
        "no",
        "no other",
        "not a",
        "não há",
        "nenhuma",
        "ninguna",
        "no hay",
        "sem",
        "sin",
        "will",
        "to",
        "we",
    )
)
# The longer status it was cut from, or the noun the word describes.
_NOT_A_STATUS_AFTER = (
    r"(?!,? (?:and being updated|e em atualização|e sendo atualizada"
    r"|y en actualización|y siendo actualizada))"
    r"(?!,? (?:and|or) (?:completed|unpublished|published|planned)\b)"
    r"(?! (?:(?:clinical|randomi[sz]ed|registered) )?"
    r"(?:trials?|rcts?|studies|study|reviews?|research|treatment|recruitment"
    r"|ensaios|estudos|tratamento|ensayos|estudios|tratamiento)\b)"
)


def _fold(raw: str, *, casefold: bool = True) -> str:
    plain = unicodedata.normalize("NFKC", raw)
    # Format characters (soft hyphen, direction marks, BOM) are invisible.
    plain = "".join(char for char in plain if unicodedata.category(char) != "Cf")
    if casefold:
        plain = plain.casefold()
    return " ".join(plain.translate(_PUNCTUATION).split())


def _status(folded: str, text: str) -> ReviewStatusValue | None:
    lead = _VALUE_LEAD.match(folded)
    phrase = folded[lead.end() if lead else 0 :].rstrip(".")
    status = _STATUS_PHRASES.get(phrase.replace(",", ""))
    if status is None:
        return None
    pattern = (
        rf"{_NOT_A_STATUS_BEFORE}\b{_STATUS_LEAD}{re.escape(phrase)}(?!\w){_NOT_A_STATUS_AFTER}"
    )
    return status if re.search(pattern, text) else None


def _written(key: str, value: str, text: str) -> bool:
    folded, exact = _fold(value), _fold(value, casefold=False)
    # One word in capitals is a name or a code, not the common word it spells.
    capitals = " " not in exact and exact.isupper()
    needle = exact if capitals else folded
    if len(needle) < (2 if capitals else _MIN_CHARS):
        return False
    if key in _URL_KEYS:
        lines = (_fold(line, casefold=not capitals) for line in text.splitlines())
        haystack, end = "\n".join(lines), _LINK_END
    else:
        haystack, end = _fold(text, casefold=not capitals), _WORD_END
    if needle not in haystack:  # cheap, before a pattern is built from the value
        return False
    joiners = _ID_JOINERS_BEFORE if key == _REGISTRATION_KEY else _JOINERS
    start = rf"(?<!\w)(?<!\w{joiners})(?<!\d,(?=\d))"
    return re.search(f"{start}{re.escape(needle)}{end}", haystack) is not None


def _day(match: re.Match[str]) -> date | None:
    """The one day a matched date form names, or ``None``: impossible, or read two ways."""
    parts = match.groupdict()
    if "first" in parts:
        first, second = int(parts["first"]), int(parts["second"])
        if first <= 12 and second <= 12 and first != second:
            return None
        day, month = (first, second) if first > 12 or first == second else (second, first)
    else:
        name = parts["month"]
        day = int(parts["day"])
        month = int(name) if name.isdigit() else _MONTHS.index(name[:3]) + 1
    try:
        return date(int(parts["year"]), month, day)
    except ValueError:
        return None


def _value_day(folded: str) -> date | None:
    for form in _DATE_FORMS:
        if match := form.fullmatch(folded):
            return _day(match)
    return None


def _text_days(text: str) -> Iterator[date | None]:
    for form in _DATE_IN_TEXT:
        yield from (_day(match) for match in form.finditer(text))


def quoted_fact(key: str, value: str, text: str) -> str | None:
    """What to store for ``value``, or ``None``: it is not in ``text``."""
    folded = _fold(value)
    if key == _STATUS_KEY:
        return _status(folded, _fold(text))
    if key in _DIGIT_KEYS and not any(char.isdigit() for char in folded):
        return None
    if key == _EMAIL_KEY and "@" not in folded:
        return None
    if key in _DATE_KEYS:
        day = _value_day(folded)
        if day is not None and day in _text_days(_fold(text)):
            return day.isoformat()
    if not _written(key, value, text):
        return None
    return value.strip() if key in _LONG_KEYS else " ".join(value.split())
