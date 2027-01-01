"""Duplicate rules (spec 3.3, R11 and R12): which records are copies, and what a check may remove.

Pure: no I/O. ``classify`` judges two records, ``find_pairs`` finds every pair that
``classify`` accepts without comparing all pairs, and ``plan`` decides what a rule removes
now and what waits for a person. Any change to what they answer raises ``RULE_VERSION``.

PubMed stores only the first PublicationType in ``article_type``, so a congress abstract
typed otherwise first escapes the conference veto.
"""

from __future__ import annotations

import re
import sys
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Container, Hashable, Iterable, Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from itertools import combinations, product
from typing import Any, cast, get_args
from uuid import UUID

from app.repositories.duplicate_repository import CandidateSource, LatestVerdict
from app.schemas.duplicates import DuplicateBasis, MatchLabel, Work

RULE_VERSION = 3
# From this version on a check stores a pair with its original records; before, already moved.
FIRST_UNMOVED_VERSION = 2

BASIS: dict[MatchLabel, DuplicateBasis] = {
    "pmid": "pmid",
    "doi_title": "doi",
    "doi_only": "doi",
    "title": "title",
    "similar_title": "title",
    "translated_title": "title",
}
_LABEL_RANK = {label: rank for rank, label in enumerate(BASIS)}
# The most advanced work first, no work last.
_WORK_RANK: dict[Work | None, int] = {w: n for n, w in enumerate((*get_args(Work), None))}

_MIN_TITLE_LENGTH = 20
_DOI_TITLE_SIMILARITY = 0.90
# Whole percentages: the join counts trigrams with them, free of rounding.
_ALONE_PERCENT = 95
_SAME_AUTHOR_PERCENT = 85
# Of the records with one title and those with it as a translated title: past this many pairs
# each record keeps two at most (``_translated_pairs``). For one title, year and author name, not for the
# project: many titles just under it still add up.
_TRANSLATED_CROWD = 10_000
# Stands for every PMID, or every DOI, the unknown one too.
_ANY = object()

_CONFERENCE_WORDS = ("congress", "conference", "meeting", "protocol")
_CONFERENCE_RIS_TAGS = frozenset({"CONF", "CPAPER", "ABST"})
_NOTICE_TYPES = frozenset(
    {
        "published erratum",
        "erratum",
        "correction",
        "corrigendum",
        "retraction of publication",
        "retraction notice",
        "expression of concern",
    }
)
# Punctuation at either end is passed over: "Erratum.", "[Erratum to: ...]".
_NOTICE_TITLE = re.compile(
    r"[\W_]*(erratum|corrigendum|((author|publisher) )?correction|retraction( note| notice)?"
    r"|expression of concern)(:| to\b| for\b|[\W_]*$)"
)
_PREPRINT_DOI_PREFIXES = frozenset(
    {
        "10.1101",
        "10.64898",
        "10.21203",
        "10.48550",
        "10.2139",
        "10.20944",
        "10.31234",
        "10.31219",
        "10.36227",
    }
)
_WORD = re.compile(r"\w+")
_HYPHEN_OR_DASH = re.compile(r"[-\u2010-\u2015\u2212]")


@dataclass(frozen=True)
class Finding:
    certain: bool
    label: MatchLabel
    score: float
    """Title similarity, 0 to 1."""


@dataclass(frozen=True)
class FoundPair:
    article_id: UUID
    """The copy."""
    kept_article_id: UUID
    """``suggest_kept`` of the two."""
    finding: Finding


@dataclass(frozen=True)
class WaitingPair:
    pair: FoundPair
    """Between two live records, with the best of the findings that came to them."""
    through: UUID | None
    """The removed record of a pair that moved: the two may share nothing themselves. Of two,
    the one the kept record stands for. ``None``: the pair is of its own two records."""
    own_label: MatchLabel | None = None
    """How its own two records match; ``None`` of a pair that moved. The best finding may say
    what a removed record had in common with one of them, which the two do not."""


@dataclass(frozen=True)
class Plan:
    removals: list[FoundPair]
    """Certain, and safe to remove now."""
    waiting: list[FoundPair]
    """What no verdict closes, as found and as stored; ``waiting_pairs`` says what is asked."""


def normalize_title(title: str | None) -> str:
    """Case-folded alphanumerics only: punctuation, spaces and case never split a pair."""
    return "".join(c for c in (title or "").casefold() if c.isalnum())


def is_conference_like(source: CandidateSource) -> bool:
    """A conference or protocol record: no rule is ever certain about it."""
    if source.zotero_item_type == "conferencePaper":
        return True
    if source.article_type is None:
        return False
    folded = source.article_type.casefold()
    return (
        any(word in folded for word in _CONFERENCE_WORDS)
        or source.article_type.strip().upper() in _CONFERENCE_RIS_TAGS
    )


def _is_preprint(source: CandidateSource) -> bool:
    if "preprint" in (source.article_type or "").casefold():
        return True
    return (source.doi_key or "").partition("/")[0] in _PREPRINT_DOI_PREFIXES


def _is_notice(source: CandidateSource) -> bool:
    """A correction or retraction notice; ``Retracted: ...`` is the article itself."""
    if (source.article_type or "").strip().casefold() in _NOTICE_TYPES:
        return True
    return _NOTICE_TITLE.match(source.title.casefold()) is not None


def _without_marks(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def _trigrams(text: str) -> frozenset[str]:
    """The trigram set ``pg_trgm`` builds, accents removed."""
    grams: set[str] = set()
    for word in _WORD.findall(_without_marks(text.casefold()).casefold()):
        padded = f"  {word} "
        # Interned: thousands of titles share the same few thousand trigrams.
        grams.update(sys.intern(padded[i : i + 3]) for i in range(len(padded) - 2))
    return frozenset(grams)


def _jaccard(a: frozenset[str], b: frozenset[str]) -> float:
    """The share of common trigrams, 0 to 1. Empty against anything is 0."""
    shared = len(a & b)
    return shared / (len(a) + len(b) - shared) if shared else 0.0


def _first_author(authors: Sequence[str]) -> frozenset[str]:
    """Name tokens of the first author, initials left out; empty when unknown."""
    if not authors:
        return frozenset()
    return frozenset(
        token.casefold()
        for token in _WORD.findall(_without_marks(authors[0]))
        if len(token) > 1 and not (token.isupper() and len(token) <= 3)
    )


def _folded(text: str | None) -> str:
    return (text or "").strip().casefold()


@dataclass(frozen=True)
class _Record:
    """A source with everything ``_classify`` compares, computed once. Empty means unknown."""

    source: CandidateSource
    title: str
    translated: frozenset[str]
    """The translated titles as ``title`` is, without those too short to match."""
    grams: frozenset[str]
    first_author: frozenset[str]
    journal: str
    volume: str
    first_page: str
    notice: bool
    preprint: bool
    conference: bool


def _record(source: CandidateSource) -> _Record:
    return _Record(
        source=source,
        title=normalize_title(source.title),
        translated=frozenset(
            title
            for title in map(normalize_title, source.translated_titles)
            if len(title) >= _MIN_TITLE_LENGTH
        ),
        grams=_trigrams(source.title),
        first_author=_first_author(source.authors),
        journal=normalize_title(source.journal_title),
        volume=_folded(source.volume),
        first_page=_folded(_HYPHEN_OR_DASH.split(source.pages or "", maxsplit=1)[0]),
        notice=_is_notice(source),
        preprint=_is_preprint(source),
        conference=is_conference_like(source),
    )


def _same(a: Hashable, b: Hashable) -> bool:
    """Both known and equal (``None`` and the empty string are unknown)."""
    return bool(a) and a == b


def _conflict(a: Hashable, b: Hashable) -> bool:
    """Both known and different."""
    return bool(a) and bool(b) and a != b


def _doi_finding(a: _Record, b: _Record, score: float, *, years_fit: bool) -> Finding:
    author_conflict = (
        bool(a.first_author) and bool(b.first_author) and a.first_author.isdisjoint(b.first_author)
    )
    certain = (
        score >= _DOI_TITLE_SIMILARITY
        and years_fit
        and not author_conflict
        and not _conflict(a.first_page, b.first_page)
    )
    return Finding(certain, "doi_title" if certain else "doi_only", score)


def _title_finding(a: _Record, b: _Record, score: float) -> Finding | None:
    x, y = a.source, b.source
    if min(len(a.title), len(b.title)) < _MIN_TITLE_LENGTH:
        return None
    year_a, year_b = x.publication_year, y.publication_year
    years_known = year_a is not None and year_b is not None
    years_close = year_a is not None and year_b is not None and abs(year_a - year_b) <= 1
    same_author = not a.first_author.isdisjoint(b.first_author)
    if a.title == b.title and (years_close or not years_known):
        certain = (
            _same(year_a, year_b)
            and same_author
            and _same(a.journal, b.journal)
            and _same(a.volume, b.volume)
            and _same(a.first_page, b.first_page)
            and not _conflict(x.pmid, y.pmid)
            and not _conflict(x.doi_key, y.doi_key)
        )
        return Finding(certain, "title", score)
    if score >= _ALONE_PERCENT / 100 or (
        score >= _SAME_AUTHOR_PERCENT / 100 and same_author and years_close
    ):
        return Finding(False, "similar_title", score)
    return None


def _translated_match(a: _Record, b: _Record) -> bool:
    """The title of one is a whole translated title of the other, and nothing known differs.

    Two records that only share a translated title do not match.
    """
    x, y = a.source, b.source
    return (
        (a.title in b.translated or b.title in a.translated)
        and x.publication_year is not None
        and x.publication_year == y.publication_year
        and not a.first_author.isdisjoint(b.first_author)
        and not _conflict(x.pmid, y.pmid)
        and not _conflict(x.doi_key, y.doi_key)
    )


def _classify(a: _Record, b: _Record) -> Finding | None:
    if a.notice != b.notice:
        return None
    x, y = a.source, b.source
    same_pmid, same_doi = _same(x.pmid, y.pmid), _same(x.doi_key, y.doi_key)
    mixed = a.preprint != b.preprint or a.conference != b.conference
    if mixed and not (same_pmid or same_doi):
        return None

    score = _jaccard(a.grams, b.grams)
    finding: Finding | None
    if same_pmid:
        finding = Finding(True, "pmid", score)
    elif same_doi:
        year_a, year_b = x.publication_year, y.publication_year
        years_fit = year_a is None or year_b is None or abs(year_a - year_b) <= 1
        finding = _doi_finding(a, b, score, years_fit=years_fit)
    else:
        finding = _title_finding(a, b, score)
        if finding is None and _translated_match(a, b):
            finding = Finding(False, "translated_title", score)
    if finding is not None and (mixed or a.conference):
        return Finding(False, finding.label, finding.score)
    return finding


def classify(a: CandidateSource, b: CandidateSource) -> Finding | None:
    """How sure the rules are that two records are one, or ``None`` when they never pair."""
    return _classify(_record(a), _record(b))


_RecordRank = tuple[bool, bool, bool, datetime, UUID]


def _record_rank(source: CandidateSource) -> _RecordRank:
    """PDF → abstract → identifier → oldest (then id): what the record is, not what was done."""
    has_identifier = source.pmid is not None or source.doi_key is not None
    return (
        not source.has_pdf,
        not source.has_abstract,
        not has_identifier,
        source.created_at,
        source.article_id,
    )


def keep_rank(source: CandidateSource) -> tuple[int, bool, _RecordRank]:
    """Lower ranks first: work → protected → the record itself."""
    return _WORK_RANK[source.work], not source.protected, _record_rank(source)


def keep_rank_without_answers(source: CandidateSource) -> tuple[bool, _RecordRank]:
    """``keep_rank`` for a reader who must learn of no answer: extraction data → the record itself.

    ``protected`` stays out of it, because it holds answers.
    """
    return source.work != "extraction", _record_rank(source)


def suggest_kept(a: CandidateSource, b: CandidateSource) -> UUID:
    """The one keep order."""
    return min(a, b, key=keep_rank).article_id


def found_again(
    a: CandidateSource, b: CandidateSource, rule_removal: LatestVerdict | None
) -> FoundPair | None:
    """The pair to store when a ruling on it is taken back and no check left it waiting.

    ``None`` when the two were never alike: what joined them through a removed record is still
    stored. A pair a rule once removed (``rule_removal``) was, whatever its records say now.
    """
    finding = classify(a, b)
    if finding is None and rule_removal is not None:
        label = cast(MatchLabel, rule_removal.rule)
        finding = Finding(True, label, rule_removal.score or 0.0)
    return None if finding is None else _found(a, b, finding)


def _found(a: CandidateSource, b: CandidateSource, finding: Finding) -> FoundPair:
    kept = suggest_kept(a, b)
    copy = b.article_id if kept == a.article_id else a.article_id
    return FoundPair(copy, kept, finding)


def _order(pair: FoundPair) -> tuple[bool, float, UUID, UUID, int]:
    """Certain first, then the most similar, then ids; the label settles two findings that tie."""
    finding = pair.finding
    return (
        not finding.certain,
        -finding.score,
        pair.article_id,
        pair.kept_article_id,
        # A stored label of newer rules comes last.
        _LABEL_RANK.get(finding.label, len(_LABEL_RANK)),
    )


def _grouped(
    records: Iterable[_Record], keys: Callable[[_Record], Iterable[Hashable]]
) -> list[list[_Record]]:
    """The records that share a key, one list per key held by two or more."""
    groups: defaultdict[Hashable, list[_Record]] = defaultdict(list)
    for record in records:
        for key in keys(record):
            groups[key].append(record)
    return [members for members in groups.values() if len(members) > 1]


def _exact_keys(record: _Record) -> Iterable[Hashable]:
    if record.source.pmid:
        yield "pmid", record.source.pmid
    if record.source.doi_key:
        yield "doi", record.source.doi_key
    if len(record.title) >= _MIN_TITLE_LENGTH:
        yield "title", record.title


def _similar(
    records: Iterable[_Record], rarest_first: dict[UUID, list[str]], percent: int
) -> Iterable[tuple[_Record, _Record]]:
    """Every pair of records at or above ``percent`` title similarity.

    Two sets that similar share at least ``ceil(percent * n)`` trigrams, n being the size of
    either, so each one's first ``n - ceil(percent * n) + 1`` rarest hold a common one.
    """
    index: defaultdict[str, list[_Record]] = defaultdict(list)
    for record in sorted(records, key=lambda r: len(r.grams)):
        size = len(record.grams)
        needed = -(-percent * size // 100)
        prefix = rarest_first[record.source.article_id][: size - needed + 1]
        # Shortest first: every indexed record is at most as long as this one.
        candidates = {
            other.source.article_id: other
            for gram in prefix
            for other in index[gram]
            if len(other.grams) >= needed
        }
        for other in candidates.values():
            shared = len(record.grams & other.grams)
            if shared * 100 >= percent * (size + len(other.grams) - shared):
                yield record, other
        for gram in prefix:
            index[gram].append(record)


def _first_matches(
    records: Iterable[_Record],
    others: Iterable[_Record],
    rank: Callable[[CandidateSource], tuple[Any, ...]],
) -> Iterable[tuple[_Record, _Record]]:
    """For each of ``records`` the first of ``others``, by ``rank``, that no known PMID or DOI
    tells from it.

    Of its own kind, since a notice, a preprint or a conference abstract pairs with another kind
    only by an identifier. One look at each record, however many of them match nothing.
    """

    def kind(record: _Record) -> Hashable:
        return record.notice, record.preprint, record.conference

    first: dict[Hashable, tuple[int, _Record]] = {}
    for place, other in enumerate(sorted(others, key=lambda r: rank(r.source))):
        for pmid in {other.source.pmid, _ANY}:
            for doi in {other.source.doi_key, _ANY}:
                first.setdefault((kind(other), pmid, doi), (place, other))
    for record in records:
        # A known identifier goes with an equal or an unknown one, an unknown one with any.
        pmids = (record.source.pmid, None) if record.source.pmid else (_ANY,)
        dois = (record.source.doi_key, None) if record.source.doi_key else (_ANY,)
        keys = [(kind(record), pmid, doi) for pmid in pmids for doi in dois]
        found = [first[key] for key in keys if key in first]
        if found:
            yield record, min(found, key=lambda match: match[0])[1]


def _translated_pairs(records: Iterable[_Record]) -> Iterable[tuple[_Record, _Record]]:
    """The pairs that match by a translated title: the records with a title meet those that name
    it as a translated one. These never meet each other: thousands may name the same.

    Where both sides are a crowd, not every pair is given: each record keeps the first one it
    matches in each of the two keep orders. The records with that title and year are pairs of
    the title rule already, so what is found is the same as with every pair: the groups, the
    kept record, its direct copies, and the copies that wait outside a queue.

    That holds for the records as the check read them, before any answer about them. Once the
    first record is removed, by a person above all, the others matched that one and not the
    record it went into: they stay in the group, but some are no longer direct copies nor held.
    ADR 0029 lists what else changes.
    """
    titled: defaultdict[Hashable, list[_Record]] = defaultdict(list)
    naming: defaultdict[Hashable, list[_Record]] = defaultdict(list)
    for record in records:
        year = record.source.publication_year
        if year is None:
            continue
        for token in record.first_author:
            titled[record.title, year, token].append(record)
            # One that names its own title is among those with it.
            for title in record.translated - {record.title}:
                naming[title, year, token].append(record)
    for key, named in titled.items():
        holders = naming.get(key, [])
        if len(named) * len(holders) <= _TRANSLATED_CROWD:
            yield from product(named, holders)
        else:
            for rank in (keep_rank, keep_rank_without_answers):
                yield from _first_matches(named, holders, rank)
                yield from _first_matches(holders, named, rank)


def find_pairs(sources: Sequence[CandidateSource]) -> list[FoundPair]:
    """Every pair of ``sources`` that ``classify`` accepts: certain first, then by score, then ids.

    All but some of a crowd of translated titles, see ``_translated_pairs``.
    """
    records = [_record(source) for source in sources]
    titled = [r for r in records if len(r.title) >= _MIN_TITLE_LENGTH and r.grams]
    frequency = Counter(gram for record in titled for gram in record.grams)
    rarest_first = {
        r.source.article_id: sorted(r.grams, key=lambda gram: (frequency[gram], gram))
        for r in titled
    }

    def candidates() -> Iterable[tuple[_Record, _Record]]:
        for members in _grouped(records, _exact_keys):
            yield from combinations(members, 2)
        yield from _similar(titled, rarest_first, _ALONE_PERCENT)
        for block in _grouped(titled, lambda r: r.first_author):
            yield from _similar(block, rarest_first, _SAME_AUTHOR_PERCENT)
        yield from _translated_pairs(records)

    seen: set[frozenset[UUID]] = set()
    pairs: list[FoundPair] = []
    for a, b in candidates():
        key = frozenset({a.source.article_id, b.source.article_id})
        if key in seen:
            continue
        seen.add(key)
        finding = _classify(a, b)
        if finding is not None:
            pairs.append(_found(a.source, b.source, finding))
    return sorted(pairs, key=_order)


def live_record(article_id: UUID, removed_into: dict[UUID, UUID]) -> UUID | None:
    """The record that stands for this one today; ``None`` when the keepers form a circle."""
    passed: set[UUID] = set()
    while article_id in removed_into:
        if article_id in passed:
            return None
        passed.add(article_id)
        article_id = removed_into[article_id]
    return article_id


def _ends(pair: FoundPair) -> frozenset[UUID]:
    return frozenset({pair.article_id, pair.kept_article_id})


def _certain_groups(pairs: Iterable[FoundPair]) -> list[set[UUID]]:
    """The records joined, directly or through others, by certain pairs."""
    group_of: dict[UUID, set[UUID]] = {}
    for pair in pairs:
        ends = _ends(pair)
        merged = set(ends).union(*(group_of.get(end, ()) for end in ends))
        for member in merged:
            group_of[member] = merged
    return list({id(group): group for group in group_of.values()}.values())


def _next_removals(
    by_id: dict[UUID, CandidateSource],
    certain: Iterable[FoundPair],
    into: dict[UUID, UUID],
    apart: set[frozenset[UUID]],
) -> list[FoundPair]:
    """The copies that go into the best record of their group, as the project stands in ``into``."""
    # A ruling on a copy that is already removed speaks for the record it was removed into.
    kept_apart = [
        ends
        for ends in (frozenset(live_record(end, into) for end in ruled) for ruled in apart)
        if len(ends) == 2
    ]
    live = {_ends(pair): pair for pair in certain if not any(e in into for e in _ends(pair))}
    removals: list[FoundPair] = []
    for group in _certain_groups(live.values()):
        if any(ends <= group for ends in kept_apart):
            continue
        kept = min((by_id[member] for member in group), key=keep_rank).article_id
        for member in group - {kept}:
            pair = live.get(frozenset({member, kept}))
            if pair is not None and not by_id[member].protected:
                removals.append(_found(by_id[member], by_id[kept], pair.finding))
    return removals


def standing_pairs(
    known: Container[UUID],
    pairs: Iterable[FoundPair],
    *,
    removed_into: dict[UUID, UUID],
    closed: set[frozenset[UUID]],
) -> Iterator[tuple[FoundPair, UUID, UUID]]:
    """Each pair that waits for a person, and the records that stand for its two today.

    A pair is left out when it, or the one it stands for, is in ``closed``, or when its records
    became one. Several may come to the same two records.
    """
    for pair in pairs:
        if _ends(pair) in closed:
            continue
        a, b = (live_record(end, removed_into) for end in (pair.article_id, pair.kept_article_id))
        if a is None or b is None or a == b or a not in known or b not in known:
            continue
        if frozenset({a, b}) not in closed:
            yield pair, a, b


def waiting_pairs(
    by_id: dict[UUID, CandidateSource],
    pairs: Iterable[FoundPair],
    *,
    removed_into: dict[UUID, UUID],
    closed: set[frozenset[UUID]],
) -> list[WaitingPair]:
    """The :func:`standing_pairs`, each between the records that stand for its two today.

    Two that come to the same records are one, with the best finding, and moved only when both are.
    """
    waiting: dict[frozenset[UUID], WaitingPair] = {}
    standing = standing_pairs(by_id, pairs, removed_into=removed_into, closed=closed)
    for pair, a, b in standing:
        origin = {a: pair.article_id, b: pair.kept_article_id}
        found = _found(by_id[a], by_id[b], pair.finding)
        ends = _ends(found)
        # The kept side first: what moved there is the record the copy looked like.
        moved = [origin[e] for e in (found.kept_article_id, found.article_id) if origin[e] != e]
        new = WaitingPair(found, moved[0] if moved else None, None if moved else pair.finding.label)
        old = waiting.get(ends)
        if old is not None:
            best = min(old, new, key=lambda w: (_order(w.pair), str(w.through)))
            if old.through is None or new.through is None:
                label = best.own_label or old.own_label or new.own_label
                best = replace(best, through=None, own_label=label)
            new = best
        waiting[ends] = new
    return sorted(waiting.values(), key=lambda w: _order(w.pair))


def plan(
    sources: Sequence[CandidateSource],
    pairs: Sequence[FoundPair],
    *,
    removed_into: dict[UUID, UUID],
    closed: set[frozenset[UUID]],
    apart: set[frozenset[UUID]],
) -> Plan:
    """What a rule removes now, and what is stored for a person.

    ``sources`` are all the project's records, removed ones included; ``removed_into`` maps
    each removed record to its keeper; ``closed`` are the pairs whose latest verdict is
    duplicate or distinct; ``apart`` those on which a person ever wrote distinct or cleared.

    Taking the copies out of a group can leave a smaller certain group behind, so this goes on
    until nothing more may go: the next check of the same records then removes nothing.

    A stored pair keeps its original records, so a removed one that comes back finds its pairs.
    """
    by_id = {source.article_id: source for source in sources}
    into = dict(removed_into)

    certain = [pair for pair in pairs if pair.finding.certain and _ends(pair) not in closed]
    removals: list[FoundPair] = []
    while step := _next_removals(by_id, certain, into, apart):
        removals.extend(step)
        into.update((pair.article_id, pair.kept_article_id) for pair in step)

    settled = closed | {_ends(pair) for pair in removals}
    waiting = [pair for pair in pairs if _ends(pair) not in settled]
    return Plan(sorted(removals, key=_order), sorted(waiting, key=_order))
