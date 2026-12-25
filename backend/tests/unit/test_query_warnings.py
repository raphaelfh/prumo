"""The warnings prumo gives about a PubMed query before PubMed sees it."""

import time

import pytest

from app.services.search.query_warnings import query_warnings

_READMISSION = (
    '("Heart Failure"[mh] OR "heart failure"[tiab] OR "cardiac failure"[tiab] OR '
    '"left ventricular dysfunction"[tiab] OR HFrEF[tiab]) AND ("Patient Readmission"[mh] OR '
    'readmission*[tiab] OR rehospitali*[tiab]) AND ("Machine Learning"[mh] OR '
    '"machine learning"[tiab] OR "prediction model"[tiab] OR "prediction models"[tiab] OR '
    '"risk score"[tiab] OR "deep learning"[tiab])'
)

_CASES: list[tuple[str, list[tuple[str, str | None]]]] = [
    ("hea*[tiab]", [("SHORT_WILDCARD", "hea*")]),
    ("hear*", []),
    ('"heart fa*"[tiab]', []),
    ("organi*ation*", []),
    ('"hea*"[tiab]', [("SHORT_WILDCARD", "hea*")]),
    ("asthma AND hea*[tiab] OR hea*[mh]", [("SHORT_WILDCARD", "hea*")]),
    ("(flu*)", [("SHORT_WILDCARD", "flu*")]),
    ("heart fail*[tiab]", []),
    # Without quotes and without a tag, each word is a term.
    ("asthma hea*", [("SHORT_WILDCARD", "hea*")]),
    ("hea* asthma flu* vaccin* flu*", [("SHORT_WILDCARD", "hea*"), ("SHORT_WILDCARD", "flu*")]),
    ("asthma, hea*; vaccin*", [("SHORT_WILDCARD", "hea*")]),
    ("asthma hea* AND flu[tiab]", [("SHORT_WILDCARD", "hea*")]),
    ('hea* "heart failure"[tiab]', [("SHORT_WILDCARD", "hea*")]),
    ("(asthma hea*) OR x", [("SHORT_WILDCARD", "hea*")]),
    ("asthma *itis", [("SHORT_WILDCARD", "*itis")]),
    ("organi*ation* asthma", []),
    ("breast-fe*", []),
    ("asthma | hea*[tiab]", [("SHORT_WILDCARD", "hea*")]),
    # A tag or quotes make one phrase, read up to its first wildcard.
    ("asthma hea*[tiab]", []),
    ("asthma hea* [tiab]", []),
    ('"asthma hea*"', []),
    ('"colo* ca*"', []),
    ("asthma* hea*[tiab]", []),
    ("x OR hea* attack*[tiab]", [("SHORT_WILDCARD", "hea* attack*")]),
    # Not settled: a tag after a group.
    ("(asthma hea*)[tiab]", []),
    # Only the wildcard: no term.
    ('"heart"*', []),
    ('"hea"*[tiab]', []),
    ("asthma * AND **", []),
    ('"*"', []),
    ('"heart failure[tiab] AND asthma', [("UNBALANCED_QUOTES", None)]),
    ("(asthma[mh] AND x", [("UNBALANCED_BRACKETS", None)]),
    ("asthma)", [("UNBALANCED_BRACKETS", None)]),
    ("asthma[mh", [("UNBALANCED_BRACKETS", None)]),
    ("(asthma[mh)]", [("UNBALANCED_BRACKETS", None)]),
    ('"a (b"[tiab]', []),
    ('"asthma AND children"[tiab]', [("OPERATOR_IN_PHRASE", "asthma AND children")]),
    (
        '"asthma NOT children" OR "a OR b"',
        [
            ("OPERATOR_IN_PHRASE", "asthma NOT children"),
            ("OPERATOR_IN_PHRASE", "a OR b"),
        ],
    ),
    ('"sand and gravel"', []),
    ('"supply and demand"', []),
    (_READMISSION, []),
]


@pytest.mark.parametrize(("query", "expected"), _CASES)
def test_query_warnings(query: str, expected: list[tuple[str, str | None]]) -> None:
    assert [(w.code, w.text) for w in query_warnings(query)] == expected


@pytest.mark.parametrize("char", ["(", "[", '"', "a", "*"])
def test_a_long_query_is_read_at_once(char: str) -> None:
    started = time.monotonic()
    query_warnings(char * 50_000)
    assert time.monotonic() - started < 1.0
