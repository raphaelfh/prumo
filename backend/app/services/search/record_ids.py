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

A link proves less than an id: one PDF holds the abstracts of a whole congress. What it
takes for two records with one link to be one study is ``is_same_study``. When in doubt they
are two: a copy too many is in the project to be seen, and nobody sees a lost study. The
duplicate check offers such a copy only when the titles are alike, so not a translated or a very
short one.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from html import unescape
from itertools import chain, count
from urllib.parse import unquote
from uuid import UUID

from app.repositories.article_repository import StoredArticle
from app.repositories.record_id_repository import (
    FINGERPRINT,
    MAX_HOLDERS,
    WEAK,
    FileEvent,
    HeldId,
    StrongId,
    nth_id,
)
from app.schemas.article_import import RisArticleRecord
from app.services.article_source_normalization import normalize_doi, normalize_url
from app.services.duplicate_rules import normalize_title

_MAX_LENGTH = 200
_HOST = re.compile(r"^(?:https?://)?(?:[^/?#@]*@)?([^/?#:]+)", re.IGNORECASE)

#: The page of one study in ClinicalTrials.gov, in its present and older addresses.
_STUDY_PAGE = re.compile(
    r"^https?://(?:[\w-]+\.)*clinicaltrials\.gov/(?:study|show|ct2/show(?:/\w+)?)/NCT\d{8}(?!\d)",
    re.IGNORECASE,
)

#: How a volume, an issue or a page can start: it says what the number is. Never of a word.
_NUMBER_PREFIX = re.compile(r"^\W*(?:vol|v|no|n|pp|p)(?![^\W\d_])")
#: Up to the first dash after a digit: ``P-123-P-125`` starts at ``P-123``.
_START_PAGE = re.compile(r"\D*\d[^-\u2010-\u2015\u2212]*|[^-\u2010-\u2015\u2212]+")

#: Written where a record has no such number, letters only: ``N/A``, ``[s.n.]``.
_NO_NUMBER = frozenset({"na", "sn"})
#: LILACS writes links in the page tags, and articles from before the parser left them out
#: (``LINK`` in risParser.ts) keep them as pages.
_LINK = re.compile(r"\s*(?:[a-z][a-z0-9+.-]*://|www\.)", re.IGNORECASE)

#: By article, the ``title_key`` of every title it is known by: its own, and those of its events.
KnownTitles = defaultdict[UUID, set[str]]

_NO_ARTICLE = UUID(int=0)

InRun = tuple[str, UUID | None, int]  # an id of the run, its article, its position in the file


def identity(record: RisArticleRecord) -> tuple[str | None, str | None, str | None]:
    """The record's PMID, DOI and landing URL as they are stored and matched."""
    pmid = (record.pmid or "").strip() or None
    return pmid, normalize_doi(record.doi), normalize_url(record.url_landing)


def new_article(article_id: UUID, record: RisArticleRecord) -> StoredArticle:
    """The article that is made from the record."""
    pmid, doi, url = identity(record)
    return StoredArticle(
        article_id,
        record.title,
        pmid,
        doi,
        url,
        record.publication_year,
        next(iter(record.authors or ()), None),
        record.volume,
        record.issue,
        record.pages,
    )


def _folded(value: str | None) -> str:
    """Letters and digits only; a text that has none stands for itself."""
    text = (value or "").strip()
    return normalize_title(unicodedata.normalize("NFKC", text)) or text


def _digest(value: str, length: int) -> str:
    return sha256(value.encode()).hexdigest()[:length]


def title_key(title: str) -> str:
    """Equal for titles that differ only in case, spaces and punctuation."""
    return _digest(_folded(title), 16)


def _own_title_keys(title: str) -> set[str]:
    """Of an article's title as it is stored, and decoded.

    An older parser stored character references (``&amp;``) as they are written.
    ``title_key`` itself decodes nothing: events keep its values.
    """
    return {title_key(title), title_key(unescape(title))} if "&" in title else {title_key(title)}


def known_titles(
    articles: Iterable[StoredArticle], kept: Iterable[tuple[UUID, str]]
) -> KnownTitles:
    titles: KnownTitles = defaultdict(set)
    for article in articles:
        titles[article.id].update(_own_title_keys(article.title))
    for article_id, key in kept:
        titles[article_id].add(key)
    return titles


def _name_words(name: str) -> tuple[str, ...]:
    """Folded, without accents or punctuation."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return tuple(word for part in plain.split() if (word := normalize_title(part)))


def _full_name_words(name: str) -> tuple[str, ...]:
    """Of a name written without a comma, initials left out (``Silva JA``, ``J. Silva``)."""
    parts = name.replace(".", ". ").split()
    long = [part for n, part in enumerate(parts) if not _is_initials(part, first=n == 0)]
    return _name_words(" ".join(long)) or _name_words(name)


def _is_initials(part: str, *, first: bool) -> bool:
    """Two or three capitals too, but not in front: ``LI Wei``."""
    letters = [c for c in part if c.isalpha()]
    return len(letters) <= 1 or (not first and len(letters) <= 3 and part.isupper())


# A link with thousands of articles compares each of their authors with every row of a batch.
@lru_cache(maxsize=32_768)
def _family_name(author: str) -> tuple[tuple[str, ...], bool]:
    """The words of the name to compare, and whether they are the family name alone.

    It stands before the comma. Without one it can be at either end of the name. An older
    parser stored character references (``M&uuml;ller``) as they are written.
    """
    author = unescape(author)
    if "," in author:
        return _name_words(author.split(",", 1)[0]), True
    return _full_name_words(author), False


def _other_family_name(one: str | None, other: str | None) -> bool:
    """Whether two authors, both known, have different family names."""
    if not one or not other:
        return False
    (a, a_is_family), (b, b_is_family) = _family_name(one), _family_name(other)
    if not a or not b or "".join(a) == "".join(b):
        return False
    if a_is_family and b_is_family:
        return True
    a_at_an_end = not b_is_family and a in (b[: len(a)], b[-len(a) :])
    b_at_an_end = not a_is_family and b in (a[: len(b)], a[-len(b) :])
    return not (a_at_an_end or b_at_an_end)


@lru_cache(maxsize=32_768)
def _number(value: str | None) -> str:
    """A volume, an issue or a page to compare: ``Vol. 03`` is ``3``. Empty when unknown."""
    text = unicodedata.normalize("NFKC", value or "").casefold()
    if normalize_title(text) in _NO_NUMBER:
        return ""
    number = normalize_title(_NUMBER_PREFIX.sub("", text, count=1)) or normalize_title(text)
    return number.lstrip("0") or number[:1]


@lru_cache(maxsize=32_768)
def _start_page(pages: str | None) -> str:
    """Empty when unknown, as when a link stands in its place."""
    if _LINK.match(pages or ""):
        return ""
    start = _START_PAGE.match((pages or "").strip())
    return _number(start[0]) if start else ""


def _differ(one: object, other: object) -> bool:
    return bool(one) and bool(other) and one != other


@dataclass(frozen=True, slots=True)
class _Study:
    """What tells two studies with one title apart, ready to compare. Empty means unknown."""

    pmid: str | None
    doi: str | None
    url: str | None
    is_study_page: bool  # the link is a registered study's own
    year: int | None
    volume: str
    issue: str
    start_page: str
    first_author: str | None

    @classmethod
    def of(cls, article: StoredArticle) -> _Study:
        url = article.url_landing
        return cls(
            article.pmid,
            article.doi,
            url,
            url is not None and _STUDY_PAGE.match(url) is not None,
            article.publication_year,
            _number(article.volume),
            _number(article.issue),
            _start_page(article.pages),
            article.first_author,
        )

    @classmethod
    def of_record(cls, record: RisArticleRecord) -> _Study:
        return cls.of(new_article(_NO_ARTICLE, record))

    def is_that_of(self, article: _Study, *, titles_agree: bool) -> bool:
        """The rule of ``is_same_study``."""
        if self.is_study_page and self.url == article.url:
            return True
        return titles_agree and not self._contradicts(article)

    def _contradicts(self, other: _Study) -> bool:
        """Whether something that both have says they are two studies."""
        return (
            _differ(self.pmid, other.pmid)
            or _differ(self.doi, other.doi)
            or _differ(self.url, other.url)
            or _differ(self.year, other.year)
            or _differ(self.volume, other.volume)
            or _differ(self.issue, other.issue)
            or _differ(self.start_page, other.start_page)
            or _other_family_name(self.first_author, other.first_author)
        )


def is_same_study(
    record: RisArticleRecord, article: StoredArticle, titles: Collection[str]
) -> bool:
    """Whether a record is the study of an article it shares no PMID or DOI with.

    The one rule for a match by link, and for judging again a join that an earlier import may
    have made by the link alone. A known title has to agree (``titles`` are the article's), and
    no PMID, DOI, link, year, volume, issue, start page or first author that both have may
    differ. The page of a study in ClinicalTrials.gov is that study's own, whatever the title.
    """
    titles_agree = title_key(record.title) in titles
    return _Study.of_record(record).is_that_of(_Study.of(article), titles_agree=titles_agree)


class IdentityIndex:
    """The stored articles a batch's rows can match: by PMID, then by DOI, then by link.

    ``articles`` are oldest first. A PMID or DOI keeps its first article; a link keeps them
    all, and the first that ``is_same_study`` accepts wins. ``titles`` is shared with
    ``SeenRecords`` and grows by ``learn``.
    """

    def __init__(self, articles: Iterable[StoredArticle], titles: KnownTitles) -> None:
        self._titles = titles
        self._by_pmid: dict[str, UUID] = {}
        self._by_doi: dict[str, UUID] = {}
        self._linked: list[tuple[UUID, _Study]] = []
        self._place: dict[UUID, int] = {}
        # By link, then by title: one link can lead to thousands of articles.
        self._by_title: defaultdict[tuple[str, str], set[int]] = defaultdict(set)
        self._by_link: dict[str, int] = {}
        for article in articles:
            self.add(article)

    def add(self, article: StoredArticle) -> None:
        if article.pmid:
            self._by_pmid.setdefault(article.pmid, article.id)
        if article.doi:
            self._by_doi.setdefault(article.doi, article.id)
        if article.url_landing:
            place = self._place[article.id] = len(self._linked)
            self._linked.append((article.id, _Study.of(article)))
            self._by_link.setdefault(article.url_landing, place)
        self.learn(article.id, *_own_title_keys(article.title), *self._titles[article.id])

    def learn(self, article_id: UUID, *keys: str) -> None:
        """More titles the article is known by."""
        self._titles[article_id].update(keys)
        if (place := self._place.get(article_id)) is not None:
            url = self._linked[place][1].url or ""
            for key in keys:
                self._by_title[(url, key)].add(place)

    def find(self, record: RisArticleRecord) -> UUID | None:
        study, key = _Study.of_record(record), title_key(record.title)
        if study.pmid is not None and study.pmid in self._by_pmid:
            return self._by_pmid[study.pmid]
        if study.doi is not None and study.doi in self._by_doi:
            return self._by_doi[study.doi]
        url = study.url
        if url is None or url not in self._by_link:
            return None
        # The first one of the link is all that the page of a registered study needs.
        places = {self._by_link[url], *self._by_title.get((url, key), ())}
        for place in sorted(places):
            article_id: UUID
            article_id, article = self._linked[place]
            if study.is_that_of(article, titles_agree=key in self._titles[article_id]):
                return article_id
        return None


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


def _shares_identifier(record: RisArticleRecord, article: StoredArticle) -> bool:
    pmid, doi, _ = identity(record)
    return (pmid is not None and pmid == article.pmid) or (doi is not None and doi == article.doi)


def _same_title(record: RisArticleRecord, held: HeldId) -> bool:
    """The article's title or the one the source gave, when no PMID or DOI says otherwise."""
    pmid, doi, _ = identity(record)
    if _differ(pmid, held.article.pmid) or _differ(doi, held.article.doi):
        return False
    return title_key(record.title) in (held.event_title_key, title_key(held.article.title))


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


def _lookup_key(held_id: str) -> str:
    """A fingerprint stands for itself, any other id for its family."""
    return held_id if held_id.startswith(FINGERPRINT) else _family(held_id)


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

    ``file_events`` are what the imports of the same file have at the batch's positions,
    ``held`` the ids in the batch's source, ``in_run`` those of the batch's own run; the first
    two oldest first. ``matched`` are the stored articles a row may be matched to by its PMID,
    DOI or URL, and ``titles`` the known ones of every article here.

    A doubtful event keeps its record joined only if the two still are one study.
    """

    def __init__(
        self,
        *,
        file_events: Sequence[FileEvent],
        held: Iterable[HeldId],
        in_run: Sequence[InRun],
        matched: Iterable[StoredArticle],
        titles: KnownTitles,
    ) -> None:
        self._titles = titles
        self._by_position: defaultdict[int, list[FileEvent]] = defaultdict(list)
        for event in file_events:
            self._by_position[event.position].append(event)
        self._in_run = {(held_id, article_id) for held_id, article_id, _ in in_run}
        self._fingerprints = _fingerprints(in_run)
        self._articles = {
            article.id: article
            for article in chain((event.article for event in file_events), matched)
        }
        self._held: defaultdict[str, list[HeldId]] = defaultdict(list)
        for one in held:
            self._add(one)

    def _add(self, held: HeldId) -> None:
        """A strong id is looked up by its family, a fingerprint exactly as it is."""
        self._articles.setdefault(held.article.id, held.article)
        self._held[_lookup_key(held.record_id)].append(held)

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
        for event in self._by_position[position]:
            if self.confirms(event, record):
                return event.article.id
        candidates = self._candidates(position, record, base)
        for held in candidates:
            if _shares_identifier(record, held.article):
                return held.article.id
        for held in candidates:
            if self._is_titled(record, held):
                return held.article.id
        return None

    def confirms(self, event: FileEvent, record: RisArticleRecord) -> bool:
        """Whether the record, at the event's position in the file, is still of its article."""
        article = event.article
        return (
            not event.is_doubtful
            or _shares_identifier(record, article)
            or is_same_study(record, article, self._titles[article.id])
        )

    def _is_titled(self, record: RisArticleRecord, held: HeldId) -> bool:
        """Whether an equal title makes the record that of the id's article.

        The title and id of a doubtful event may be a lost study's own, so they prove nothing:
        the join is judged by the rule for a link.
        """
        if held.is_doubtful:
            return is_same_study(record, held.article, self._titles[held.article.id])
        return _same_title(record, held)

    def _candidates(self, position: int, record: RisArticleRecord, base: str) -> list[HeldId]:
        if base.startswith(FINGERPRINT):
            return self._held.get(self._numbered(position, base), [])
        return self._holders(record, base)

    def release(
        self, position: int, record: RisArticleRecord, base: str, article_id: UUID
    ) -> dict[UUID, bool]:
        """The events that joined this record, now of ``article_id``, to another study.

        That article no longer holds the record's id. True for an event that gave it one in
        the batch's source. Call it before ``store``, which can then give the id out again.
        """
        released = {
            event.event_id: False
            for event in self._by_position[position]
            if event.article.id != article_id and not self.confirms(event, record)
        }
        key = title_key(record.title)
        for held in self._candidates(position, record, base):
            if (
                held.is_doubtful
                and held.event_id is not None
                and held.article.id != article_id
                and held.event_title_key == key
                and not _shares_identifier(record, held.article)
                and not self._is_titled(record, held)
            ):
                released[held.event_id] = True
        if released:
            for held_id in {_lookup_key(one) for one in self._ids(position, record, base)}:
                self._held[held_id] = [
                    held for held in self._held[held_id] if held.event_id not in released
                ]
        return released

    def _ids(self, position: int, record: RisArticleRecord, base: str) -> list[str]:
        return [held.record_id for held in self._candidates(position, record, base)]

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
        # An article that no read brought is the one just made from this row.
        article = self._articles.get(article_id, new_article(article_id, record))
        self._add(HeldId(new_id, title_key(record.title), article))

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
            [(held.record_id, held.article.id) for held in holders], article_id, free
        )
