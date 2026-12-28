"""The side of the comparison report: the model's own, only when its findings agree."""

from __future__ import annotations

import itertools

from screening_match_eval.side import shown_side

from app.schemas.screening_match import CheckedFinding, MatchCriterion
from app.services.screening_ai_checks import speaks_against

INCLUDE = MatchCriterion(id="1-a", kind="inclusion", text="Randomised trial")
EXCLUDE = MatchCriterion(id="1-b", kind="exclusion", text="Animal study")


def _finding(criterion: MatchCriterion, verdict: str) -> CheckedFinding:
    return CheckedFinding(id=criterion.id, verdict=verdict, quotes=[], lost=False, said=None)  # type: ignore[arg-type]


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


def test_a_high_rating_with_a_lost_quote_shows_no_side() -> None:
    lost = _finding(INCLUDE, "unclear").model_copy(update={"lost": True, "said": "met"})

    assert (
        shown_side("include", [lost, _finding(EXCLUDE, "not_mentioned")], [INCLUDE, EXCLUDE], 100)
        == "unsure"
    )
