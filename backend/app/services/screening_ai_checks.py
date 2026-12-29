"""The checks between the model's reply and what is stored. Pure: no database, no model.

A quote counts only when it stands in the text that was sent. The match and the side are
formed here, by code, from the checked findings. Two hashes say what a reading was made
from: ``reading_identity`` for the engine and the criteria, ``input_hash`` for the record.
"""

from __future__ import annotations

import hashlib
import json
import unicodedata
from collections.abc import Sequence
from functools import lru_cache

from app.domain.evidence_block_refs import normalize_text
from app.llm.prompts import screening_match as prompt
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_match import (
    CheckedFinding,
    FindingVerdict,
    FoundQuote,
    MatchCriterion,
    MatchFinding,
    MatchOutput,
    MatchRecord,
    MatchRule,
    MatchScores,
    MatchSide,
)

#: Which number is the match: the model's overall rating, or the mean of the criteria. Part
#: of the identity. Only the comparison (``backend/scripts/screening_match_eval``) changes it.
MATCH_RULE: MatchRule = "overall"

MIN_QUOTE_CHARS = 4


class InvalidFindingsError(Exception):
    """The reply does not hold every criterion exactly once: a failed reading, not a low match."""


# --- quotes ---------------------------------------------------------------------------


@lru_cache(maxsize=4096)
def _fold_piece(piece: str) -> str:
    return normalize_text(piece)


@lru_cache(maxsize=16)
def _folded(text: str) -> tuple[str, tuple[tuple[int, int], ...]]:
    """``text`` folded, and for each folded character the span of ``text`` it came from.

    The text is folded letter by letter, each with the accents that follow it, so a separate
    accent and a joined one read the same and every place is still known.
    """
    folded: list[str] = []
    spans: list[tuple[int, int]] = []
    at = 0
    while at < len(text):
        end = at + 1
        if text[at].isspace():
            while end < len(text) and text[end].isspace():
                end += 1
            piece = " "
        else:
            while end < len(text) and unicodedata.category(text[end]).startswith("M"):
                end += 1
            piece = _fold_piece(text[at:end])
        folded.extend(piece)
        spans.extend([(at, end)] * len(piece))
        at = end
    return "".join(folded), tuple(spans)


def _utf16(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def find_quote(quote: str, record: MatchRecord) -> FoundQuote | None:
    """Where ``quote`` stands in one part of ``record`` as sent, or ``None``.

    The title, the abstract and each labelled line are looked at one by one, never across
    two. From a line the quote must hold the value, not only the label.
    """
    needle = _folded(quote)[0].strip()
    if len(needle) < MIN_QUOTE_CHARS:
        return None
    for part in sorted(prompt.sent_parts(record), key=lambda p: p.source not in _TEXTS):
        label = "" if part.source in _TEXTS else part.label
        text = label + part.value
        folded, spans = _folded(text)
        at = folded.find(needle)
        while at >= 0:
            start, end = spans[at][0], spans[at + len(needle) - 1][1]
            if not label or _holds_value(text, len(label), start, end):
                return FoundQuote(
                    source=part.source,
                    start=_utf16(text[:start]),
                    end=_utf16(text[:end]),
                    text=text[start:end],
                )
            at = folded.find(needle, at + 1)
    return None


_TEXTS = ("title", "abstract")


def _holds_value(line: str, value_at: int, start: int, end: int) -> bool:
    """All of the value, or a part of it that would count as a quote by itself."""
    if not line[end:].strip() and start <= value_at:
        return True
    return len(_folded(line[max(start, value_at) : end])[0].strip()) >= MIN_QUOTE_CHARS


# --- findings -------------------------------------------------------------------------


def checked_findings(
    output: MatchOutput, *, criteria: Sequence[MatchCriterion], record: MatchRecord
) -> list[CheckedFinding]:
    """One finding for each criterion, in the order of ``criteria``, with its quotes checked."""
    by_number = {finding.n: finding for finding in output.findings}
    numbers = range(1, len(criteria) + 1)
    if len(output.findings) != len(criteria) or set(by_number) != set(numbers):
        raise InvalidFindingsError
    return [
        _checked(by_number[n], criterion, record)
        for n, criterion in zip(numbers, criteria, strict=True)
    ]


def _checked(
    finding: MatchFinding, criterion: MatchCriterion, record: MatchRecord
) -> CheckedFinding:
    def result(
        verdict: FindingVerdict, quotes: Sequence[FoundQuote] = (), *, lost: bool = False
    ) -> CheckedFinding:
        said = finding.verdict if lost else None
        return CheckedFinding(
            id=criterion.id, verdict=verdict, quotes=list(quotes), lost=lost, said=said
        )

    if finding.verdict == "not_mentioned" and criterion.kind == "inclusion":
        return result("unclear")  # silence about an inclusion: it stays in the mean, as half
    if finding.verdict in ("unclear", "not_mentioned"):
        return result(finding.verdict)
    given = [quote for quote in finding.quotes if quote.strip()]
    if not given and criterion.kind == "exclusion" and finding.verdict == "not_met":
        return result("not_mentioned")
    found = [place for quote in given if (place := find_quote(quote, record)) is not None]
    return result(finding.verdict, found) if found else result("unclear", lost=True)


def speaks_against(finding: CheckedFinding, criterion: MatchCriterion) -> bool:
    """Not met on an inclusion criterion, or Met on an exclusion one."""
    return finding.verdict == ("not_met" if criterion.kind == "inclusion" else "met")


# --- match and side -------------------------------------------------------------------


def mean_of_criteria(findings: Sequence[CheckedFinding], criteria: Sequence[MatchCriterion]) -> int:
    """0 to 100: 1 for a criterion that speaks for the record, 0 against, 0.5 Unclear."""
    points = [
        0.5 if finding.verdict == "unclear" else 0.0 if speaks_against(finding, criterion) else 1.0
        for finding, criterion in zip(findings, criteria, strict=True)
        if finding.verdict != "not_mentioned"
    ]
    return int(100 * sum(points) / len(points) + 0.5) if points else 50


def scores_of(
    output: MatchOutput, findings: Sequence[CheckedFinding], criteria: Sequence[MatchCriterion]
) -> MatchScores:
    mean = mean_of_criteria(findings, criteria)
    match = output.rating if MATCH_RULE == "overall" else mean
    return MatchScores(rule=MATCH_RULE, match=match, overall=output.rating, mean=mean)


def supported_side(
    side: MatchSide, findings: Sequence[CheckedFinding], criteria: Sequence[MatchCriterion]
) -> MatchSide:
    """The side the model named, only when its findings agree with it. It knows no match."""
    if 2 * sum(finding.verdict == "unclear" for finding in findings) > len(findings):
        return "unsure"
    against = any(speaks_against(f, c) for f, c in zip(findings, criteria, strict=True))
    if side == "exclude" and against:
        return "exclude"
    if side == "include" and not against and not any(f.lost for f in findings):
        return "include"
    return "unsure"


def shown_side(
    side: MatchSide,
    findings: Sequence[CheckedFinding],
    criteria: Sequence[MatchCriterion],
    match: int,
) -> MatchSide:
    """The side the model named, only when the findings and the match agree with it. Served
    under "AI first" only, and never without its match."""
    supported = supported_side(side, findings, criteria)
    agrees = match < 50 if supported == "exclude" else match >= 50
    return supported if agrees else "unsure"


# --- what a reading was made from -------------------------------------------------------


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def reading_identity(
    *, target: LlmTarget, question: str | None, criteria: Sequence[MatchCriterion]
) -> str:
    """Two readings with one identity were asked the same thing of the same model."""
    return _sha256(
        json.dumps(
            [
                target.provider,
                target.model,
                target.connection_id,
                prompt.VERSION,
                MATCH_RULE,
                prompt.SYSTEM_PROMPT,
                (question or "").strip(),
                [[criterion.kind, criterion.text] for criterion in criteria],
            ]
        )
    )


def input_hash(record: MatchRecord) -> str:
    """The hash of what is sent of ``record``; all five parts always stand in it, in order.
    ``screening_ai_repository`` forms the same one in SQL."""
    year = "" if record.publication_year is None else str(record.publication_year)
    return _sha256(
        prompt.SEPARATOR.join(
            [
                record.title[: prompt.MAX_TITLE_CHARS],
                (record.abstract or "")[: prompt.MAX_ABSTRACT_CHARS],
                year,
                (record.language or "")[: prompt.MAX_LINE_CHARS],
                (record.article_type or "")[: prompt.MAX_LINE_CHARS],
            ]
        )
    )
