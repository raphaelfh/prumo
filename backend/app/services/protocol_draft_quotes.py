"""Is a fact written in the person's text? Pure code, never the model.

The words must stand in the text, both sides folded the same way (Unicode form,
invisible marks, case, curly quotes, dashes, white space). That proves they were
written, not that they are about the field they are put in. A review status is
stricter: it must stand alone under its label, as a form or a table states it, in
English, Portuguese or Spanish. Everything here fails closed: a fact it cannot find is left out.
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
# A registry number or DOI is also read off the end of a link or after "ID=".
_ID_JOINERS_BEFORE = r"[.\-_@+?#&%]"
_WORD_END = rf"(?!\w)(?!{_JOINERS}\w)(?!(?<=\d),\d)"

# A link ends where only closing punctuation is left of its run of characters,
# and it was not cut where a line wraps: before or after a mark of the link.
_TAIL = r"""[/.,;:!?)\]}>"']*"""
_LINK_END = (
    rf"(?!{_TAIL}[^\s/.,;:!?)\]}}>\"'])"
    rf"(?!{_TAIL}(?<=[\-_=?&#%])\n)"
    # After "/" a line of words is prose; a single run is the rest of the link.
    rf"(?!{_TAIL}(?<=/)\n\S+(?![^\n]))"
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
# Without commas. "Completed" alone, in any language, says nothing about
# publication, and no status means "not started": both are left out.
_STATUS_WORDS: dict[ReviewStatusValue, tuple[str, ...]] = {
    "ongoing": ("ongoing", "in progress", "em andamento", "em curso", "en curso", "en progreso"),
    "completed_not_published": (
        "completed not published",
        "completed but not published",
        "concluída não publicada",
        "concluída mas não publicada",
        "concluida no publicada",
        "concluida pero no publicada",
        "finalizada no publicada",
        "finalizada pero no publicada",
        "completada no publicada",
        "completada y no publicada",
        "completada pero no publicada",
    ),
    "completed_published": (
        "completed and published",
        "completed published",
        "concluída e publicada",
        "concluida y publicada",
        "finalizada y publicada",
        "completada y publicada",
    ),
    "completed_published_being_updated": (
        "published and being updated",
        "completed published and being updated",
    ),
    "discontinued": ("discontinued", "interrompida", "interrumpida", "descontinuada"),
}
# A form that says "Status:" may answer in the masculine.
_FEMININE = re.compile(
    r"(conclu[ií]d|finalizad|completad|publicad|interrompid|interrumpid|descontinuad)a\b"
)
_STATUS_PHRASES: dict[str, ReviewStatusValue] = {
    form: status
    for status, phrases in _STATUS_WORDS.items()
    for phrase in phrases
    for form in (phrase, _FEMININE.sub(r"\1o", phrase))
}

_REVIEW_KIND = r"(?: (?:sistemática|de escopo|de alcance))?"
_STATUS_LABEL = (
    r"(?:(?:systematic )?review status|status(?: of the (?:systematic )?review)?"
    rf"|(?:status|situação) da revisão{_REVIEW_KIND}|estado de la revisión{_REVIEW_KIND})"
)
# The label with its answer in the same cell, or alone in the cell before it.
_LABEL_AND_ANSWER = re.compile(rf"{_STATUS_LABEL}(?: ?:| -) ?(?P<answer>.+)")
_LABEL_ALONE = re.compile(rf"{_STATUS_LABEL}(?: ?:| -)?")


def _fold(raw: str, *, casefold: bool = True) -> str:
    plain = unicodedata.normalize("NFKC", raw)
    # Format characters (soft hyphen, direction marks, BOM) are invisible.
    plain = "".join(char for char in plain if unicodedata.category(char) != "Cf")
    if casefold:
        plain = plain.casefold()
    return " ".join(plain.translate(_PUNCTUATION).split())


def _phrase(answer: str) -> str:
    """A folded answer as the table spells it; PROSPERO writes "Review Ongoing"."""
    return answer.removeprefix("review ").rstrip(".").replace(",", "")


def _status(folded: str, text: str) -> ReviewStatusValue | None:
    """The status of ``folded``, when a label of the text is answered by exactly it."""
    labelled = _LABEL_AND_ANSWER.fullmatch(folded)
    wanted = _phrase(labelled["answer"] if labelled else folded)
    status = _STATUS_PHRASES.get(wanted)
    if status is None:
        return None
    cells = [
        cell
        for line in text.splitlines()
        for part in re.split(r"[\t|]", line)
        if (cell := _fold(part))
    ]
    for cell, following in zip(cells, [*cells[1:], ""], strict=True):
        if match := _LABEL_AND_ANSWER.fullmatch(cell):
            answer = match["answer"]
        elif _LABEL_ALONE.fullmatch(cell):
            answer = following
        else:
            continue
        if _phrase(answer) == wanted:
            return status
    return None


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
    # Digits after "/" or "=" are a piece of a path or a fraction, not a number.
    names_itself = needle[0].isalpha() or needle.startswith("10.")
    joiners = _ID_JOINERS_BEFORE if key == _REGISTRATION_KEY and names_itself else _JOINERS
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
        return _status(folded, text)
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
