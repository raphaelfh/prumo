"""The side a record would be shown on. Only this report asks it: the app serves no side."""

from __future__ import annotations

from collections.abc import Sequence

from app.schemas.screening_match import CheckedFinding, MatchCriterion, MatchSide
from app.services.screening_ai_checks import speaks_against


def shown_side(
    side: MatchSide,
    findings: Sequence[CheckedFinding],
    criteria: Sequence[MatchCriterion],
    match: int,
) -> MatchSide:
    """The side the model named, only when the findings and the match agree with it."""
    if 2 * sum(finding.verdict == "unclear" for finding in findings) > len(findings):
        return "unsure"
    against = any(speaks_against(f, c) for f, c in zip(findings, criteria, strict=True))
    if side == "exclude" and against and match < 50:
        return "exclude"
    if side == "include" and not against and not any(f.lost for f in findings) and match >= 50:
        return "include"
    return "unsure"
