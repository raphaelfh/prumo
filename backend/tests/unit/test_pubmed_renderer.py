"""The strategy document as PubMed text."""

from typing import Any

import pytest

from app.schemas.search_strategy import (
    BlocksStrategy,
    Concept,
    MeshTerm,
    NearbyTerm,
    Term,
    TextStrategy,
    WordTerm,
)
from app.services.search.query_warnings import query_warnings
from app.services.search.render.pubmed import (
    render_concept,
    render_concepts,
    render_query,
    render_term,
)


def _mesh(narrower: bool = True) -> MeshTerm:
    return MeshTerm(kind="mesh", heading="Heart Failure", descriptor="D006333", narrower=narrower)


def _word(text: str) -> WordTerm:
    return WordTerm(kind="word", text=text)


def _concept(concept_id: str, *terms: Term) -> Concept:
    return Concept(id=concept_id, name="A concept", terms=list(terms))


_SEPSIS = [_concept("s", _word("sepsis"))]
_BOTH = [_concept("h", _mesh(), _word("heart failure")), _concept("s", _word("sepsis"))]


def _blocks(concepts: list[Concept], **limits: Any) -> BlocksStrategy:
    return BlocksStrategy.model_validate(
        {
            "version": 1,
            "mode": "blocks",
            "concepts": [concept.model_dump() for concept in concepts],
            "limits": {name: {"reason": "why", **limit} for name, limit in limits.items()},
            "known_articles": [],
            "reused": [],
        }
    )


@pytest.mark.parametrize(
    ("term", "printed"),
    [
        (_mesh(), '"Heart Failure"[mh]'),
        (_mesh(narrower=False), '"Heart Failure"[mh:noexp]'),
        (_word("heart failure"), '"heart failure"[tiab]'),
        (_word("sepsis"), '"sepsis"[tiab]'),
        (_word("cardi*"), "cardi*[tiab]"),
        (_word("covid-19*"), "covid-19*[tiab]"),
        (_word("heart fail*"), '"heart fail*"[tiab]'),
        (_word("a/b*"), '"a/b*"[tiab]'),
        (_word("OR"), '"OR"[tiab]'),
        (NearbyTerm(kind="nearby", text="heart failure"), '"heart failure"[tiab:~0]'),
    ],
)
def test_render_term(term: Term, printed: str) -> None:
    assert render_term(term) == printed


def test_a_concept_of_one_term() -> None:
    assert render_concept(_SEPSIS[0]) == '("sepsis"[tiab])'


def test_two_concepts() -> None:
    assert (
        render_concepts(_blocks(_BOTH))
        == '("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])'
    )


def test_a_concept_without_terms_is_left_out() -> None:
    document = _blocks([_concept("e"), *_SEPSIS])

    assert render_query(document) == '("sepsis"[tiab])'


def test_a_term_repeated_in_a_concept_is_printed_once() -> None:
    concept = _concept("s", _word("sepsis"), _word("shock"), _word("sepsis"))

    assert render_concept(concept) == '("sepsis"[tiab] OR "shock"[tiab])'


def test_no_term_gives_no_query_whatever_the_limits() -> None:
    assert render_query(_blocks([_concept("e")], humans={})) == ""


def test_the_text_mode_is_left_unchanged() -> None:
    document = TextStrategy(
        version=1,
        mode="text",
        query_text='  sepsis[tiab]\nOR "shock"  ',
        known_articles=[],
        reused=[],
    )

    assert render_query(document) == '  sepsis[tiab]\nOR "shock"  '


_ALL_LIMITS: dict[str, dict[str, Any]] = {
    "dates": {"from_date": "2010-01-01", "to_date": "2020-12-31"},
    "languages": {"languages": ["english", "portuguese"]},
    "types": {"types": ["Randomized Controlled Trial", "Review"]},
    "humans": {},
}

_GOLDENS: dict[str, tuple[BlocksStrategy, str]] = {
    "dates from": (
        _blocks(_SEPSIS, dates={"from_date": "2010-01-01"}),
        '(("sepsis"[tiab])) AND 2010/01/01:3000[dp]',
    ),
    "dates to": (
        _blocks(_SEPSIS, dates={"to_date": "2020-12-31"}),
        '(("sepsis"[tiab])) AND 1800:2020/12/31[dp]',
    ),
    "languages": (
        _blocks(_SEPSIS, languages={"languages": ["english", "portuguese"]}),
        '(("sepsis"[tiab])) AND (english[la] OR portuguese[la])',
    ),
    "types": (
        _blocks(_SEPSIS, types={"types": ["Randomized Controlled Trial", "Review"]}),
        '(("sepsis"[tiab])) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])',
    ),
    "humans alone": (
        _blocks(_SEPSIS, humans={}),
        '(("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])',
    ),
    "everything": (
        _blocks(_BOTH, **_ALL_LIMITS),
        '((("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])) AND 2010/01/01:2020/12/31[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])',
    ),
}


@pytest.mark.parametrize(("document", "printed"), _GOLDENS.values(), ids=_GOLDENS.keys())
def test_a_query_with_limits(document: BlocksStrategy, printed: str) -> None:
    assert render_query(document) == printed


@pytest.mark.parametrize(
    "document", [golden for golden, _ in _GOLDENS.values()], ids=_GOLDENS.keys()
)
def test_a_rendered_document_has_balanced_brackets(document: BlocksStrategy) -> None:
    codes = [warning.code for warning in query_warnings(render_query(document))]

    assert not [code for code in codes if code.startswith("UNBALANCED_")]


@pytest.mark.parametrize(
    ("text", "code"), [("car*", "SHORT_WILDCARD"), ("heart AND lung", "OPERATOR_IN_PHRASE")]
)
def test_the_local_rules_see_a_rendered_term(text: str, code: str) -> None:
    assert [warning.code for warning in query_warnings(render_term(_word(text)))] == [code]
