"""The id a source gives a record, and whether the project already has that record.

Pure: no query. A strong id is the site's own number, read from the tag where that
site writes it, or the PMID. A row with neither gets a weak one, a fingerprint of its
own text (``fp:``), which only tells apart the rows of a file.

Two records can share an id (a site that numbers each export from 1, two untitled
editorials). So an id alone never makes two rows one record, and the second article
to hold it keeps it with a suffix, ``#2``. A ``#`` inside a site's number is escaped,
so what follows one is always our suffix.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from hashlib import sha256
from urllib.parse import unquote
from uuid import UUID

from app.repositories.record_id_repository import FINGERPRINT, MAX_HOLDERS, HeldId, nth_id
from app.schemas.article_import import RisArticleRecord
from app.services.article_source_normalization import normalize_doi, normalize_url
from app.services.duplicate_candidates import normalize_title

_MAX_LENGTH = 200
_WEAK = (FINGERPRINT, "zotero:")
_HOST = re.compile(r"^(?:https?://)?(?:[^/?#@]*@)?([^/?#:]+)", re.IGNORECASE)

InRun = tuple[str, UUID | None, int]  # an id of the run, its article, its position in the file


def identity(record: RisArticleRecord) -> tuple[str | None, str | None, str | None]:
    """The record's PMID, DOI and landing URL as they are stored and matched."""
    pmid = (record.pmid or "").strip() or None
    return pmid, normalize_doi(record.doi), normalize_url(record.url_landing)


def _folded(value: str | None) -> str:
    """Letters and digits only; a text that has none stands for itself."""
    text = (value or "").strip()
    return normalize_title(unicodedata.normalize("NFKC", text)) or text


def _digest(value: str, length: int) -> str:
    return sha256(value.encode()).hexdigest()[:length]


def title_key(title: str) -> str:
    """Equal for titles that differ only in case, spaces and punctuation."""
    return _digest(_folded(title), 16)


def _fingerprint(record: RisArticleRecord) -> str:
    parts = (
        _folded(record.title),
        record.publication_year,
        _folded((record.authors or [""])[0]),
        _folded(record.journal_title),
        (record.pages or "").strip(),
    )
    return FINGERPRINT + _digest(json.dumps(parts), 32)


def _values(record: RisArticleRecord, tag: str) -> list[str]:
    return [text for value in record.ris_fields.get(tag, []) if (text := value.strip())]


def _first(record: RisArticleRecord, tag: str) -> str | None:
    return next(iter(_values(record, tag)), None)


def _hosts(record: RisArticleRecord, tag: str) -> list[str]:
    found = (_HOST.match(value) for value in _values(record, tag))
    return [match[1].lower() for match in found if match]


def _points_to(record: RisArticleRecord, tag: str, domain: str) -> bool:
    return any(f".{host}".endswith(f".{domain}") for host in _hosts(record, tag))


def _url_parameter(record: RisArticleRecord, tag: str, name: str) -> str | None:
    pattern = re.compile(rf"[?&]{name}=([^&#\s]+)", re.IGNORECASE)
    found = (pattern.search(value) for value in _values(record, tag))
    return next((unquote(match[1]) for match in found if match), None)


def _site_numbers(record: RisArticleRecord) -> Sequence[str | None]:
    """The record's number in the site that wrote the file, best choice first."""
    number, database = _first(record, "AN"), _first(record, "DB")
    if _points_to(record, "UR", "embase.com"):
        return (_first(record, "U2"),)
    if _points_to(record, "UR", "scopus.com"):
        return (_url_parameter(record, "UR", "eid"),)
    if number and number.startswith("WOS:"):
        return (number,)
    if _first(record, "DP") == "EBSCOhost":
        return (f"{database}:{number}" if database and number else None,)
    if (database or "").startswith("Ovid") or any("ovidsp" in h for h in _hosts(record, "L2")):
        return (number, _first(record, "ID"), _url_parameter(record, "L2", "AN"))
    if _points_to(record, "DP", "bvsalud.org"):
        return (_first(record, "ID"),)
    if _first(record, "SF") == "ClinicalTrials.gov":
        return (number,)
    return ()


def record_id(record: RisArticleRecord, source: str) -> str:
    """The record's strong id in ``source``, else its fingerprint; never with a suffix."""
    pmid = identity(record)[0]
    numbers = _site_numbers(record)
    for choice in (pmid, *numbers) if source == "pubmed" else (*numbers, pmid):
        escaped = (choice or "").strip().replace("#", "%23")
        # A NUL cannot be stored, and a number must not pass for an id made here.
        if (
            0 < len(escaped) <= _MAX_LENGTH
            and "\x00" not in escaped
            and not escaped.startswith(_WEAK)
        ):
            return escaped
    return _fingerprint(record)


def _shares_identifier(record: RisArticleRecord, held: HeldId) -> bool:
    pmid, doi, _ = identity(record)
    return (pmid is not None and pmid == held.pmid) or (doi is not None and doi == held.doi)


def _same_title(record: RisArticleRecord, held: HeldId) -> bool:
    """The article's title or the one the source gave, when no PMID or DOI says otherwise."""
    pmid, doi, _ = identity(record)
    if (pmid and held.pmid and pmid != held.pmid) or (doi and held.doi and doi != held.doi):
        return False
    return title_key(record.title) in (held.event_title_key, title_key(held.article_title))


def _family(held_id: str) -> str:
    return held_id.split("#", 1)[0]


def _fingerprint_positions(in_run: Iterable[InRun]) -> defaultdict[str, set[int]]:
    """Where the run has each fingerprint."""
    positions: defaultdict[str, set[int]] = defaultdict(set)
    for held_id, _, position in in_run:
        if held_id.startswith(FINGERPRINT):
            positions[_family(held_id)].add(position)
    return positions


def ids_to_look_up(rows: Sequence[tuple[int, str]], in_run: Iterable[InRun]) -> set[str]:
    """What ``RecordIdRepository.held`` must read for a batch of (position, base id).

    The strong bases, and every numbered fingerprint a row of the batch can come to have.
    """
    positions = _fingerprint_positions(in_run)
    start = min((position for position, _ in rows), default=0)
    ids: set[str] = set()
    for base, count in Counter(base for _, base in rows).items():
        if not base.startswith(FINGERPRINT):
            ids.add(base)
            continue
        before = sum(position < start for position in positions[base])
        ids.update(nth_id(base, n) for n in range(before + 1, len(positions[base]) + count + 1))
    return ids


class SeenRecords:
    """The records the project already has, for one batch, kept up to date as it is written.

    ``by_position`` comes from earlier imports of the same file, ``held`` from the ids in
    the batch's source, ``in_run`` from the batch's own run.
    """

    def __init__(
        self,
        *,
        by_position: Mapping[int, UUID],
        held: Iterable[HeldId],
        in_run: Sequence[InRun],
    ) -> None:
        self._by_position = by_position
        self._in_run = {(held_id, article_id) for held_id, article_id, _ in in_run}
        self._fingerprints = _fingerprint_positions(in_run)
        self._held: defaultdict[str, list[HeldId]] = defaultdict(list)
        for one in held:
            self._add(one)

    def _add(self, held: HeldId) -> None:
        """A strong id is looked up by its family, a fingerprint exactly as it is."""
        weak = held.record_id.startswith(FINGERPRINT)
        self._held[held.record_id if weak else _family(held.record_id)].append(held)

    def _numbered(self, position: int, fingerprint: str) -> str:
        """Equal fingerprints are told apart by their order in the file."""
        lower = sum(other < position for other in self._fingerprints[fingerprint])
        return nth_id(fingerprint, lower + 1)

    def find(self, position: int, record: RisArticleRecord, base: str) -> UUID | None:
        """The article that is this record: by its place in the same file, then by its id."""
        if position in self._by_position:
            return self._by_position[position]
        key = self._numbered(position, base) if base.startswith(FINGERPRINT) else base
        candidates = self._held.get(key, [])
        for is_same in (_shares_identifier, _same_title):
            for held in candidates:
                if is_same(record, held):
                    return held.article_id
        return None

    def store(
        self, position: int, record: RisArticleRecord, base: str, article_id: UUID
    ) -> tuple[str, bool]:
        """The id to write for the record, and whether this run already holds it for the article.

        Call it only for an article that is stored: later rows are matched to it.
        """
        new_id = None if base.startswith(FINGERPRINT) else self._strong_id(base, article_id)
        if new_id is None:
            fingerprint = _fingerprint(record)
            new_id = self._numbered(position, fingerprint)
            self._fingerprints[fingerprint].add(position)
        repeated = (new_id, article_id) in self._in_run
        self._in_run.add((new_id, article_id))
        pmid, doi, _ = identity(record)
        self._add(
            HeldId(new_id, article_id, title_key(record.title), record.title, pmid=pmid, doi=doi)
        )
        return new_id, repeated

    def _strong_id(self, base: str, article_id: UUID) -> str | None:
        """The article's own id of the family, else the first free one; None when all are taken."""
        family = self._held.get(base, [])
        for held in family:
            if held.article_id == article_id:
                return held.record_id
        taken = {held.record_id for held in family}
        free = (nth_id(base, n) for n in range(1, MAX_HOLDERS + 1))
        return next((one for one in free if one not in taken), None)
