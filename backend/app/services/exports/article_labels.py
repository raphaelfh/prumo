"""How an export names an article: "Surname Year", kept apart by a letter."""

import re
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from app.services.exports.rater_labels import letter_for, short_id

#: Lowercase surname particles: a trailing "<particle...> <Name>" run is all
#: surname ("De Feo", "van der Berg").
# fmt: off
_SURNAME_PARTICLES = frozenset({
    "de", "del", "della", "der", "den", "da", "das", "dos", "di", "du", "van", "von",
    "la", "le", "lo", "ter", "ten", "af", "av", "bin", "ibn", "al",
})
# fmt: on


def _are_initials(token: str) -> bool:
    """One to three capitals after a surname, as PubMed writes them: "Nguyen T", "Smith JA", "Smith J.A.".
    A surname in capitals after the given name ("Wei LI") reads the same, and is far rarer."""
    letters = re.sub(r"[.\-]", "", token)
    return 1 <= len(letters) <= 3 and letters.isalpha() and letters.isupper()


def _extract_surname(first_author: str) -> str:
    """Publication-style surname keeping particles: "Carlo De Feo" → "De Feo";
    "van der Berg, Anna" → "van der Berg" (the text before a comma);
    "Nguyen T" → "Nguyen" (the text before trailing initials)."""
    cleaned = first_author.strip()
    if not cleaned:
        return ""
    if "," in cleaned:
        # "Surname[, given]" — the surname is everything before the comma,
        # which already includes any particle (e.g. "van der Berg, Anna").
        return cleaned.split(",", 1)[0].strip()

    tokens = cleaned.split()
    if len(tokens) == 1:
        return tokens[0]
    if _are_initials(tokens[-1]):
        while len(tokens) > 1 and _are_initials(tokens[-1]):
            tokens.pop()
        return " ".join(tokens)

    # Walk back from the last token; absorb leading particle tokens.
    surname_tokens = [tokens[-1]]
    idx = len(tokens) - 2
    while idx >= 0 and tokens[idx].lower() in _SURNAME_PARTICLES:
        surname_tokens.insert(0, tokens[idx])
        idx -= 1
    return " ".join(surname_tokens)


def base_label(
    title: str | None,
    authors: list[str] | None,
    year: int | None,
    article_id: UUID,
) -> str:
    """The label "Surname Year" (particle-aware), else the surname, else
    ``title[:60]``, else the short id."""
    surname = _extract_surname(authors[0] or "") if authors else ""
    if surname:
        return f"{surname} {year}" if year is not None else surname
    return title[:60] if title else short_id(article_id)


def suffix_labels(rows: Sequence[tuple[UUID, str, datetime]]) -> dict[UUID, str]:
    """D2: in ``(created_at, id)`` order the first of a label keeps it bare;
    later ones append ``b``, ``c``, … so a label is stable once it appears."""
    seen: dict[str, int] = {}
    out: dict[UUID, str] = {}
    for aid, label, _ in sorted(rows, key=lambda r: (r[2], str(r[0]))):
        n = seen.get(label, 0)
        seen[label] = n + 1
        out[aid] = label + letter_for(n).lower() if n else label
    return out
