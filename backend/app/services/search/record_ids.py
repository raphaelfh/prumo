"""The id a source gives a record, and whether the project already has that record.

Pure: no query. A strong id is the site's own number, read from the tag where that
site writes it, or the PMID. A row with neither gets a weak one, a fingerprint of its
own text (``fp:``), which only tells apart the rows of a file.

Two records can share an id (a site that numbers each export from 1, two untitled
editorials). So an id alone never makes two rows one record, and the second article
to hold it keeps it with a suffix, ``#2``. A ``#`` inside a site's number is escaped,
so what follows one is always our suffix.

When nine articles share a site's number, the next one gets a fingerprint of the number
and the row's text. It names one record of the source, so it is matched as the number is.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from hashlib import sha256
from itertools import chain, count
from urllib.parse import unquote
from uuid import UUID

from app.repositories.article_repository import StoredArticle
from app.repositories.record_id_repository import (
    FINGERPRINT,
    MAX_HOLDERS,
    WEAK,
    HeldId,
    StrongId,
    nth_id,
)
from app.schemas.article_import import RisArticleRecord
from app.services.article_source_normalization import normalize_doi, normalize_url
from app.services.duplicate_rules import normalize_title

_MAX_LENGTH = 200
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


def _fingerprint(record: RisArticleRecord, *number: str) -> str:
    """Of the row's text, and of its number when that one has no room left."""
    parts = (
        *number,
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
            and not escaped.startswith(WEAK)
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


def id_bases(record: RisArticleRecord, base: str) -> tuple[str, ...]:
    """Every base the record's id can have: ``base``, then what replaces a full site number."""
    return (base,) if base.startswith(FINGERPRINT) else (base, _fingerprint(record, base))


def _family(held_id: str) -> str:
    return held_id.split("#", 1)[0]


def has_another_number(held_id: str | None, base: str) -> bool:
    """Whether a strong id is not of ``base``, the strong id its record has in the source now.

    PubMed's is the PMID, every other source's the site's number, so a file that gets its
    search after an import can need it. A record without a strong id keeps what it has.
    """
    return (
        held_id is not None
        and not held_id.startswith(WEAK)
        and not base.startswith(FINGERPRINT)
        and _family(held_id) != base
    )


def _fingerprints(in_run: Iterable[InRun]) -> defaultdict[str, dict[int, str]]:
    """The numbered ids the run has of each fingerprint, by position in the file."""
    found: defaultdict[str, dict[int, str]] = defaultdict(dict)
    for held_id, _, position in in_run:
        if held_id.startswith(FINGERPRINT):
            found[_family(held_id)][position] = held_id
    return found


def _own_or_free(
    holders: Collection[tuple[str, UUID]], article_id: UUID, ids: Iterable[str]
) -> str:
    """The id the article has already, else the first of ``ids`` that nobody holds."""
    own = next((held_id for held_id, holder in holders if holder == article_id), None)
    if own is not None:
        return own
    taken = {held_id for held_id, _ in holders}
    return next(one for one in ids if one not in taken)


def renamed_ids(held: Sequence[StrongId]) -> dict[UUID, str]:
    """The new id of each event that changes when its run gets another source.

    ``held`` is oldest first. There is no row here to make the fingerprint of a tenth
    holder from, so its suffixes go on past ``MAX_HOLDERS``.
    """
    holders: defaultdict[str, list[tuple[str, UUID]]] = defaultdict(list)
    for one in held:
        if not one.to_rename:
            holders[_family(one.record_id)].append((one.record_id, one.article_id))
    changed: dict[UUID, str] = {}
    for one in held:
        if not one.to_rename:
            continue
        family = _family(one.record_id)
        free = (nth_id(family, n) for n in count(1))
        new_id = _own_or_free(holders[family], one.article_id, free)
        holders[family].append((new_id, one.article_id))
        if new_id != one.record_id:
            changed[one.event_id] = new_id
    return changed


def ids_to_look_up(
    rows: Sequence[tuple[int, RisArticleRecord, str]], in_run: Iterable[InRun]
) -> set[str]:
    """What ``RecordIdRepository.held`` must read for a batch of (position, record, base id).

    The strong bases with every id that can replace them, and every numbered fingerprint
    a row of the batch can come to have.
    """
    fingerprints = _fingerprints(in_run)
    start = min((position for position, _, _ in rows), default=0)
    ids: set[str] = set()
    weak: Counter[str] = Counter()
    for _, record, base in rows:
        if base.startswith(FINGERPRINT):
            weak[base] += 1
            continue
        strong, overflow = id_bases(record, base)
        ids.add(strong)
        ids.update(nth_id(overflow, n) for n in range(1, MAX_HOLDERS + 1))
    for base, times in weak.items():
        in_file = fingerprints[base]
        before = sum(position < start for position in in_file)
        ids.update(nth_id(base, n) for n in range(before + 1, len(in_file) + times + 1))
    return ids


class SeenRecords:
    """The records the project already has, for one batch, kept up to date as it is written.

    ``by_position`` comes from earlier imports of the same file, ``held`` from the ids in
    the batch's source, ``in_run`` from the batch's own run. ``matched`` are the stored
    articles a row may be matched to by its PMID, DOI or URL.
    """

    def __init__(
        self,
        *,
        by_position: Mapping[int, StoredArticle],
        held: Iterable[HeldId],
        in_run: Sequence[InRun],
        matched: Iterable[StoredArticle],
    ) -> None:
        self._by_position = by_position
        self._in_run = {(held_id, article_id) for held_id, article_id, _ in in_run}
        self._fingerprints = _fingerprints(in_run)
        self._articles = {article.id: article for article in chain(by_position.values(), matched)}
        self._held: defaultdict[str, list[HeldId]] = defaultdict(list)
        for one in held:
            self._add(one)

    def _add(self, held: HeldId) -> None:
        """A strong id is looked up by its family, a fingerprint exactly as it is."""
        self._articles.setdefault(
            held.article_id,
            StoredArticle(held.article_id, held.article_title, held.pmid, held.doi),
        )
        weak = held.record_id.startswith(FINGERPRINT)
        self._held[held.record_id if weak else _family(held.record_id)].append(held)

    def _numbered(self, position: int, fingerprint: str) -> str:
        """Equal fingerprints are told apart by their order in the file.

        Each is another record of it, so an id the run has at another position is passed
        over: batches written out of order would else match two rows to one article.
        """
        others = {at: one for at, one in self._fingerprints[fingerprint].items() if at != position}
        taken = set(others.values())
        lower = sum(at < position for at in others)
        return next(one for n in count(lower + 1) if (one := nth_id(fingerprint, n)) not in taken)

    def find(self, position: int, record: RisArticleRecord, base: str) -> UUID | None:
        """The article that is this record: by its place in the same file, then by its id."""
        if position in self._by_position:
            return self._by_position[position].id
        if base.startswith(FINGERPRINT):
            candidates = self._held.get(self._numbered(position, base), [])
        else:
            candidates = self._holders(record, base)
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
        if base.startswith(FINGERPRINT):
            new_id = self._numbered(position, base)
            self._fingerprints[base][position] = new_id
        else:
            new_id = self._strong_id(record, base, article_id)
        repeated = (new_id, article_id) in self._in_run
        self._in_run.add((new_id, article_id))
        self._hold(new_id, record, article_id)
        return new_id, repeated

    def _hold(self, new_id: str, record: RisArticleRecord, article_id: UUID) -> None:
        pmid, doi, _ = identity(record)
        # An article that no read brought is the one just made from this row.
        article = self._articles.get(article_id, StoredArticle(article_id, record.title, pmid, doi))
        self._add(
            HeldId(
                new_id,
                article_id,
                title_key(record.title),
                article.title,
                pmid=article.pmid,
                doi=article.doi,
            )
        )

    def renumber(
        self, record: RisArticleRecord, base: str, article_id: UUID, *, in_this_run: bool
    ) -> str:
        """The id for an event the project already has for this record, for ``base``."""
        new_id = self._strong_id(record, base, article_id)
        if in_this_run:
            self._in_run.add((new_id, article_id))
        self._hold(new_id, record, article_id)
        return new_id

    def _holders(self, record: RisArticleRecord, base: str) -> list[HeldId]:
        """Who holds the site's number, or the fingerprint that replaces it when it is full."""
        strong, overflow = id_bases(record, base)
        replaced = (self._held.get(nth_id(overflow, n), []) for n in range(1, MAX_HOLDERS + 1))
        return [*self._held.get(strong, []), *chain.from_iterable(replaced)]

    def _strong_id(self, record: RisArticleRecord, base: str, article_id: UUID) -> str:
        """The id the article has already, else the first free one."""
        holders = self._holders(record, base)
        strong, overflow = id_bases(record, base)
        free = chain(
            (nth_id(strong, n) for n in range(1, MAX_HOLDERS + 1)),
            (nth_id(overflow, n) for n in count(1)),
        )
        return _own_or_free(
            [(held.record_id, held.article_id) for held in holders], article_id, free
        )
