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


_ALL_LIMITS: dict[str, dict[str, Any]] = {
    "dates": {"from_date": "2010-01-01", "to_date": "2020-12-31"},
    "languages": {"languages": ["english", "portuguese"]},
    "types": {"types": ["Randomized Controlled Trial", "Review"]},
    "humans": {},
}

# Every golden literal, as (what is rendered, the literal).
_GOLDENS: dict[str, tuple[str, str]] = {
    "mesh": (render_term(_mesh()), '"Heart Failure"[mh]'),
    "mesh not narrower": (render_term(_mesh(narrower=False)), '"Heart Failure"[mh:noexp]'),
    "phrase": (render_term(_word("heart failure")), '"heart failure"[tiab]'),
    "word": (render_term(_word("sepsis")), '"sepsis"[tiab]'),
    "wildcard": (render_term(_word("cardi*")), "cardi*[tiab]"),
    "wildcard with a hyphen": (render_term(_word("covid-19*")), "covid-19*[tiab]"),
    "wildcard phrase": (render_term(_word("heart fail*")), '"heart fail*"[tiab]'),
    "wildcard with a slash": (render_term(_word("a/b*")), '"a/b*"[tiab]'),
    "operator": (render_term(_word("OR")), '"OR"[tiab]'),
    "nearby": (
        render_term(NearbyTerm(kind="nearby", text="heart failure")),
        '"heart failure"[tiab:~0]',
    ),
    "a concept of one term": (render_concept(_SEPSIS[0]), '("sepsis"[tiab])'),
    "two concepts": (
        render_concepts(_blocks(_BOTH)),
        '("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])',
    ),
    "a concept without terms is left out": (
        render_query(_blocks([_concept("e"), *_SEPSIS])),
        '("sepsis"[tiab])',
    ),
    "a repeated term is printed once": (
        render_concept(_concept("s", _word("sepsis"), _word("shock"), _word("sepsis"))),
        '("sepsis"[tiab] OR "shock"[tiab])',
    ),
    "the text mode is left unchanged": (
        render_query(
            TextStrategy(
                version=1,
                mode="text",
                query_text='  sepsis[tiab]\nOR "shock"  ',
                known_articles=[],
                reused=[],
            )
        ),
        '  sepsis[tiab]\nOR "shock"  ',
    ),
    "dates from": (
        render_query(_blocks(_SEPSIS, dates={"from_date": "2010-01-01"})),
        '(("sepsis"[tiab])) AND 2010/01/01:3000[dp]',
    ),
    "dates to": (
        render_query(_blocks(_SEPSIS, dates={"to_date": "2020-12-31"})),
        '(("sepsis"[tiab])) AND 1800:2020/12/31[dp]',
    ),
    "languages": (
        render_query(_blocks(_SEPSIS, languages={"languages": ["english", "portuguese"]})),
        '(("sepsis"[tiab])) AND (english[la] OR portuguese[la])',
    ),
    "types": (
        render_query(_blocks(_SEPSIS, types={"types": ["Randomized Controlled Trial", "Review"]})),
        '(("sepsis"[tiab])) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])',
    ),
    "humans alone": (
        render_query(_blocks(_SEPSIS, humans={})),
        '(("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])',
    ),
    "everything": (
        render_query(_blocks(_BOTH, **_ALL_LIMITS)),
        '((("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])) AND 2010/01/01:2020/12/31[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])',
    ),
}


@pytest.mark.parametrize(("rendered", "printed"), _GOLDENS.values(), ids=_GOLDENS.keys())
def test_golden(rendered: str, printed: str) -> None:
    assert rendered == printed


@pytest.mark.parametrize(
    "printed", [golden for _, golden in _GOLDENS.values()], ids=_GOLDENS.keys()
)
def test_a_golden_has_balanced_brackets(printed: str) -> None:
    codes = [warning.code for warning in query_warnings(printed)]

    assert not [code for code in codes if code.startswith("UNBALANCED_")]


def test_no_term_gives_no_query_whatever_the_limits() -> None:
    assert render_query(_blocks([_concept("e")], humans={})) == ""


@pytest.mark.parametrize(
    ("text", "code"), [("car*", "SHORT_WILDCARD"), ("heart AND lung", "OPERATOR_IN_PHRASE")]
)
def test_the_local_rules_see_a_rendered_term(text: str, code: str) -> None:
    assert [warning.code for warning in query_warnings(render_term(_word(text)))] == [code]
