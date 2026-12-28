"""Groups of copies: who is joined to whom, who is kept, and the version (pure, no I/O)."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import UTC, datetime
from itertools import permutations
from typing import Any
from uuid import UUID, uuid4

import pytest

from app.models.article_duplicate import ArticleDuplicatePair
from app.repositories.duplicate_repository import CandidateSource, LatestVerdict
from app.schemas.duplicates import MatchLabel, Work
from app.services.duplicate_groups import (
    Group,
    groups,
    held_for,
    held_in_phase,
    stored_finding,
)
from app.services.duplicate_rules import Finding, FoundPair, WaitingPair, waiting_pairs

JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
JAN_2 = datetime(2026, 1, 2, tzinfo=UTC)
POSSIBLE = Finding(certain=False, label="similar_title", score=0.96)
CERTAIN = Finding(certain=True, label="pmid", score=0.5)


def _id(n: int) -> UUID:
    return UUID(int=n)


def _source(n: int, **fields: Any) -> CandidateSource:
    base: dict[str, Any] = {
        "article_id": _id(n),
        "title": "Title",
        "pmid": None,
        "doi_key": None,
        "publication_year": None,
        "journal_title": None,
        "article_type": None,
        "zotero_item_type": None,
        "authors": (),
        "volume": None,
        "pages": None,
        "translated_titles": (),
        "work": None,
        "protected": fields.get("work") is not None,
        "has_pdf": False,
        "has_abstract": False,
        "created_at": JAN_1,
    }
    return CandidateSource(**{**base, **fields})


def _verdict(a: int, b: int, verdict: str = "distinct", **fields: Any) -> LatestVerdict:
    base: dict[str, Any] = {
        "id": uuid4(),
        "article_id": _id(a),
        "kept_article_id": _id(b),
        "verdict": verdict,
        "basis": "title",
        "decided_by": _id(99),
        "rule": None,
        "rule_version": None,
        "score": None,
        "created_at": JAN_1,
    }
    return LatestVerdict(**{**base, **fields})


Edge = tuple[int, int] | tuple[int, int, Finding]


def _groups(
    sources: int | Iterable[CandidateSource],
    edges: Iterable[Edge],
    latest: Iterable[LatestVerdict] = (),
    removed_into: dict[int, int] | None = None,
) -> list[Group]:
    """Through ``waiting_pairs``, as the reader does; an int is that many plain records."""
    if isinstance(sources, int):
        sources = [_source(n) for n in range(1, sources + 1)]
    by_id = {s.article_id: s for s in sources}
    ruled = list(latest)
    into = {_id(a): _id(b) for a, b in (removed_into or {}).items()}
    waiting = waiting_pairs(
        by_id,
        [FoundPair(_id(e[1]), _id(e[0]), e[2] if len(e) == 3 else POSSIBLE) for e in edges],
        removed_into=into,
        closed={
            frozenset({v.article_id, v.kept_article_id}) for v in ruled if v.verdict != "cleared"
        }
        | {frozenset(pair) for pair in into.items()},
    )
    return groups(by_id, waiting, ruled)


def _shape(group: Group) -> list[tuple[int, bool, int | None]]:
    return [
        (c.article_id.int, c.direct, c.joined_through.int if c.joined_through else None)
        for c in group.copies
    ]


def _members(got: list[Group]) -> list[list[int]]:
    return [[c.article_id.int for c in group.copies] for group in got]


def test_a_pair_is_a_group_with_the_kept_copy_first() -> None:
    (group,) = _groups([_source(1), _source(2, has_pdf=True)], [(1, 2)])

    assert _shape(group) == [(2, True, None), (1, True, None)]
    assert [c.told_apart for c in group.copies] == [None, None]


def test_only_a_copy_that_matches_the_kept_one_itself_says_how() -> None:
    translated = Finding(certain=False, label="translated_title", score=0.1)

    (group,) = _groups(4, [(1, 2, translated), (2, 3), (1, 4)])

    assert {c.article_id.int: c.label for c in group.copies} == {
        1: None,
        2: "translated_title",
        3: None,
        4: "similar_title",
    }


@pytest.mark.parametrize(
    ("own", "moved"),
    [
        ("translated_title", "title"),
        ("title", "translated_title"),
        ("doi_only", "pmid"),
    ],
)
@pytest.mark.parametrize("better", ["own", "moved"])
def test_a_copy_says_how_it_matches_itself_not_how_a_removed_record_did(
    own: MatchLabel, moved: MatchLabel, better: str
) -> None:
    """Else the card gives a reason that the two records shown do not bear out."""
    best = {"certain": True, "score": 1.0}
    own_pair = replace(POSSIBLE, label=own, **(best if better == "own" else {}))
    moved_pair = replace(POSSIBLE, label=moved, **(best if better == "moved" else {}))
    edges: list[Edge] = [(1, 4, own_pair), (2, 4, moved_pair), (3, 4, moved_pair)]

    for order in permutations(edges):
        (group,) = _groups(4, order, removed_into={2: 1, 3: 1})
        assert _shape(group) == [(1, True, None), (4, True, None)]
        assert group.copies[1].label == own


def test_the_better_match_of_a_removed_copy_still_puts_the_group_first() -> None:
    moved = replace(CERTAIN, score=1.0)

    got = _groups(5, [(4, 5), (1, 3), (2, 3, moved)], removed_into={2: 1})
    assert _members(got) == [[1, 3], [4, 5]]

    got = _groups(5, [(1, 2), (3, 5), (4, 5, moved)], removed_into={4: 3})
    assert _members(got) == [[3, 5], [1, 2]]


def test_a_label_of_later_rules_is_grouped_and_ordered_like_any_other() -> None:
    """A worker on newer rules may have stored it while this one still serves the page."""
    later = [
        ArticleDuplicatePair(
            article_id=_id(b), kept_article_id=_id(a), certain=False, label="isbn", score=0.96
        )
        for a, b in ((1, 2), (3, 4))
    ]
    edges = [(p.kept_article_id.int, p.article_id.int, stored_finding(p)) for p in later]

    got = _groups(4, [*edges, (1, 2)])

    assert _members(got) == [[1, 2], [3, 4]]
    assert [g.copies[1].label for g in got] == ["similar_title", "isbn"]


def test_no_waiting_pair_no_group() -> None:
    assert _groups(3, []) == []


def test_a_copy_that_shares_nothing_with_the_kept_one_names_its_neighbour() -> None:
    (group,) = _groups(3, [(1, 2), (2, 3)])

    assert _shape(group) == [(1, True, None), (2, True, None), (3, False, 2)]


def test_the_neighbour_named_is_the_lowest_numbered_one() -> None:
    # 4 matches both 2 and 3, and 3 is numbered before 2 for its abstract.
    kept = _source(1, has_pdf=True, has_abstract=True)
    sources = [kept, _source(2), _source(3, has_abstract=True), _source(4)]

    (group,) = _groups(sources, [(1, 2), (1, 3), (2, 4), (3, 4)])

    assert _shape(group) == [(1, True, None), (3, True, None), (2, True, None), (4, False, 3)]


def test_a_direct_copy_comes_before_a_better_ranked_one_joined_through_it() -> None:
    kept = _source(1, has_pdf=True, has_abstract=True)

    (group,) = _groups([kept, _source(2), _source(3, has_abstract=True)], [(1, 2), (2, 3)])

    assert _shape(group) == [(1, True, None), (2, True, None), (3, False, 2)]


def test_two_and_two_joined_by_one_edge_are_one_group() -> None:
    (group,) = _groups(4, [(1, 2), (3, 4), (2, 3)])

    assert _shape(group) == [(1, True, None), (2, True, None), (3, False, 2), (4, False, 3)]


def test_a_closed_edge_splits_a_group() -> None:
    got = _groups(4, [(1, 2), (3, 4), (2, 3)], [_verdict(3, 2)])

    assert _members(got) == [[1, 2], [3, 4]]


def test_a_copy_told_apart_from_the_kept_one_shows_who_and_when_and_comes_last() -> None:
    ruling = _verdict(2, 1)
    # 2 has the better rank of the two joined ones, and still goes last.
    sources = [_source(1, has_pdf=True), _source(2, has_abstract=True), _source(3), _source(4)]

    (group,) = _groups(sources, [(1, 2), (2, 3), (1, 3), (3, 4)], [ruling])

    assert _members([group]) == [[1, 3, 4, 2]]
    assert [c.told_apart for c in group.copies] == [None, None, None, ruling]
    assert _shape(group)[-1] == (2, False, 3)


def test_a_ruling_reads_the_same_from_either_side() -> None:
    (group,) = _groups(3, [(1, 2), (2, 3)], [_verdict(1, 3)])

    assert [c.told_apart is not None for c in group.copies] == [False, False, True]


def test_a_cleared_ruling_or_one_between_two_copies_shows_nothing() -> None:
    (group,) = _groups(
        3, [(1, 2), (1, 3), (2, 3)], [_verdict(2, 1, "cleared"), _verdict(3, 2, "distinct")]
    )

    assert _shape(group) == [(1, True, None), (2, True, None), (3, True, None)]
    assert all(c.told_apart is None for c in group.copies)


def test_a_removed_copy_hands_its_pairs_to_the_kept_one_but_not_as_direct() -> None:
    (group,) = _groups(3, [(2, 3)], removed_into={2: 1})

    assert _shape(group) == [(1, True, None), (3, False, 2)]


def test_a_pair_that_moved_twice_names_the_record_it_looked_like() -> None:
    (group,) = _groups(4, [(3, 4)], removed_into={3: 2, 2: 1})

    assert _shape(group) == [(1, True, None), (4, False, 3)]


def test_the_removed_record_named_does_not_depend_on_the_order_of_the_pairs() -> None:
    edges: list[Edge] = [(2, 4), (3, 4)]

    for order in (edges, edges[::-1]):
        (group,) = _groups(4, order, removed_into={2: 1, 3: 1})
        assert _shape(group) == [(1, True, None), (4, False, 2)]


@pytest.mark.parametrize("own", [POSSIBLE, CERTAIN])
@pytest.mark.parametrize("moved", [POSSIBLE, CERTAIN])
def test_a_second_unmoved_pair_makes_the_copy_direct(own: Finding, moved: Finding) -> None:
    for edges in permutations([(1, 3, own), (2, 3, moved)]):
        (group,) = _groups(3, edges, removed_into={2: 1})
        assert _shape(group) == [(1, True, None), (3, True, None)]


_WORK: list[Work | None] = ["extraction", "full_text", "title_abstract", None]


@pytest.mark.parametrize(
    ("better", "worse"),
    [(a, b) for i, a in enumerate(_WORK) for b in _WORK[i + 1 :]],
)
def test_the_kept_copy_is_the_one_with_the_most_advanced_work(
    better: Work | None, worse: Work | None
) -> None:
    good = _source(9, work=better, created_at=JAN_2)
    poor = _source(1, work=worse, protected=True, has_pdf=True, has_abstract=True, pmid="1")

    for sources in ([good, poor], [poor, good]):
        (group,) = _groups(sources, [(1, 9)])
        assert group.copies[0].article_id == _id(9)


@pytest.mark.parametrize("work", _WORK)
def test_equal_work_falls_to_pdf_abstract_identifier_date(work: Work | None) -> None:
    ladder = [
        _source(5, work=work, created_at=JAN_2, has_pdf=True),
        _source(4, work=work, created_at=JAN_2, has_abstract=True),
        _source(3, work=work, created_at=JAN_2, pmid="1"),
        _source(2, work=work, created_at=JAN_1),
        _source(1, work=work, created_at=JAN_2),
    ]
    edges = [(a, b) for a in range(1, 6) for b in range(a + 1, 6)]

    (group,) = _groups(ladder[::-1], edges)

    assert _members([group]) == [[5, 4, 3, 2, 1]]


def test_groups_come_certain_first_then_most_similar_then_by_id() -> None:
    low = replace(POSSIBLE, score=0.86)

    got = _groups(10, [(1, 2, low), (3, 4), (9, 10), (5, 6, low), (6, 7, CERTAIN)])

    assert _members(got) == [[5, 6, 7], [3, 4], [9, 10], [1, 2]]


# --- the version -------------------------------------------------------------------

_CHAIN: list[Edge] = [(1, 2), (2, 3)]


def _version(*args: Any, **kwargs: Any) -> str:
    (group,) = _groups(*args, **kwargs)
    return group.version


def test_the_version_changes_with_what_the_answer_depends_on() -> None:
    kept_changed = [_source(1), _source(2, has_pdf=True), _source(3)]
    versions = [
        _version(3, _CHAIN),
        _version(4, [*_CHAIN, (3, 4)]),  # a member
        _version(kept_changed, _CHAIN),  # the kept copy
        _version(3, [*_CHAIN, (1, 3)]),  # a direct flag
        _version(3, _CHAIN, [_verdict(3, 1)]),  # told apart from the kept one
    ]

    assert len(set(versions)) == len(versions)


def test_the_version_does_not_change_with_order_a_cleared_or_the_row_of_a_verdict() -> None:
    sources = [_source(n) for n in (1, 2, 3)]
    assert _version(sources[::-1], _CHAIN[::-1]) == _version(sources, _CHAIN)
    assert _version(3, _CHAIN, [_verdict(3, 1, "cleared")]) == _version(3, _CHAIN)

    ruled = _version(3, _CHAIN, [_verdict(3, 1)])
    again = _verdict(1, 3, id=uuid4(), created_at=JAN_2, decided_by=_id(98))
    assert _version(3, _CHAIN, [again]) == ruled


def test_the_version_does_not_change_with_the_label_of_a_direct_pair() -> None:
    """Else a check that names a match differently refuses the answer of every open page."""
    translated = replace(POSSIBLE, label="translated_title")
    (before,), (after,) = _groups(2, [(1, 2)]), _groups(2, [(1, 2, translated)])

    assert before.copies[1].label != after.copies[1].label
    assert before.version == after.version


def test_a_chain_of_5000_pairs_is_one_group() -> None:
    edges: list[Edge] = [(n, n + 1) for n in range(1, 5001)]

    (group,) = _groups(5001, edges)

    assert len(group.copies) == 5001


def test_a_pair_both_of_whose_records_moved_names_the_one_that_stood_for_the_kept() -> None:
    by_id = {_id(n): _source(n) for n in (1, 2, 3, 4)}

    got = waiting_pairs(
        by_id,
        [FoundPair(_id(4), _id(3), POSSIBLE)],
        removed_into={_id(3): _id(1), _id(4): _id(2)},
        closed=set(),
    )

    assert got == [WaitingPair(FoundPair(_id(2), _id(1), POSSIBLE), _id(3))]


def _held(sources: Iterable[CandidateSource], edges: Iterable[WaitingPair]) -> set[int]:
    """What is held where every record is in the phase."""
    by_id = {s.article_id: s for s in sources}
    return {copy.int for copy in held_in_phase(held_for(by_id, list(edges)), by_id)}


def test_a_copy_is_held_only_while_its_kept_record_is_in_the_phase() -> None:
    held = held_for({_id(n): _source(n) for n in (1, 2)}, [_edge(2, 1)])

    assert held == {_id(2): _id(1)}
    assert held_in_phase(held, {_id(1), _id(2)}) == {_id(2)}
    assert held_in_phase(held, {_id(2)}) == set()


def _edge(a: int, b: int, through: int | None = None) -> WaitingPair:
    pair = FoundPair(_id(a), _id(b), POSSIBLE)
    return WaitingPair(pair, _id(through) if through else None)


def test_only_a_copy_that_matches_the_kept_one_itself_is_held() -> None:
    sources = [_source(1, has_pdf=True), *(_source(n) for n in (2, 3, 4))]

    # 3 is joined through 2; 4 waits with 1 only through the removed 9.
    assert _held(sources, [_edge(2, 1), _edge(3, 2), _edge(4, 1, through=9)]) == {2}


@pytest.mark.parametrize("work", ["full_text", "title_abstract"])
def test_an_answer_does_not_change_which_copy_is_held(work: Work) -> None:
    answered = _source(2, work=work, protected=True)

    assert _groups([_source(1), answered], [(1, 2)])[0].copies[0].article_id == _id(2)
    assert _held([_source(1), answered], [_edge(2, 1)]) == {2}


def test_the_record_with_extraction_data_is_not_held() -> None:
    extracted = _source(2, work="extraction", protected=True)

    assert _held([_source(1, has_pdf=True), extracted], [_edge(2, 1)]) == {1}
