"""The strategy's picked concepts as a ClinicalTrials.gov expression.

An empty expression returns every study and an unquoted term can run an operator, so
the golden strings are whole.
"""

from __future__ import annotations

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
from app.services.search.render.clinicaltrials import (
    RegisterExpressionError,
    phrase,
    render_expression,
)


def _word(text: str) -> WordTerm:
    # Not validated: the renderer also refuses what a stored document cannot hold today.
    return WordTerm.model_construct(kind="word", text=text)


def _mesh(heading: str, *, narrower: bool = True) -> MeshTerm:
    return MeshTerm(kind="mesh", heading=heading, descriptor="D006333", narrower=narrower)


def _concept(concept_id: str, *terms: Term, name: str = "Name") -> Concept:
    return Concept.model_construct(id=concept_id, name=name, element=None, terms=list(terms))


def _document(*concepts: Concept) -> BlocksStrategy:
    return BlocksStrategy.model_construct(
        version=1, mode="blocks", concepts=list(concepts), known_articles=[], reused=[]
    )


def _refused(document: Any, concept_ids: list[str]) -> RegisterExpressionError:
    with pytest.raises(RegisterExpressionError) as refused:
        render_expression(document, concept_ids)
    return refused.value


_HEART = _concept("c1", _mesh("Heart Failure"), _word("cardiac failure"), name="Heart failure")
_READMISSION = _concept("c2", _word("readmission"), _word("rehospitalization"), name="Readmission")
_HEART_AND_READMISSION = (
    '("Heart Failure" OR "cardiac failure") AND ("readmission" OR "rehospitalization")'
)


@pytest.mark.parametrize(
    ("concepts", "concept_ids", "expression"),
    [
        ([_HEART, _READMISSION], ["c1", "c2"], _HEART_AND_READMISSION),
        ([_HEART, _READMISSION], ["c2", "c1"], _HEART_AND_READMISSION),
        ([_concept("c1", _word("asthma"))], ["c1"], '("asthma")'),
        ([_concept("c1", _word("crohn’s disease"))], ["c1"], '("crohn\'s disease")'),
        ([_concept("c1", _word("crohn‘s disease"))], ["c1"], '("crohn\'s disease")'),
        ([_concept("c1", _word("crohnʼs disease"))], ["c1"], '("crohn\'s disease")'),
        (
            [_concept("c1", _mesh("Diabetes Mellitus, Type 2", narrower=False))],
            ["c1"],
            '("Diabetes Mellitus, Type 2")',
        ),
        (
            [_concept("c1", NearbyTerm(kind="nearby", text="exercise training"))],
            ["c1"],
            '("exercise training")',
        ),
        (
            [_concept("c1", _word("heart OR attack"), _word("not asthma"))],
            ["c1"],
            '("heart OR attack" OR "not asthma")',
        ),
        (
            [_concept("c1", _word("Asthma"), _word("asthma"), _word("readmi*"))],
            ["c1"],
            '("Asthma")',
        ),
        ([_concept("c1", _word("  heart \u00a0 attack "))], ["c1"], '("heart attack")'),
        ([_HEART, _READMISSION], ["c2"], '("readmission" OR "rehospitalization")'),
    ],
)
def test_golden_expressions(
    concepts: list[Concept], concept_ids: list[str], expression: str
) -> None:
    assert render_expression(_document(*concepts), concept_ids).text == expression


def test_what_was_sent_left_out_and_searched_as_a_phrase() -> None:
    first = _concept(
        "c1",
        _word("Asthma"),
        _word("asthma"),
        _word("readmi*"),
        _word("Readmi*"),
        NearbyTerm(kind="nearby", text="exercise training"),
        _word("-"),
        name="One",
    )
    second = _concept("c2", _word("asthma"), name="Two")

    rendered = render_expression(_document(first, second), {"c2", "c1"})

    assert rendered.text == '("Asthma" OR "exercise training") AND ("asthma")'
    assert rendered.words == (("c1", "Asthma"), ("c1", "exercise training"), ("c2", "asthma"))
    assert rendered.left_out == (("c1", "readmi*"),)
    assert rendered.as_phrase == (("c1", "exercise training"),)
    assert rendered.concepts == (("c1", "One"), ("c2", "Two"))


@pytest.mark.parametrize("terms", [[], ["readmi*", "child*"], ["-"]])
def test_a_picked_concept_with_nothing_to_send_is_refused(terms: list[str]) -> None:
    document = _document(_HEART, _concept("c9", *[_word(text) for text in terms]))

    error = _refused(document, ["c1", "c9"])

    assert (error.reason, error.concept_id, error.term_index) == ("empty_concept", "c9", None)
    assert (error.code, error.status_code) == ("REGISTER_EXPRESSION_REFUSED", 422)
    assert error.details == {"reason": "empty_concept", "concept_id": "c9", "term_index": None}


def test_no_concept_is_never_an_empty_expression() -> None:
    assert _refused(_document(_HEART), []).reason == "empty_concept"
    assert _refused(_document(), []).reason == "empty_concept"


@pytest.mark.parametrize(
    ("character", "reason"),
    [
        ('"', "double_quote"),
        ("“", "double_quote"),
        ("”", "double_quote"),
        ("\uff02", "double_quote"),
        ("\u201e", "double_quote"),
        ("\u201f", "double_quote"),
        ("\u2033", "double_quote"),
        ("\\", "backslash"),
    ],
)
def test_a_double_quote_or_a_backslash_is_refused_with_its_place(
    character: str, reason: str
) -> None:
    document = _document(_concept("c1", _word("asthma"), _word(f"a{character}b*")))

    error = _refused(document, ["c1"])

    assert (error.reason, error.concept_id, error.term_index) == (reason, "c1", 1)
    with pytest.raises(RegisterExpressionError) as alone:
        phrase(f"a{character}b")
    assert (alone.value.reason, alone.value.concept_id) == (reason, None)


def test_a_word_alone_is_one_quoted_phrase() -> None:
    assert phrase("  crohn’s   disease ") == '"crohn\'s disease"'
    with pytest.raises(RegisterExpressionError) as refused:
        phrase("-")
    assert refused.value.reason == "empty_concept"


def test_a_text_strategy_is_refused() -> None:
    document = TextStrategy(
        version=1, mode="text", query_text="asthma[tiab]", known_articles=[], reused=[]
    )

    assert _refused(document, ["c1"]).reason == "text_strategy"


def test_an_unknown_concept_is_refused() -> None:
    error = _refused(_document(_HEART), ["c1", "gone"])

    assert (error.reason, error.concept_id) == ("unknown_concept", "gone")


@pytest.mark.parametrize(
    ("letter", "fits"),
    # '("' and '")' take 12 encoded characters; "é" takes 6 and "a" takes 1.
    [("a", 6488), ("é", 1081)],
)
def test_above_6500_encoded_characters_is_refused(letter: str, fits: int) -> None:
    def document(length: int) -> BlocksStrategy:
        return _document(_concept("c1", _word(letter * length)))

    assert render_expression(document(fits), ["c1"]).text == f'("{letter * fits}")'
    error = _refused(document(fits + 1), ["c1"])
    assert (error.reason, error.concept_id, error.term_index) == ("too_long", None, None)


def test_a_lone_surrogate_is_refused() -> None:
    error = _refused(_document(_concept("c1", _word("asth\ud800ma"))), ["c1"])

    assert (error.reason, error.concept_id, error.term_index) == ("unsendable", "c1", 0)


@pytest.mark.parametrize("text", ['zz-marker"', "zz-marker\\", "zz-marker\udcff"])
def test_the_error_does_not_hold_the_term(text: str) -> None:
    error = _refused(_document(_concept("c1", _word(text))), ["c1"])

    assert "zz-marker" not in f"{error} {error!r} {error.details} {vars(error)}"
    assert error.__context__ is None
