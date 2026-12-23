"""Is a fact written in the person's text? Pure code, never the model.

The words must stand in the text, both sides folded the same way (Unicode form,
case, curly quotes, dashes, white space). That proves they were written, not
that they are about the field they are put in. Everything here fails closed: a
fact it cannot find is left out.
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
_JOINERS = r"[.\-_/@+?#=&%\u00ad\u200b-\u200d\u2060]"
_WORD_START = rf"(?<!\w)(?<!\w{_JOINERS})(?<!\d,(?=\d))"
_WORD_END = rf"(?!\w)(?!{_JOINERS}\w)(?!(?<=\d),\d)"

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

_STATUS_KEY = "protocol_metadata.review_status"
_STATUS_PHRASES: dict[str, ReviewStatusValue] = {
    "ongoing": "ongoing",
    "in progress": "ongoing",
    "completed not published": "completed_not_published",
    "completed but not published": "completed_not_published",
    "completed and published": "completed_published",
    "completed published": "completed_published",
    "published and being updated": "completed_published_being_updated",
    "completed published and being updated": "completed_published_being_updated",
    "discontinued": "discontinued",
}


def _fold(raw: str) -> str:
    plain = unicodedata.normalize("NFKC", raw).casefold().translate(_PUNCTUATION)
    return " ".join(plain.split())


def _written(folded: str, text: str) -> bool:
    if len(folded) < _MIN_CHARS:
        return False
    return re.search(f"{_WORD_START}{re.escape(folded)}{_WORD_END}", text) is not None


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
    folded, haystack = _fold(value), _fold(text)
    if key in _DATE_KEYS:
        day = _value_day(folded)
        if day is not None and day in _text_days(haystack):
            return day.isoformat()
    if not _written(folded, haystack):
        return None
    if key == _STATUS_KEY:
        lead = "the review is " if folded.startswith("the review is ") else "review "
        return _STATUS_PHRASES.get(folded.removeprefix(lead))
    return value.strip()
