"""Duplicate rules: the golden set, the title join, and what a check may remove (pure, no I/O)."""

from __future__ import annotations

import random
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from itertools import combinations, permutations
from typing import Any
from uuid import UUID

import pytest

from app.repositories.duplicate_repository import CandidateSource
from app.services import duplicate_rules
from app.services.duplicate_groups import groups, held_for
from app.services.duplicate_rules import (
    BASIS,
    Finding,
    FoundPair,
    Plan,
    classify,
    find_pairs,
    is_conference_like,
    normalize_title,
    plan,
    suggest_kept,
    waiting_pairs,
)

TITLE = "Machine learning for sepsis prediction in adults"
OTHER_TITLE = "Dietary fibre and blood pressure in older women"
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
JAN_2 = datetime(2026, 1, 2, tzinfo=UTC)

# Title pairs at a known share of common trigrams, as (left, right).
AT_90 = (
    "early machine learning models predict",
    "early machine learning models predict new",
)
UNDER_90 = (
    "early machine learning models predict sepsis among hospital adults with chronic kidney "
    "disease using",
    "early machine learning models predict sepsis among hospital adults with chronic kidney "
    "disease using exploratory",
)
AT_95 = (
    "early machine learning models predict sepsis among hospital adults with chronic",
    "early machine learning models predict sepsis among hospital adults with chronic new",
)
UNDER_95 = (
    "early machine learning models predict sepsis among hospital adults with chronic kidney disease",
    "early machine learning models predict sepsis among hospital adults with chronic kidney "
    "disease large",
)
AT_85 = (
    "early machine learning models predict sepsis among hospital adults with",
    "early machine learning models predict sepsis among hospital adults with new updated",
)
UNDER_85 = ("early machine learning models", "early machine learning models large")

SAME_ARTICLE: dict[str, Any] = {
    "authors": ("Smith J",),
    "journal_title": "J. Med.",
    "volume": "12",
    "pages": "123-30",
}
# One article under its title in each of two languages, as a portal gives it.
PORTUGUESE = "Aprendizado de máquina para prever sepse em adultos"
SPANISH = "Aprendizaje automático y sepsis: estudio en hospitales"
TRANSLATED: dict[str, Any] = {"title": PORTUGUESE, "authors": ("Silva, Ana",)}
IN_ENGLISH: dict[str, Any] = {"title": TITLE, "authors": ("Silva A",)}


def _id(n: int) -> UUID:
    return UUID(int=n)


def _source(n: int, **fields: Any) -> CandidateSource:
    base: dict[str, Any] = {
        "article_id": _id(n),
        "title": TITLE,
        "pmid": None,
        "doi_key": None,
        "publication_year": 2020,
        "journal_title": None,
        "article_type": None,
        "zotero_item_type": None,
        "authors": (),
        "volume": None,
        "pages": None,
        "translated_titles": (),
        "work": None,
        "protected": False,
        "has_pdf": False,
        "has_abstract": False,
        "created_at": JAN_1,
    }
    base.update(fields)
    return CandidateSource(**base)


def test_normalize_title() -> None:
    assert normalize_title("Sepsis: a Review.") == normalize_title("sepsis a review")
    assert normalize_title("Sepsis: a Review.") == "sepsisareview"
    assert normalize_title(None) == ""


@pytest.mark.parametrize(
    ("a", "b", "expected"),
    [
        ("sepsis", "sepsis", 1.0),
        ("Sepsis: CARE!", "care sepsis", 1.0),
        ("Avaliação clínica", "avaliacao clinica", 1.0),
        ("cat", "cap", 2 / 6),  # "  c", " ca" shared; "cat", "at ", "cap", "ap " not
        ("sepsis", "", 0.0),
        ("", "", 0.0),
        ("?!", "?!", 0.0),
        (*AT_90, 0.90),
        (*AT_95, 0.95),
        (*AT_85, 0.85),
        (*UNDER_90, 95 / 106),
        (*UNDER_95, 91 / 96),
        (*UNDER_85, 28 / 33),
    ],
)
def test_score_is_the_share_of_common_trigrams(a: str, b: str, expected: float) -> None:
    # One PMID, so that the pair is judged whatever its titles are.
    left, right = _source(1, title=a, pmid="1"), _source(2, title=b, pmid="1")

    for x, y in ((left, right), (right, left)):
        assert classify(x, y) == Finding(True, "pmid", expected)
        assert [p.finding for p in find_pairs([x, y])] == [Finding(True, "pmid", expected)]


Side = dict[str, Any]
Expected = tuple[str, str] | None
C, P = "certain", "possible"


def _titled(titles: tuple[str, str], **both: Any) -> tuple[Side, Side]:
    return {"title": titles[0], **both}, {"title": titles[1], **both}


_DOI: Side = {"doi_key": "10.1/a"}
_GOLDEN: list[tuple[str, Side, Side, Expected]] = [
    # PMID
    ("pmid", {"pmid": "1"}, {"pmid": "1"}, (C, "pmid")),
    (
        "pmid_wins_over_other_doi_and_title",
        {"pmid": "1", "doi_key": "10.1/a"},
        {"pmid": "1", "doi_key": "10.1/b", "title": OTHER_TITLE},
        (C, "pmid"),
    ),
    ("pmid_differs", {"pmid": "1", "title": OTHER_TITLE}, {"pmid": "2"}, None),
    ("nothing_shared", {"title": OTHER_TITLE}, {}, None),
    # DOI
    ("doi_title", _DOI, {**_DOI, "title": TITLE.upper() + "."}, (C, "doi_title")),
    ("doi_title_at_90", *_titled(AT_90, **_DOI), (C, "doi_title")),
    ("doi_title_under_90", *_titled(UNDER_90, **_DOI), (P, "doi_only")),
    ("doi_other_title", _DOI, {**_DOI, "title": OTHER_TITLE}, (P, "doi_only")),
    ("doi_years_one_apart", _DOI, {**_DOI, "publication_year": 2021}, (C, "doi_title")),
    ("doi_years_two_apart", _DOI, {**_DOI, "publication_year": 2022}, (P, "doi_only")),
    ("doi_year_unknown", _DOI, {**_DOI, "publication_year": None}, (C, "doi_title")),
    (
        "doi_author_conflict",
        {**_DOI, "authors": ("Smith J",)},
        {**_DOI, "authors": ("Jones A",)},
        (P, "doi_only"),
    ),
    ("doi_author_unknown", {**_DOI, "authors": ("Smith J",)}, _DOI, (C, "doi_title")),
    (
        "doi_only_initials_are_unknown",
        {**_DOI, "authors": ("JAB",)},
        {**_DOI, "authors": ("Jones A",)},
        (C, "doi_title"),
    ),
    ("doi_page_conflict", {**_DOI, "pages": "1-9"}, {**_DOI, "pages": "11-9"}, (P, "doi_only")),
    ("doi_page_unknown", {**_DOI, "pages": "1-9"}, {**_DOI, "pages": " "}, (C, "doi_title")),
    # Equal normalised title
    ("title_all_equal", SAME_ARTICLE, SAME_ARTICLE, (C, "title")),
    (
        "title_pubmed_and_ris",
        SAME_ARTICLE,
        {**SAME_ARTICLE, "authors": ("Smith, John",), "pages": "123–130"},
        (C, "title"),
    ),
    (
        "title_pubmed_and_plain_name",
        {**SAME_ARTICLE, "authors": ("Smith JA",)},
        {**SAME_ARTICLE, "authors": ("John Smith",), "journal_title": "J Med"},
        (C, "title"),
    ),
    (
        "title_accents_in_the_name",
        {**SAME_ARTICLE, "authors": ("Gonçalves M",)},
        {**SAME_ARTICLE, "authors": ("Goncalves, Maria",)},
        (C, "title"),
    ),
    *(
        (f"title_{field}_unknown", SAME_ARTICLE, {**SAME_ARTICLE, field: empty}, (P, "title"))
        for field, empty in [
            ("publication_year", None),
            ("authors", ()),
            ("journal_title", None),
            ("volume", ""),
            ("pages", None),
        ]
    ),
    *(
        (f"title_{field}_differs", SAME_ARTICLE, {**SAME_ARTICLE, field: other}, (P, "title"))
        for field, other in [
            ("publication_year", 2021),
            ("authors", ("Jones A",)),
            ("journal_title", "Lancet"),
            ("volume", "13"),
            ("pages", "124-30"),
        ]
    ),
    (
        "title_other_doi",
        {**SAME_ARTICLE, "doi_key": "10.1/a"},
        {**SAME_ARTICLE, "doi_key": "10.1/b"},
        (P, "title"),
    ),
    (
        "title_other_pmid",
        {**SAME_ARTICLE, "pmid": "1"},
        {**SAME_ARTICLE, "pmid": "2"},
        (P, "title"),
    ),
    (
        "title_one_doi_known",
        {**SAME_ARTICLE, "doi_key": "10.1/a"},
        {**SAME_ARTICLE, "pmid": "2"},
        (C, "title"),
    ),
    ("title_20_characters", *_titled(("abcdefghij klmnopqrst",) * 2), (P, "title")),
    ("title_19_characters", *_titled(("abcdefghij klmnopqrs",) * 2), None),
    (
        "title_years_two_apart",
        {"title": "Editorial comment on sepsis care", "publication_year": 2015},
        {"title": "Editorial comment on sepsis care"},
        (P, "similar_title"),
    ),
    # Similar title
    ("similar_95_alone", *_titled(AT_95, publication_year=None), (P, "similar_title")),
    ("similar_under_95_alone", *_titled(UNDER_95), None),
    ("similar_85_author", *_titled(AT_85, authors=("Smith J",)), (P, "similar_title")),
    ("similar_under_85_author", *_titled(UNDER_85, authors=("Smith J",)), None),
    ("similar_85_no_author", *_titled(AT_85), None),
    (
        "similar_85_year_unknown",
        *_titled(AT_85, authors=("Smith J",), publication_year=None),
        None,
    ),
    (
        "similar_85_years_two_apart",
        {"title": AT_85[0], "authors": ("Smith J",)},
        {"title": AT_85[1], "authors": ("Smith J",), "publication_year": 2022},
        None,
    ),
    (
        "similar_85_years_one_apart",
        {"title": AT_85[0], "authors": ("Smith J",)},
        {"title": AT_85[1], "authors": ("Smith, John",), "publication_year": 2021},
        (P, "similar_title"),
    ),
    (
        "similar_accents",
        {"title": "Avaliação clínica da sepse em adultos"},
        {"title": "Avaliacao clinica da sepse em adultos"},
        (P, "similar_title"),
    ),
    (
        "parts_with_two_dois",
        {**SAME_ARTICLE, "title": f"{TITLE}: Part 1", "doi_key": "10.1/a"},
        {**SAME_ARTICLE, "title": f"{TITLE}: Part 2", "doi_key": "10.1/b"},
        (P, "similar_title"),
    ),
    # The title of one is a translated title (TT) of the other
    (
        "translated_title",
        {**TRANSLATED, "translated_titles": (TITLE.upper() + ".",)},
        IN_ENGLISH,
        (P, "translated_title"),
    ),
    (
        "translated_title_one_of_several",
        {**TRANSLATED, "translated_titles": (SPANISH, TITLE)},
        IN_ENGLISH,
        (P, "translated_title"),
    ),
    (
        "translated_title_each_names_the_other",
        {**TRANSLATED, "translated_titles": (TITLE,)},
        {**IN_ENGLISH, "translated_titles": (PORTUGUESE,)},
        (P, "translated_title"),
    ),
    (
        "translated_title_only_shared",
        {**TRANSLATED, "translated_titles": (SPANISH,)},
        {**IN_ENGLISH, "translated_titles": (SPANISH,)},
        None,
    ),
    (
        "translated_title_is_never_split",
        {**TRANSLATED, "translated_titles": (f"{TITLE}; {SPANISH}",)},
        IN_ENGLISH,
        None,
    ),
    (
        "translated_title_contained",
        {**TRANSLATED, "translated_titles": (TITLE.removesuffix(" in adults"),)},
        IN_ENGLISH,
        None,
    ),
    *(
        (
            f"translated_title_{n}_characters",
            {**TRANSLATED, "translated_titles": (short,)},
            {**IN_ENGLISH, "title": short},
            expected,
        )
        for n, short, expected in [
            (19, "abcdefghij klmnopqrs", None),
            (20, "abcdefghij klmnopqrst", (P, "translated_title")),
        ]
    ),
    (
        "translated_title_of_a_record_with_a_short_title",
        {**TRANSLATED, "title": "Sepse", "translated_titles": (TITLE,)},
        IN_ENGLISH,
        (P, "translated_title"),
    ),
    *(
        (
            f"translated_title_{name}",
            {**TRANSLATED, "translated_titles": (TITLE,), **left},
            {**IN_ENGLISH, **right},
            expected,
        )
        for name, left, right, expected in [
            ("year_one_apart", {}, {"publication_year": 2021}, None),
            ("year_unknown", {}, {"publication_year": None}, None),
            ("years_both_unknown", *({"publication_year": None},) * 2, None),
            ("author_differs", {}, {"authors": ("Jones A",)}, None),
            ("author_unknown", {}, {"authors": ()}, None),
            ("author_only_initials", {}, {"authors": ("SA",)}, None),
            ("other_pmid", {"pmid": "1"}, {"pmid": "2"}, None),
            ("other_doi", {"doi_key": "10.1/a"}, {"doi_key": "10.1/b"}, None),
            ("same_doi_other_pmid", {**_DOI, "pmid": "1"}, {**_DOI, "pmid": "2"}, (P, "doi_only")),
            (
                "one_identifier_each",
                {"pmid": "1"},
                {"doi_key": "10.1/b"},
                (P, "translated_title"),
            ),
            ("same_pmid_wins", {"pmid": "1"}, {"pmid": "1"}, (C, "pmid")),
            ("same_doi_wins", _DOI, _DOI, (P, "doi_only")),
            ("same_title_wins", {"title": TITLE}, {}, (P, "title")),
            ("similar_title_wins", {"title": f"{TITLE} a"}, {}, (P, "similar_title")),
            ("notice", {"article_type": "Erratum"}, {}, None),
            ("preprint", {"article_type": "Preprint"}, {}, None),
            ("conference", {"article_type": "CONF"}, {}, None),
            (
                "conference_twice",
                {"article_type": "CONF"},
                {"article_type": "CONF"},
                (P, "translated_title"),
            ),
            # Everything a certain title needs, but the titles themselves differ.
            (
                "never_certain",
                {"journal_title": "J Med", "volume": "1", "pages": "1"},
                {"journal_title": "J Med", "volume": "1", "pages": "1"},
                (P, "translated_title"),
            ),
        ]
    ),
    # Notices
    ("erratum_title", {**_DOI, "title": f"Erratum: {TITLE}"}, _DOI, None),
    (
        "erratum_type_same_pmid",
        {"pmid": "1", "article_type": "Published Erratum"},
        {"pmid": "1"},
        None,
    ),
    ("correction_to", {"title": f"Correction to {TITLE}"}, {}, None),
    ("retraction_note", {**_DOI, "title": f"Retraction Note: {TITLE}"}, _DOI, None),
    ("author_correction", {**_DOI, "title": f"Author Correction: {TITLE}"}, _DOI, None),
    ("title_is_only_a_notice", {**_DOI, "title": "Expression of concern"}, _DOI, None),
    ("notice_and_a_full_stop", {**_DOI, "title": "Erratum."}, _DOI, None),
    ("notice_in_brackets", {**_DOI, "title": f"[Erratum to: {TITLE}]"}, _DOI, None),
    (
        "retracted_in_brackets_is_the_article",
        {"pmid": "1", "title": f"[Retracted: {TITLE}.]"},
        {"pmid": "1"},
        (C, "pmid"),
    ),
    (
        "retracted_is_the_article",
        {"pmid": "1", "title": f"Retracted: {TITLE}"},
        {"pmid": "1"},
        (C, "pmid"),
    ),
    (
        "correction_as_a_common_word",
        {**_DOI, "title": "Correction formulas in sepsis"},
        _DOI,
        (P, "doi_only"),
    ),
    (
        "correction_before_a_word_that_starts_with_for",
        {**_DOI, "title": "Correction forces in sepsis"},
        _DOI,
        (P, "doi_only"),
    ),
    (
        "two_copies_of_one_erratum",
        {"pmid": "1", "title": f"Erratum: {TITLE}"},
        {"pmid": "1", "title": f"Erratum: {TITLE}"},
        (C, "pmid"),
    ),
    # A preprint or a conference abstract is its own record
    ("preprint_and_article", {**SAME_ARTICLE, "article_type": "Preprint"}, SAME_ARTICLE, None),
    ("preprint_doi_and_article", {"doi_key": "10.1101/2020.01"}, {"doi_key": "10.1/a"}, None),
    ("doi_that_only_starts_alike", {"doi_key": "10.11012/x"}, {}, (P, "title")),
    ("preprint_same_pmid", {"pmid": "1", "article_type": "Preprint"}, {"pmid": "1"}, (P, "pmid")),
    ("preprint_same_doi", {**_DOI, "article_type": "Preprint"}, _DOI, (P, "doi_title")),
    ("one_preprint_twice", {"doi_key": "10.1101/x"}, {"doi_key": "10.1101/x"}, (C, "doi_title")),
    ("abstract_and_article", {**SAME_ARTICLE, "article_type": "Congress"}, SAME_ARTICLE, None),
    (
        "abstract_and_article_same_doi",
        {**_DOI, "zotero_item_type": "conferencePaper"},
        _DOI,
        (P, "doi_title"),
    ),
    *(
        (f"abstract_twice_{name}", side, side, (P, label))
        for name, side, label in [
            ("title", {**SAME_ARTICLE, "article_type": "CONF"}, "title"),
            ("pmid", {"pmid": "1", "article_type": "Meeting Abstract"}, "pmid"),
            ("doi", {**_DOI, "article_type": "ABST"}, "doi_title"),
        ]
    ),
]


@pytest.mark.parametrize(
    ("left", "right", "expected"),
    [case[1:] for case in _GOLDEN],
    ids=[case[0] for case in _GOLDEN],
)
def test_golden_set(left: Side, right: Side, expected: Expected) -> None:
    a, b = _source(1, **left), _source(2, **right)

    found = classify(a, b)
    assert classify(b, a) == found
    got = None if found is None else (C if found.certain else P, found.label)
    assert got == expected

    # Whatever classifies, the search for pairs finds: no rule is out of its reach.
    assert [p.finding for p in find_pairs([a, b])] == ([] if found is None else [found])


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({}, False),
        ({"zotero_item_type": "conferencePaper"}, True),
        ({"article_type": "Clinical Trial Protocol"}, True),
        ({"article_type": " cpaper "}, True),
        ({"article_type": "Journal Article"}, False),
    ],
)
def test_is_conference_like(fields: Side, expected: bool) -> None:
    assert is_conference_like(_source(1, **fields)) is expected


def test_basis_of_each_label() -> None:
    assert BASIS == {
        "pmid": "pmid",
        "doi_title": "doi",
        "doi_only": "doi",
        "title": "title",
        "similar_title": "title",
        "translated_title": "title",
    }


# The keep order


_KEEP_CASES: list[tuple[str, Side, Side]] = [
    # (id, winner, loser): the loser is older and otherwise better below the level.
    (
        "work_beats_protected",
        {"work": "title_abstract", "protected": True},
        {"protected": True, "has_pdf": True, "has_abstract": True, "pmid": "1"},
    ),
    (
        "protected_beats_pdf",
        {"protected": True},
        {"has_pdf": True, "has_abstract": True, "pmid": "1"},
    ),
    ("pdf_beats_abstract", {"has_pdf": True}, {"has_abstract": True, "pmid": "1"}),
    ("abstract_beats_identifier", {"has_abstract": True}, {"pmid": "1"}),
    ("pmid_beats_age", {"pmid": "1"}, {}),
    ("doi_beats_age", {"doi_key": "10.1/a"}, {}),
]


@pytest.mark.parametrize(
    ("winner", "loser"), [case[1:] for case in _KEEP_CASES], ids=[case[0] for case in _KEEP_CASES]
)
def test_suggest_kept(winner: Side, loser: Side) -> None:
    newer = _source(1, created_at=JAN_2, **winner)
    older = _source(2, created_at=JAN_1, **loser)

    assert suggest_kept(newer, older) == _id(1)
    assert suggest_kept(older, newer) == _id(1)


def test_suggest_kept_oldest_then_lowest_id_at_a_tie() -> None:
    older, newer = _source(9, created_at=JAN_1), _source(1, created_at=JAN_2)
    assert suggest_kept(newer, older) == _id(9)

    low, high = _source(1), _source(2)
    assert suggest_kept(high, low) == _id(1)


# The join


_WORDS = [
    "sepsis",
    "adults",
    "machine",
    "learning",
    "kidney",
    "disease",
    "outcome",
    "trial",
    "cohort",
    "blood",
    "pressure",
    "children",
    "vaccine",
    "cancer",
    "screening",
    "therapy",
    "risk",
    "model",
    "predict",
    "hospital",
    "chronic",
    "acute",
    "stroke",
    "heart",
    "failure",
    "insulin",
    "diabetes",
    "surgery",
    "infection",
    "mortality",
    "quality",
    "review",
    "analysis",
]


def _random_sources(seed: int, n: int) -> list[CandidateSource]:
    rng = random.Random(seed)
    sources: list[CandidateSource] = []
    for i in range(1, n + 1):
        fields: Side = {
            "authors": (rng.choice(["Smith J", "Jones A", "Li W", "Li, Wei", "JAB", ""]),),
            "publication_year": rng.choice([2019, 2020, 2021, None]),
        }
        if sources and rng.random() < 0.5:
            words = rng.choice(sources).title.split()
            for _ in range(rng.randint(0, 2)):
                words[rng.randrange(len(words))] = rng.choice(_WORDS)
            if rng.random() < 0.3:
                words.append(rng.choice(["a", "new", "part"]))
        else:
            words = rng.sample(_WORDS, rng.randint(2, 16))
        if sources and rng.random() < 0.3:
            fields["translated_titles"] = tuple(
                s.title.upper() for s in rng.sample(sources, min(2, len(sources)))
            )
        if rng.random() < 0.1:
            fields["pmid"] = str(rng.randint(1, 30))
        if rng.random() < 0.1:
            fields["doi_key"] = f"10.1/{rng.randint(1, 30)}"
        sources.append(_source(i, title=" ".join(words), **fields))
    return sources


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_find_pairs_equals_comparing_all_pairs(seed: int) -> None:
    sources = _random_sources(seed, 400)
    expected = {
        frozenset({a.article_id, b.article_id}): found
        for a, b in combinations(sources, 2)
        if (found := classify(a, b)) is not None
    }

    pairs = find_pairs(sources)

    assert {f.label for f in expected.values()} >= {
        "pmid",
        "title",
        "similar_title",
        "translated_title",
    }
    assert len(pairs) == len(expected)
    assert {frozenset({p.article_id, p.kept_article_id}): p.finding for p in pairs} == expected
    by_id = {s.article_id: s for s in sources}
    assert all(
        p.kept_article_id == suggest_kept(by_id[p.article_id], by_id[p.kept_article_id])
        for p in pairs
    )
    assert find_pairs(sources[::-1]) == pairs


def _holder(n: int, **fields: Any) -> CandidateSource:
    """A record that has TITLE as a translated title, under a title like no other."""
    own = " ".join(f"{chr(97 + n % 26) * 3}{chr(97 + k) * 4}" for k in range(8))
    return _source(n, **{**TRANSLATED, "title": own, "translated_titles": (TITLE,), **fields})


def _titled(n: int, **fields: Any) -> CandidateSource:
    """A record of that title, at times with it as a translated title too."""
    return _source(n, **{**IN_ENGLISH, "translated_titles": (TITLE,) * (n % 2), **fields})


@dataclass(frozen=True)
class _Asked:
    pairs: int
    groups: list[tuple[UUID, set[UUID], set[UUID]]]
    """Each group's (kept record, records, direct copies)."""
    held: dict[UUID, UUID]


def _asked(sources: list[CandidateSource]) -> _Asked:
    """What a person is asked about, and what waits outside the queues meanwhile."""
    by_id = {s.article_id: s for s in sources}
    pairs = find_pairs(sources)
    waiting = waiting_pairs(by_id, pairs, removed_into={}, closed=set())
    return _Asked(
        len(pairs),
        [
            (
                group.copies[0].article_id,
                {c.article_id for c in group.copies},
                {c.article_id for c in group.copies if c.direct},
            )
            for group in groups(by_id, waiting, [])
        ],
        held_for(by_id, waiting),
    )


def _assert_cut_changes_nothing(
    monkeypatch: pytest.MonkeyPatch, sources: list[CandidateSource]
) -> _Asked:
    whole = _asked(sources)
    monkeypatch.setattr(duplicate_rules, "_TRANSLATED_CROWD", 0)
    cut = _asked(sources)

    assert cut.groups == whole.groups
    assert cut.held == whole.held
    assert cut.pairs < whole.pairs
    return cut


@pytest.mark.parametrize(
    "sources",
    [
        [
            *(_source(n, **IN_ENGLISH, pmid="1" if n == 2 else None) for n in range(1, 13)),
            # The first ones do not match record 2, which the keep order puts first.
            *(_holder(n, pmid="9" if n < 23 else None) for n in range(20, 32)),
        ],
        [
            *(_source(n, **IN_ENGLISH, pmid=str(n)) for n in range(1, 13)),
            *(_holder(n, has_pdf=n == 25) for n in range(20, 32)),
        ],
        # Each titled record matches one holder and the last one, no other.
        [
            *(_source(n, **IN_ENGLISH, pmid=str(n)) for n in range(1, 13)),
            *(_holder(n, pmid=str(n - 19), doi_key=f"10.1/{n}") for n in range(20, 32)),
            _holder(40),
        ],
    ],
    ids=["the_kept_one_is_titled", "the_kept_one_is_a_holder", "every_identifier_differs"],
)
def test_a_crowd_of_translated_titles_is_cut_without_changing_its_group(
    monkeypatch: pytest.MonkeyPatch, sources: list[CandidateSource]
) -> None:
    """The group a person is asked about, its kept record, its direct copies and the held ones."""
    assert len(_assert_cut_changes_nothing(monkeypatch, sources).groups) == 1


@pytest.mark.parametrize("make", [_titled, _holder])
def test_one_answer_in_a_cut_crowd_releases_no_held_copy(
    monkeypatch: pytest.MonkeyPatch, make: Callable[..., CandidateSource]
) -> None:
    """The group keeps the answered record; the queues, which must not tell of the answer, keep
    the one they would keep without it."""
    sources = [
        *(_titled(n) for n in range(2, 13)),
        *(_holder(n) for n in range(20, 32)),
        make(40, work="title_abstract", protected=True),
        make(50, has_pdf=True),
    ]

    cut = _assert_cut_changes_nothing(monkeypatch, sources)

    ((kept, _, direct),) = cut.groups
    assert kept == _id(40)
    assert len(cut.held) >= 11
    assert set(cut.held.values()) == {_id(50)}
    assert len(direct) > 11


@pytest.mark.parametrize("seed", range(40))
def test_the_cut_changes_no_group_of_a_random_crowd(
    monkeypatch: pytest.MonkeyPatch, seed: int
) -> None:
    """Records of every kind, some with work, some with an identifier that another
    shares or that is like no other; some have the title as their own translated title too."""
    rng = random.Random(seed)
    unknown = [None] * rng.choice([1, 4, 12])
    sources = []
    for n in range(1, 121):
        make = rng.choice([_titled, _holder])
        work = rng.choice([*[None] * 7, "title_abstract", "full_text", "extraction"])
        sources.append(
            make(
                n,
                authors=(rng.choice(["Silva, Ana", "Silva B", "Souza, Ana"]),),
                pmid=rng.choice([*unknown, "1", "2", f"9{n}", f"9{n}"]),
                doi_key=rng.choice([*unknown, "10.1/a", "10.1/b", f"10.1/{n}", f"10.1/{n}"]),
                article_type=rng.choice([None, None, "Preprint", "CONF", "Erratum"]),
                publication_year=rng.choice([2020, 2020, 2021]),
                has_pdf=rng.random() < 0.1,
                work=work,
                protected=work is not None or rng.random() < 0.1,
            )
        )

    _assert_cut_changes_nothing(monkeypatch, sources)


def test_a_crowd_whose_identifiers_all_differ_is_not_compared_pair_by_pair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every record of a file may have a DOI of its own: nothing matches, and that is found
    without looking at each of the pairs."""
    monkeypatch.setattr(duplicate_rules, "_TRANSLATED_CROWD", 100)
    looked = 0
    real = duplicate_rules._translated_match

    def counted(a: Any, b: Any) -> bool:
        nonlocal looked
        looked += 1
        return real(a, b)

    monkeypatch.setattr(duplicate_rules, "_translated_match", counted)
    sources = [
        *(_source(n, **IN_ENGLISH, doi_key=f"10.1/{n}") for n in range(1, 21)),
        *(_holder(n, doi_key=f"10.1/{n}") for n in range(30, 60)),
    ]

    assert {p.finding.label for p in find_pairs(sources)} == {"title"}
    assert looked <= len(sources)


# The plan


CERTAIN = Finding(certain=True, label="pmid", score=1.0)
POSSIBLE = Finding(certain=False, label="similar_title", score=0.96)


def _pair(a: CandidateSource, b: CandidateSource, finding: Finding = CERTAIN) -> FoundPair:
    kept = suggest_kept(a, b)
    copy = b.article_id if kept == a.article_id else a.article_id
    return FoundPair(copy, kept, finding)


def _pairs(*ends: tuple[int, int]) -> set[frozenset[UUID]]:
    return {frozenset({_id(a), _id(b)}) for a, b in ends}


def _plan(
    sources: Iterable[CandidateSource],
    pairs: Iterable[FoundPair],
    *,
    removed_into: dict[int, int] | None = None,
    closed: set[frozenset[UUID]] | None = None,
    apart: set[frozenset[UUID]] | None = None,
) -> Plan:
    return plan(
        list(sources),
        list(pairs),
        removed_into={_id(a): _id(b) for a, b in (removed_into or {}).items()},
        closed=closed or set(),
        apart=apart or set(),
    )


def _ends(pairs: Iterable[FoundPair]) -> list[tuple[int, int]]:
    return [(p.article_id.int, p.kept_article_id.int) for p in pairs]


def _shown(
    sources: Iterable[CandidateSource],
    pairs: Iterable[FoundPair],
    *,
    removed_into: dict[int, int] | None = None,
    closed: set[frozenset[UUID]] | None = None,
) -> list[FoundPair]:
    """What a person is asked, between the records that are live."""
    waiting = waiting_pairs(
        {s.article_id: s for s in sources},
        pairs,
        removed_into={_id(a): _id(b) for a, b in (removed_into or {}).items()},
        closed=closed or set(),
    )
    return [w.pair for w in waiting]


def test_plan_removes_each_certain_copy_into_the_best_record() -> None:
    a, b, c = _source(1), _source(2, has_pdf=True), _source(3)

    got = _plan([a, b, c], [_pair(a, b), _pair(b, c), _pair(a, c)])

    assert _ends(got.removals) == [(1, 2), (3, 2)]
    # The pair of the two copies stays stored, and is not asked while both are removed.
    assert _ends(got.waiting) == [(3, 1)]
    gone = {1: 2, 3: 2}
    assert _shown([a, b, c], got.waiting, removed_into=gone, closed=_pairs((1, 2), (3, 2))) == []


def test_plan_stores_a_chain_as_found_on_every_check() -> None:
    a, b, c = _source(1), _source(2), _source(3)
    pairs = [_pair(a, b), _pair(b, c)]

    first = _plan([a, b, c], pairs)
    second = _plan([a, b, c], pairs, removed_into={2: 1}, closed=_pairs((1, 2)))

    assert _ends(first.removals) == [(2, 1)]
    assert _ends(first.waiting) == [(3, 2)]
    assert second == Plan(removals=[], waiting=first.waiting)
    shown = _shown([a, b, c], first.waiting, removed_into={2: 1}, closed=_pairs((1, 2)))
    assert _ends(shown) == [(3, 1)]


def test_waiting_follows_a_chain_of_removals_to_the_live_record() -> None:
    a, b, c, d = (_source(n) for n in (1, 2, 3, 4))

    got = _shown([a, b, c, d], [_pair(c, d, POSSIBLE)], removed_into={3: 2, 2: 1})

    assert _ends(got) == [(4, 1)]


def test_waiting_drops_pairs_that_reach_no_live_record() -> None:
    a, b, c = _source(1), _source(2), _source(3)
    pairs = [_pair(a, b), _pair(b, c)]

    for removed_into in ({2: 9}, {1: 2, 2: 3, 3: 1}):
        assert _shown([a, b, c], pairs, removed_into=removed_into) == []
        assert _plan([a, b, c], pairs, removed_into=removed_into).removals == []


def test_plan_keeps_the_protected_copy() -> None:
    better, protected = _source(1, has_pdf=True, has_abstract=True), _source(2, protected=True)

    got = _plan([better, protected], [_pair(better, protected)])

    assert _ends(got.removals) == [(1, 2)]


def test_plan_two_protected_copies_wait() -> None:
    a, b, c = _source(1, protected=True), _source(2, protected=True), _source(3)

    got = _plan([a, b, c], [_pair(a, b), _pair(a, c), _pair(b, c)])

    assert _ends(got.removals) == [(3, 1)]
    assert _ends(got.waiting) == [(2, 1), (3, 2)]


def test_plan_never_removes_a_pair_a_person_cleared() -> None:
    a, b = _source(1), _source(2)

    got = _plan([a, b], [_pair(a, b)], apart=_pairs((1, 2)))

    assert got.removals == []
    assert _ends(got.waiting) == [(2, 1)]


def test_plan_records_ruled_distinct_are_not_both_removed_into_a_third() -> None:
    a, b, d = _source(1), _source(2), _source(4, has_pdf=True)
    ruled = _pairs((1, 2))

    got = _plan([a, b, d], [_pair(a, b), _pair(a, d), _pair(b, d)], closed=ruled, apart=ruled)

    assert got.removals == []
    assert _ends(got.waiting) == [(1, 4), (2, 4)]


def test_plan_a_ruling_on_a_removed_copy_still_holds() -> None:
    # 2 is already removed into 4; a person said 1 and 2 are different records.
    a, b, d = _source(1), _source(2), _source(4, has_pdf=True)
    ruled = _pairs((1, 2))

    got = _plan(
        [a, b, d],
        [_pair(a, d), _pair(b, d)],
        removed_into={2: 4},
        closed=ruled | _pairs((2, 4)),
        apart=ruled,
    )

    assert got.removals == []
    assert _ends(got.waiting) == [(1, 4)]
    assert _ends(_shown([a, b, d], got.waiting, removed_into={2: 4}, closed=ruled)) == [(1, 4)]


def test_plan_an_old_undo_inside_one_record_does_not_stop_the_group() -> None:
    # A person cleared 2 and 1, then ruled them duplicates after all.
    a, b, c = _source(1), _source(2), _source(3)

    got = _plan(
        [a, b, c],
        [_pair(a, b), _pair(a, c)],
        removed_into={2: 1},
        closed=_pairs((1, 2)),
        apart=_pairs((1, 2)),
    )

    assert _ends(got.removals) == [(3, 1)]


def test_plan_with_every_pair_closed_does_nothing() -> None:
    a, b, c = _source(1), _source(2), _source(3)
    pairs = [_pair(a, b), _pair(b, c), _pair(a, c)]

    assert _plan([a, b, c], pairs, closed=_pairs((1, 2), (2, 3), (1, 3))) == Plan([], [])


def test_waiting_a_closed_pair_does_not_come_back_through_a_removed_copy() -> None:
    a, b, c = _source(1), _source(2), _source(3)

    got = _shown([a, b, c], [_pair(b, c)], removed_into={2: 1}, closed=_pairs((1, 2), (1, 3)))

    assert got == []


def test_waiting_keeps_the_best_finding_of_a_repeated_pair() -> None:
    a, b, c = _source(1), _source(2), _source(3)

    pairs = [_pair(a, c, POSSIBLE), _pair(b, c, CERTAIN)]
    closed = _pairs((1, 2))

    # Certain only through the removed copy, so a person still decides.
    assert _plan([a, b, c], pairs, removed_into={2: 1}, closed=closed).removals == []
    assert _shown([a, b, c], pairs, removed_into={2: 1}, closed=closed) == [
        FoundPair(_id(3), _id(1), CERTAIN)
    ]


def test_plan_orders_certain_first_then_score_then_ids() -> None:
    sources = [_source(n, protected=True) for n in range(1, 9)]
    by_n = dict(enumerate(sources, start=1))
    low = replace(POSSIBLE, score=0.86)

    got = _plan(
        sources,
        [
            _pair(by_n[1], by_n[2], low),
            _pair(by_n[7], by_n[8], POSSIBLE),
            _pair(by_n[3], by_n[4], POSSIBLE),
            _pair(by_n[5], by_n[6], replace(CERTAIN, score=0.5)),
        ],
    )

    assert _ends(got.waiting) == [(6, 5), (4, 3), (8, 7), (2, 1)]


def test_waiting_does_not_depend_on_the_order_of_findings_that_tie() -> None:
    # 2 and 3 went into 1 and 4, so three pairs of one score become the one pair 4 and 1.
    sources = [_source(n) for n in (1, 2, 3, 4)]
    by_n = dict(enumerate(sources, start=1))
    tied = [
        _pair(by_n[1], by_n[4], Finding(False, "similar_title", 0.96)),
        _pair(by_n[2], by_n[4], Finding(False, "title", 0.96)),
        _pair(by_n[1], by_n[3], Finding(False, "doi_only", 0.96)),
    ]

    shown = [
        _shown(sources, order, removed_into={2: 1, 3: 4}, closed=_pairs((1, 2), (3, 4)))
        for order in permutations(tied)
    ]

    assert _ends(shown[0]) == [(4, 1)]
    assert shown[0][0].finding.label == "doi_only"
    assert all(got == shown[0] for got in shown)


def test_plan_reaches_the_final_state_at_once() -> None:
    # 2 goes into 1; what is left of the group, 3 and 4, is a certain pair of its own.
    a, b, c, d = (_source(n) for n in (1, 2, 3, 4))

    got = _plan([a, b, c, d], [_pair(a, b), _pair(b, c), _pair(c, d)])

    assert _ends(got.removals) == [(2, 1), (4, 3)]
    assert _ends(got.waiting) == [(3, 2)]


@pytest.mark.parametrize("seed", range(200))
def test_plan_a_second_check_changes_nothing(seed: int) -> None:
    rng = random.Random(seed)
    sources = [
        _source(n, protected=rng.random() < 0.15, has_pdf=rng.random() < 0.3) for n in range(1, 21)
    ]
    labels: list[Finding] = [CERTAIN, CERTAIN, CERTAIN, POSSIBLE]
    drawn = rng.sample(list(combinations(sources, 2)), 25)
    pairs = [_pair(a, b, rng.choice(labels)) for a, b in drawn]
    ruled = [frozenset({a.article_id, b.article_id}) for a, b in rng.sample(drawn, 3)]
    apart, closed = set(ruled), set(ruled[:1])  # one distinct, two cleared

    first = plan(sources, pairs, removed_into={}, closed=closed, apart=apart)
    rng.shuffle(pairs)
    gone = {p.article_id: p.kept_article_id for p in first.removals}
    second = plan(
        sources[::-1],
        pairs,
        removed_into=gone,
        closed=closed | {frozenset({p.article_id, p.kept_article_id}) for p in first.removals},
        apart=apart,
    )

    assert second == Plan([], first.waiting)
    assert len(gone) == len(first.removals)
    assert not any(s.protected for s in sources if s.article_id in gone)
    # Whoever a person kept apart did not end up in one record.
    for ends in apart:
        stands_for = set()
        for end in ends:
            while end in gone:
                end = gone[end]
            stands_for.add(end)
        assert len(stands_for) == 2
