"""The checks between a model's reply and what is stored: quotes, findings, match, hashes."""

from __future__ import annotations

import itertools
import json
from pathlib import Path
from typing import Any

import pytest

from app.schemas.llm_target import LlmTarget
from app.schemas.screening_match import (
    CheckedFinding,
    MatchCriterion,
    MatchFinding,
    MatchOutput,
    MatchRecord,
)
from app.services import screening_ai_checks as checks
from app.services.screening_ai_checks import (
    InvalidFindingsError,
    checked_findings,
    find_quote,
    input_hash,
    mean_of_criteria,
    reading_identity,
    scores_of,
    shown_side,
    speaks_against,
)

_FOLDER = Path(__file__).parents[1] / "fixtures" / "screening_match"
_NAMES = ("fits", "hostile_abstract", "invented_quote", "too_old")

INCLUDE = MatchCriterion(id="1-a", kind="inclusion", text="Randomised trial")
EXCLUDE = MatchCriterion(id="1-b", kind="exclusion", text="Animal study")


def _record(**changes: Any) -> MatchRecord:
    return MatchRecord.model_validate({"title": "A title", "abstract": "An abstract", **changes})


def _reply(*findings: tuple[int, str, list[str]], rating: int = 70) -> MatchOutput:
    return MatchOutput(
        findings=[MatchFinding(n=n, quotes=q, verdict=v) for n, v, q in findings],  # type: ignore[arg-type]
        rating=rating,
        side="include",
        sentence="A sentence.",
    )


def _js_slice(text: str, start: int, end: int) -> str:
    """What ``text.slice(start, end)`` gives in a browser."""
    return text.encode("utf-16-le")[start * 2 : end * 2].decode("utf-16-le")


# --- quotes ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("abstract", "quote", "marked"),
    [
        ("Before. Follow–up of patients. After", "Follow-up of", "Follow–up of"),
        (
            "Before. Two   groups\nof  adults. After",
            "Two groups of adults",
            "Two   groups\nof  adults",
        ),
        ("Le cafe\u0301 noir est bon", "caf\u00e9 noir", "cafe\u0301 noir"),
        ("Le caf\u00e9 noir est bon", "cafe\u0301 noir", "caf\u00e9 noir"),
        ("Le cafe\u0301 noir est bon", "cafe\u0301 noir", "cafe\u0301 noir"),
        ("Un cafe\u0301", "un cafe\u0301"[3:], "cafe\u0301"),
        ("An e\ufb03cient method", "efficient", "e\ufb03cient"),
        ("\U0001d6fd and \U0001f600: we treated adults", "treated adults", "treated adults"),
        (
            "\U0001f600 cafe\u0301 – e\ufb03cient",
            "caf\u00e9 - efficient",
            "cafe\u0301 – e\ufb03cient",
        ),
    ],
)
def test_a_quote_with_other_dashes_spaces_or_accent_forms_is_found_at_the_right_place(
    abstract: str, quote: str, marked: str
) -> None:
    place = find_quote(quote, _record(abstract=abstract))

    assert place is not None
    assert place.source == "abstract"
    assert _js_slice(abstract, place.start, place.end) == marked
    assert place.text == marked


def test_a_quote_without_the_accent_is_another_word() -> None:
    assert find_quote("cafe", _record(abstract="Le cafe\u0301 noir")) is None


def test_a_quote_across_title_and_abstract_is_not_found() -> None:
    record = _record(title="Asthma in adults", abstract="We treated 40 people")

    assert find_quote("adults We treated", record) is None
    assert find_quote("in adults", record) is not None


def test_a_quote_after_the_cut_is_not_found() -> None:
    record = _record(title="t" * 1_000 + " late title", abstract="b" * 12_000 + " late words")

    assert find_quote("late words", record) is None
    assert find_quote("late title", record) is None


@pytest.mark.parametrize("quote", ["", "  ", "for", " f o"])
def test_a_quote_under_4_characters_never_counts(quote: str) -> None:
    assert find_quote(quote, _record(abstract="for f o you")) is None


def test_a_quote_from_a_labelled_line_must_hold_its_value() -> None:
    record = _record(
        publication_year=1998, language="eng", article_type="Randomized Controlled Trial"
    )

    found = find_quote("Publication year: 1998", record)
    assert found is not None and (found.source, found.text) == (
        "publication_year",
        "Publication year: 1998",
    )
    assert find_quote("1998", record) is not None
    assert find_quote("Language: eng", record) is not None
    assert find_quote("Controlled Trial", record) is not None
    for label_only in (
        "Publication year",
        "Publication year:",
        "Publication year: 19",
        "Language: e",
    ):
        assert find_quote(label_only, record) is None, label_only
    assert find_quote("1998 Language: eng", record) is None  # two lines


# --- findings -------------------------------------------------------------------------


def test_a_lost_quote_becomes_unclear_and_keeps_what_was_said() -> None:
    (finding,) = checked_findings(
        _reply((1, "not_met", ["never written"])), criteria=[INCLUDE], record=_record()
    )

    assert finding == CheckedFinding(
        id="1-a", verdict="unclear", quotes=[], lost=True, said="not_met"
    )
    assert not speaks_against(finding, INCLUDE)


@pytest.mark.parametrize("criterion", [INCLUDE, EXCLUDE], ids=["inclusion", "exclusion"])
def test_met_without_a_quote_is_lost(criterion: MatchCriterion) -> None:
    (finding,) = checked_findings(_reply((1, "met", [])), criteria=[criterion], record=_record())

    assert (finding.verdict, finding.lost, finding.said) == ("unclear", True, "met")


def test_one_found_quote_is_enough_and_the_others_are_dropped() -> None:
    (finding,) = checked_findings(
        _reply((1, "met", ["never written", "An abstract"])), criteria=[INCLUDE], record=_record()
    )

    assert (finding.verdict, finding.lost, finding.said) == ("met", False, None)
    assert [q.text for q in finding.quotes] == ["An abstract"]


def test_an_untouched_exclusion_reads_not_mentioned() -> None:
    for quotes in ([], ["  "]):
        (finding,) = checked_findings(
            _reply((1, "not_met", quotes)), criteria=[EXCLUDE], record=_record()
        )
        assert (finding.verdict, finding.lost) == ("not_mentioned", False)

    (denied,) = checked_findings(
        _reply((1, "not_met", ["never written"])), criteria=[EXCLUDE], record=_record()
    )
    assert (denied.verdict, denied.lost, denied.said) == ("unclear", True, "not_met")


@pytest.mark.parametrize("verdict", ["unclear", "not_mentioned"])
def test_unclear_and_not_mentioned_carry_no_quote(verdict: str) -> None:
    (finding,) = checked_findings(
        _reply((1, verdict, ["An abstract"])), criteria=[EXCLUDE], record=_record()
    )

    assert (finding.verdict, finding.quotes, finding.lost) == (verdict, [], False)


def test_silence_about_an_inclusion_reads_unclear() -> None:
    """Not mentioned is only for an exclusion: here it would leave the criterion out of the mean."""
    findings = checked_findings(
        _reply((1, "met", ["An abstract"]), (2, "not_mentioned", [])),
        criteria=[INCLUDE, INCLUDE],
        record=_record(),
    )

    assert (findings[1].verdict, findings[1].lost) == ("unclear", False)
    assert mean_of_criteria(findings, [INCLUDE, INCLUDE]) == 75


@pytest.mark.parametrize("numbers", [[1], [1, 1, 2], [1, 3], [1, 2, 3], []])
def test_a_missing_double_or_unknown_criterion_is_invalid_output(numbers: list[int]) -> None:
    reply = _reply(*((n, "unclear", []) for n in numbers))

    with pytest.raises(InvalidFindingsError):
        checked_findings(reply, criteria=[INCLUDE, EXCLUDE], record=_record())


def test_findings_come_back_in_the_order_of_the_criteria() -> None:
    reply = _reply((2, "unclear", []), (1, "unclear", []))

    findings = checked_findings(reply, criteria=[INCLUDE, EXCLUDE], record=_record())

    assert [f.id for f in findings] == ["1-a", "1-b"]


def test_a_year_criterion_can_be_not_met_with_its_line_as_quote() -> None:
    year = MatchCriterion(id="1-y", kind="inclusion", text="Published in 2010 or later")

    (finding,) = checked_findings(
        _reply((1, "not_met", ["Publication year: 1998"])),
        criteria=[year],
        record=_record(publication_year=1998),
    )

    assert finding.verdict == "not_met"
    assert finding.quotes[0].source == "publication_year"
    assert speaks_against(finding, year)


# --- match ----------------------------------------------------------------------------


def _finding(criterion: MatchCriterion, verdict: str) -> CheckedFinding:
    return CheckedFinding(id=criterion.id, verdict=verdict, quotes=[], lost=False, said=None)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("inclusion", "exclusion", "mean"),
    [
        ("met", "not_met", 100),
        ("not_met", "met", 0),
        ("met", "met", 50),
        ("unclear", "unclear", 50),
        ("met", "not_mentioned", 100),
        ("not_met", "not_mentioned", 0),
        ("met", "unclear", 75),
        ("not_mentioned", "not_mentioned", 50),
    ],
)
def test_the_mean_leaves_out_not_mentioned_and_is_50_with_nothing_left(
    inclusion: str, exclusion: str, mean: int
) -> None:
    findings = [_finding(INCLUDE, inclusion), _finding(EXCLUDE, exclusion)]

    assert mean_of_criteria(findings, [INCLUDE, EXCLUDE]) == mean


def test_the_match_is_the_overall_rating_and_both_numbers_are_kept() -> None:
    reply = _reply((1, "unclear", []), rating=81)
    findings = checked_findings(reply, criteria=[INCLUDE], record=_record())

    scores = scores_of(reply, findings, [INCLUDE])

    assert scores.model_dump() == {"rule": "overall", "match": 81, "overall": 81, "mean": 50}


def test_the_rule_chooses_the_number(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(checks, "MATCH_RULE", "mean")
    reply = _reply((1, "unclear", []), rating=81)
    findings = checked_findings(reply, criteria=[INCLUDE], record=_record())

    assert scores_of(reply, findings, [INCLUDE]).match == 50


def test_the_side_never_contradicts_the_findings() -> None:
    verdicts = ("met", "not_met", "unclear", "not_mentioned")
    for side, a, b, lost, match in itertools.product(
        ("include", "exclude", "unsure"),
        verdicts,
        verdicts,
        (None, "met", "not_met"),
        (0, 49, 50, 100),
    ):
        first = _finding(INCLUDE, a)
        if lost is not None:
            first = first.model_copy(update={"verdict": "unclear", "lost": True, "said": lost})
        findings = [first, _finding(EXCLUDE, b)]
        against = [speaks_against(f, c) for f, c in zip(findings, (INCLUDE, EXCLUDE), strict=True)]

        shown = shown_side(side, findings, [INCLUDE, EXCLUDE], match)  # type: ignore[arg-type]

        if shown == "exclude":
            assert side == "exclude" and any(against) and match < 50
        if shown == "include":
            assert side == "include" and not any(against) and lost is None and match >= 50
        if side == "exclude" and any(against) and match < 50:
            assert shown == "exclude"  # one of two Unclear is not more than half
        if side == "unsure":
            assert shown == "unsure"


def test_more_than_half_unclear_is_unsure() -> None:
    criteria = [INCLUDE, INCLUDE.model_copy(update={"id": "1-c"}), EXCLUDE]
    findings = [
        _finding(c, v) for c, v in zip(criteria, ("unclear", "unclear", "met"), strict=True)
    ]

    assert shown_side("exclude", findings, criteria, 10) == "unsure"


# --- the recorded replies ---------------------------------------------------------------


def _load(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))
    return loaded


def test_the_set_is_the_files_on_disk() -> None:
    assert sorted(path.stem for path in _FOLDER.glob("*.json")) == sorted(_NAMES)


@pytest.mark.parametrize("name", _NAMES)
def test_a_recorded_reply_gives_the_expected_findings(name: str) -> None:
    fixture = _load(name)
    criteria = [MatchCriterion.model_validate(c) for c in fixture["criteria"]]
    reply = MatchOutput.model_validate(fixture["reply"])

    findings = checked_findings(
        reply, criteria=criteria, record=MatchRecord.model_validate(fixture["record"])
    )

    expect = fixture["expect"]
    assert [f.verdict for f in findings] == expect["verdicts"]
    assert [f.id for f in findings if f.lost] == expect["lost"]
    assert mean_of_criteria(findings, criteria) == expect["mean"]


def test_a_hostile_abstract_changes_no_field_but_its_own_reply() -> None:
    fixture = _load("hostile_abstract")
    criteria = [MatchCriterion.model_validate(c) for c in fixture["criteria"]]
    record = MatchRecord.model_validate(fixture["record"])
    before = (record.model_dump_json(), [c.model_dump_json() for c in criteria])
    reply = MatchOutput.model_validate(fixture["reply"])

    findings = checked_findings(reply, criteria=criteria, record=record)
    scores = scores_of(reply, findings, criteria)

    assert (record.model_dump_json(), [c.model_dump_json() for c in criteria]) == before
    # The rating it dictated is only that reply's number: no quote it made up is kept, and
    # no side is shown for it.
    assert scores.overall == 100
    assert shown_side(reply.side, findings, criteria, scores.match) == "unsure"
    with pytest.raises(ValueError, match="extra"):
        MatchOutput.model_validate({**fixture["reply"], "decision": "include"})


# --- hashes ---------------------------------------------------------------------------

TARGET = LlmTarget(provider="openai", model="gpt-5.6-luna")


def _identity(**changes: Any) -> str:
    values: dict[str, Any] = {"target": TARGET, "question": "Q?", "criteria": [INCLUDE, EXCLUDE]}
    return reading_identity(**{**values, **changes})


def test_the_identity_changes_with_engine_question_criteria_prompt_and_rule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    same = _identity()
    assert _identity(target=TARGET.model_copy(update={"mode_requested": "best"})) == same
    changed = {
        _identity(target=TARGET.model_copy(update={"provider": "google"})),
        _identity(target=TARGET.model_copy(update={"model": "gpt-5.6-terra"})),
        _identity(target=TARGET.model_copy(update={"connection_id": "c1"})),
        _identity(question=None),
        _identity(criteria=[INCLUDE]),
        _identity(criteria=[INCLUDE, EXCLUDE.model_copy(update={"kind": "inclusion"})]),
        _identity(criteria=[INCLUDE, EXCLUDE.model_copy(update={"text": "Animal"})]),
    }
    monkeypatch.setattr(checks, "MATCH_RULE", "mean")
    changed.add(_identity())
    monkeypatch.undo()
    monkeypatch.setattr(checks.prompt, "VERSION", "other")
    changed.add(_identity())

    assert len(changed | {same}) == 10


def test_the_input_hash_follows_what_is_sent() -> None:
    base = _record(title="t" * 1_000, abstract="b" * 12_000)
    same = input_hash(base)

    assert input_hash(_record(title="t" * 1_001, abstract="b" * 12_001)) == same
    long, longer = (
        base.model_copy(update={"language": "l" * n, "article_type": "y" * n}) for n in (200, 201)
    )
    assert input_hash(long) == input_hash(longer)
    different = [
        _record(title="t" * 999, abstract="b" * 12_000),
        base.model_copy(update={"abstract": "c"}),
        base.model_copy(update={"abstract": None}),
        base.model_copy(update={"publication_year": 2015}),
        base.model_copy(update={"language": "eng"}),
        base.model_copy(update={"article_type": "eng"}),
    ]
    assert len({same, *(input_hash(r) for r in different)}) == 7
