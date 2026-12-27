"""The bounds of the search strategy document, versions 1 and 2."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from app.schemas.search_strategy import StrategyDocument

_ADAPTER: TypeAdapter[Any] = TypeAdapter(StrategyDocument)


def _mesh(**over: Any) -> dict[str, Any]:
    return {"kind": "mesh", "heading": "Heart Failure", "descriptor": "D006333", **over}


def _word(text: str = "sepsis") -> dict[str, Any]:
    return {"kind": "word", "text": text}


def _nearby(text: str = "heart failure") -> dict[str, Any]:
    return {"kind": "nearby", "text": text}


def _concept(*terms: dict[str, Any], **over: Any) -> dict[str, Any]:
    return {"id": "c1", "name": "Population", "terms": list(terms), **over}


def _blocks(**over: Any) -> dict[str, Any]:
    return {
        "version": 1,
        "mode": "blocks",
        "concepts": [],
        "known_articles": [],
        "reused": [],
        **over,
    }


def _text(**over: Any) -> dict[str, Any]:
    return {
        "version": 1,
        "mode": "text",
        "query_text": "sepsis",
        "known_articles": [],
        "reused": [],
        **over,
    }


def _day(ahead: int) -> str:
    return (datetime.now(UTC).date() + timedelta(days=ahead)).isoformat()


def _review(**over: Any) -> dict[str, Any]:
    return {"name": "Ana Souza", "reviewed_on": "2026-01-10", "query_text": "sepsis", **over}


def _reviewed(**over: Any) -> dict[str, Any]:
    return _blocks(version=2, peer_review=_review(**over))


def _with_term(term: dict[str, Any]) -> dict[str, Any]:
    return _blocks(concepts=[_concept(term)])


def _with_concept(**over: Any) -> dict[str, Any]:
    return _blocks(concepts=[_concept(**over)])


def _concepts(count: int) -> dict[str, Any]:
    return _blocks(concepts=[_concept(id=f"c{n}") for n in range(count)])


def _with_limit(name: str, limit: dict[str, Any]) -> dict[str, Any]:
    return _blocks(limits={name: limit})


_LIMITS: dict[str, dict[str, Any]] = {
    "dates": {"from_date": "2010-01-01", "reason": "why"},
    "languages": {"languages": ["english"], "reason": "why"},
    "types": {"types": ["Review"], "reason": "why"},
    "humans": {"reason": "why"},
}


def _dates(**over: Any) -> dict[str, Any]:
    return _with_limit("dates", {"reason": "why", **over})


def _languages(*names: str) -> dict[str, Any]:
    return _with_limit("languages", {"languages": list(names), "reason": "why"})


def _types(*names: str) -> dict[str, Any]:
    return _with_limit("types", {"types": list(names), "reason": "why"})


def _known(*articles: tuple[str, str]) -> dict[str, Any]:
    return _blocks(known_articles=[{"kind": kind, "value": value} for kind, value in articles])


def _reused(**over: Any) -> dict[str, Any]:
    return {"kind": "filter", "note": "a note", "reference": "a reference", **over}


_ALL_LANGUAGES = (
    "english",
    "portuguese",
    "spanish",
    "french",
    "german",
    "italian",
    "chinese",
    "japanese",
    "korean",
    "russian",
    "polish",
    "turkish",
)
_ALL_TYPES = (
    "Randomized Controlled Trial",
    "Controlled Clinical Trial",
    "Clinical Trial",
    "Multicenter Study",
    "Comparative Study",
    "Observational Study",
    "Validation Study",
    "Systematic Review",
    "Meta-Analysis",
    "Review",
    "Case Reports",
    "Guideline",
)


_ACCEPTED: dict[str, dict[str, Any]] = {
    "empty blocks": _blocks(),
    "text": _text(),
    "text with a limits note": _text(limits_note="none"),
    "text of 50000": _text(query_text="a" * 50_000),
    "mesh": _with_term(_mesh()),
    "descriptor of 9 digits": _with_term(_mesh(descriptor="D123456789")),
    "term of 200": _with_term(_word("a" * 200)),
    "term of 200 after collapsing": _with_term(_word("a" * 100 + "     " + "b" * 99)),
    "term of one digit": _with_term(_word("5")),
    "nearby of two words": _with_term(_nearby("type 2")),
    "concept without terms": _with_concept(),
    "100 terms": _with_concept(terms=[_word()] * 100),
    "10 concepts": _concepts(10),
    "concept id of 36": _with_concept(id="a" * 36),
    "concept with an element": _with_concept(element="population"),
    "date from": _dates(from_date="2010-01-01"),
    "date to": _dates(to_date="2010-01-01"),
    "dates of one day": _dates(from_date="2010-01-01", to_date="2010-01-01"),
    "12 languages": _languages(*_ALL_LANGUAGES),
    "12 types": _types(*_ALL_TYPES),
    "humans": _with_limit("humans", {"reason": "why"}),
    "reason of 300": _with_limit("humans", {"reason": "a" * 300}),
    "pmid": _known(("pmid", "1")),
    "pmid of 9 digits": _known(("pmid", "123456789")),
    "doi": _known(("doi", "10.1000/abc(1)")),
    "doi suffix of 200": _known(("doi", "10.1000/" + "a" * 200)),
    "the same value as pmid and doi": _known(("pmid", "1"), ("doi", "10.1000/1")),
    "20 known articles": _known(*[("pmid", str(n)) for n in range(1, 21)]),
    "10 reused": _blocks(reused=[_reused()] * 10),
    "reused strategy": _text(reused=[_reused(kind="strategy")]),
    "dates from 1800": _dates(from_date="1800-01-01"),
    "dates to 3000": _dates(to_date="3000-12-31"),
}

_REFUSED: dict[str, dict[str, Any]] = {
    "version 2": _blocks(version=2),
    "no version": {k: v for k, v in _blocks().items() if k != "version"},
    "unknown mode": _blocks(mode="other"),
    "unknown key": _blocks(extra=1),
    "unknown key in a term": _with_term({**_word(), "extra": 1}),
    "unknown key in a concept": _with_concept(extra=1),
    "unknown key in limits": _blocks(limits={"extra": {}}),
    "text mode with concepts": _text(concepts=[]),
    "text mode without a text": _text(query_text="  "),
    "text of 50001": _text(query_text="a" * 50_001),
    "limits note of 2001": _text(limits_note="a" * 2_001),
    "descriptor of 5 digits": _with_term(_mesh(descriptor="D12345")),
    "descriptor of 10 digits": _with_term(_mesh(descriptor="D1234567890")),
    "descriptor of another kind": _with_term(_mesh(descriptor="Q006333")),
    "empty heading": _with_term(_mesh(heading="  ")),
    "heading of 201": _with_term(_mesh(heading="a" * 201)),
    "heading with a quote": _with_term(_mesh(heading='a"b')),
    "empty term": _with_term(_word("")),
    "term of 201": _with_term(_word("a" * 201)),
    "term of signs": _with_term(_word("- *")),
    "term with a quote": _with_term(_word('a"b')),
    "term with an opening bracket": _with_term(_word("a[b")),
    "term with a closing bracket": _with_term(_word("a]b")),
    "term with a line break": _with_term(_word("a\nb")),
    "term with a tab": _with_term(_word("a\tb")),
    "nearby of one word": _with_term(_nearby("heart")),
    "nearby of a word and a sign": _with_term(_nearby("heart -")),
    "nearby with a wildcard": _with_term(_nearby("heart fail*")),
    "101 terms": _with_concept(terms=[_word()] * 101),
    "11 concepts": _concepts(11),
    "repeated concept ids": _blocks(concepts=[_concept(), _concept()]),
    "empty concept id": _with_concept(id=""),
    "concept id of 37": _with_concept(id="a" * 37),
    "concept id in upper case": _with_concept(id="C1"),
    "empty concept name": _with_concept(name=" "),
    "concept name of 201": _with_concept(name="a" * 201),
    "unknown element": _with_concept(element="other"),
    "no dates": _dates(),
    "dates out of order": _dates(from_date="2011-01-01", to_date="2010-01-01"),
    "from before 1800": _dates(from_date="1799-12-31"),
    "from after 3000": _dates(from_date="3001-01-01"),
    "to before 1800": _dates(to_date="1799-12-31"),
    "to after 3000": _dates(to_date="3001-01-01"),
    "no language": _languages(),
    "unknown language": _languages("latin"),
    "a language twice": _languages("english", "english"),
    "13 languages": _languages(*_ALL_LANGUAGES, "english"),
    "no type": _types(),
    "unknown type": _types("Letter"),
    "a type twice": _types("Review", "Review"),
    "13 types": _types(*_ALL_TYPES, "Review"),
    **{
        f"{name} without a reason": _with_limit(
            name, {k: v for k, v in limit.items() if k != "reason"}
        )
        for name, limit in _LIMITS.items()
    },
    **{
        f"{name} with a blank reason": _with_limit(name, {**limit, "reason": "   "})
        for name, limit in _LIMITS.items()
    },
    "reason of 301": _with_limit("humans", {"reason": "a" * 301}),
    "reason with a line break": _with_limit("humans", {"reason": "a\nb"}),
    "reason ending in a line break": _with_limit("humans", {"reason": "a\n"}),
    "reason with a line separator": _with_limit("humans", {"reason": "a\u2028b"}),
    "pmid starting with 0": _known(("pmid", "01")),
    "pmid of 10 digits": _known(("pmid", "1234567890")),
    "pmid of other digits": _known(("pmid", "1\u0662")),
    "doi without a prefix": _known(("doi", "abc")),
    "doi suffix of 201": _known(("doi", "10.1000/" + "a" * 201)),
    "doi suffix that grows past 200 in lower case": _known(("doi", "10.1000/" + "\u0130" * 101)),
    "doi with a space": _known(("doi", "10.1000/a b")),
    "doi with a quote": _known(("doi", '10.1000/a"b')),
    "doi with a bracket": _known(("doi", "10.1000/a[b")),
    "doi with a control character": _known(("doi", "10.1000/a\x01b")),
    "a pmid twice": _known(("pmid", "1"), ("pmid", "1")),
    "a doi twice in another case": _known(("doi", "10.1000/A"), ("doi", "10.1000/a")),
    "21 known articles": _known(*[("pmid", str(n)) for n in range(1, 22)]),
    "11 reused": _blocks(reused=[_reused()] * 11),
    "unknown kind of reused": _blocks(reused=[_reused(kind="other")]),
    "reused with a blank note": _blocks(reused=[_reused(note=" ")]),
    "reused with a blank reference": _blocks(reused=[_reused(reference=" ")]),
}


@pytest.mark.parametrize("document", _ACCEPTED.values(), ids=_ACCEPTED.keys())
def test_accepted(document: dict[str, Any]) -> None:
    _ADAPTER.validate_python(document)


@pytest.mark.parametrize("document", _REFUSED.values(), ids=_REFUSED.keys())
def test_refused(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python(document)


_BAD = "ab\x00cd ef"
_NUL: dict[str, dict[str, Any]] = {
    "mesh heading": _with_term(_mesh(heading=_BAD)),
    "word": _with_term(_word(_BAD)),
    "nearby": _with_term(_nearby(_BAD)),
    "concept name": _with_concept(name=_BAD),
    **{
        f"{name} reason": _with_limit(name, {**limit, "reason": _BAD})
        for name, limit in _LIMITS.items()
    },
    "doi": _known(("doi", "10.1000/ab\x00cd")),
    "reused note": _blocks(reused=[_reused(note=_BAD)]),
    "reused reference": _blocks(reused=[_reused(reference=_BAD)]),
    "query text": _text(query_text=_BAD),
    "limits note": _text(limits_note=_BAD),
}


@pytest.mark.parametrize("document", _NUL.values(), ids=_NUL.keys())
def test_no_text_takes_a_nul(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python(document)


def test_a_doi_is_stored_lower_case() -> None:
    document = _ADAPTER.validate_python(_known(("doi", "10.1000/ABC")))

    assert document.known_articles[0].value == "10.1000/abc"


def test_a_doi_that_grows_in_lower_case_is_read_back_as_stored() -> None:
    saved = _ADAPTER.validate_python(_known(("doi", "10.1000/" + "\u0130" * 100)))

    assert saved.known_articles[0].value == "10.1000/" + "i\u0307" * 100
    assert _ADAPTER.validate_python(saved.model_dump(mode="json")) == saved


def test_spaces_of_a_term_and_a_reason_are_trimmed() -> None:
    document = _ADAPTER.validate_python(
        _blocks(
            concepts=[
                _concept(_word("  heart \u00a0  failure "), _mesh(heading=" Heart  Failure "))
            ],
            limits={"humans": {"reason": "  why  "}},
        )
    )

    assert document.concepts[0].terms[0].text == "heart failure"
    assert document.concepts[0].terms[1].heading == "Heart Failure"
    assert document.concepts[0].terms[1].narrower is True
    assert document.limits.humans.reason == "why"


@pytest.mark.parametrize(
    "document",
    [
        _with_term(_word('zz-marker"')),
        _with_term(_nearby("zz-marker")),
        _with_term(_mesh(heading="zz-marker]")),
        _with_term(_mesh(descriptor="zz-marker")),
        _with_concept(id="zz-marker!"),
        _with_limit("humans", {"reason": "zz-marker\n"}),
        _languages("zz-marker"),
        _known(("pmid", "zz-marker")),
        _known(("doi", "zz-marker")),
        _text(query_text="zz-marker\x00"),
        _with_concept(name="zz-marker\x00"),
        _with_term({"kind": "zz-marker", "text": "sepsis"}),
        _blocks(mode="zz-marker"),
        _reviewed(name="zz-marker\nx"),
        _reviewed(name="zz-marker" + "a" * 200),
        _reviewed(note="zz-marker" + "a" * 1_000),
        _reviewed(query_text="zz-marker\x00"),
        _reviewed(reviewed_on="zz-marker"),
        _reviewed(extra="zz-marker"),
        _blocks(peer_review=_review(name="zz-marker")),
    ],
)
def test_no_message_repeats_the_text(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError) as refused:
        _ADAPTER.validate_python(document)

    assert not [error for error in refused.value.errors() if "zz-marker" in error["msg"]]


@pytest.mark.parametrize(
    "document",
    [
        _dates(from_date="1234-05-06"),
        _dates(to_date="4321-05-06"),
    ],
    ids=["from", "to"],
)
def test_a_refused_year_is_not_repeated(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError) as refused:
        _ADAPTER.validate_python(document)

    message = refused.value.errors()[0]["msg"]
    assert "1800 to 3000" in message
    assert "1234" not in message and "4321" not in message


_DUMPED_TODAY = {
    "blocks": (
        _with_term(_word()),
        {"version", "mode", "concepts", "limits", "known_articles", "reused"},
    ),
    "text": (
        _text(),
        {"version", "mode", "query_text", "limits_note", "known_articles", "reused"},
    ),
}


@pytest.mark.parametrize(("raw", "keys"), _DUMPED_TODAY.values(), ids=_DUMPED_TODAY.keys())
def test_a_version_1_document_is_dumped_as_before(raw: dict[str, Any], keys: set[str]) -> None:
    """The image before this one forbids unknown keys, and reads what this one saves."""
    saved = _ADAPTER.validate_python(raw)

    assert set(saved.model_dump(mode="json")) == keys
    assert set(json.loads(saved.model_dump_json())) == keys


@pytest.mark.parametrize("raw", [_blocks(), _text()], ids=["blocks", "text"])
def test_peer_review_makes_version_2(raw: dict[str, Any]) -> None:
    review = _review(name="  Ana Souza  ", note="Checked the headings.\nAgreed.")

    saved = _ADAPTER.validate_python({**raw, "version": 2, "peer_review": review})

    assert saved.version == 2
    assert saved.model_dump(mode="json")["peer_review"] == {**review, "name": "Ana Souza"}
    assert _ADAPTER.validate_python(saved.model_dump(mode="json")) == saved
    for wrong in ({**raw, "peer_review": review}, {**raw, "version": 2}):
        with pytest.raises(ValidationError, match="version"):
            _ADAPTER.validate_python(wrong)


@pytest.mark.parametrize(
    "over",
    [
        {"name": "a" * 200},
        {"note": "a" * 1_000},
        {"note": None},
        {"reviewed_on": _day(1)},
    ],
    ids=["name-200", "note-1000", "no-note", "tomorrow"],
)
def test_a_review_at_its_bounds(over: dict[str, Any]) -> None:
    _ADAPTER.validate_python(_reviewed(**over))


@pytest.mark.parametrize(
    "over",
    [
        {"name": "Ana\nSouza"},
        {"name": "  "},
        {"name": "a" * 201},
        {"name": _BAD},
        {"note": "a" * 1_001},
        {"note": _BAD},
        {"reviewed_on": _day(3)},
        {"query_text": "  "},
        {"extra": 1},
    ],
    ids=[
        "two-lines",
        "blank-name",
        "name-201",
        "name-nul",
        "note-1001",
        "note-nul",
        "three-days-ahead",
        "blank-query",
        "unknown-key",
    ],
)
def test_a_review_past_its_bounds_is_refused(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python(_reviewed(**over))


def test_the_bounds_of_the_reviewers_name_are_published() -> None:
    name = _ADAPTER.json_schema()["$defs"]["PeerReview"]["properties"]["name"]

    assert (name["type"], name["minLength"], name["maxLength"]) == ("string", 1, 200)
