"""The figures of the comparison and its report. Pure: no model, no file.

A sample holds more kept records than a real search does, so every figure is weighted back:
a record counts for as many as it stands for in its review.
"""

from __future__ import annotations

import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import groupby
from typing import Any, get_args

from app.schemas.screening_match import MatchRule, MatchSide
from screening_match_eval.manifest import DECIDING_REVIEWS, SEED, Role

RULES: tuple[MatchRule, ...] = get_args(MatchRule)
RULE_NAMES: dict[MatchRule, str] = {"overall": "Overall rating", "mean": "Mean of the criteria"}

BETTER_BY = 0.03
BETTER_IN = 5
LOW_MATCH = 30
MAX_KEPT_LOW = 0.10
MAX_KEPT_EXCLUDED = 0.05
LINE_AFTER = (10, 30, 60)

#: match, kept, weight
Item = tuple[float, bool, float]


@dataclass(frozen=True)
class Reading:
    """One record read and checked, with the match and the side under each rule."""

    review: str
    role: Role
    kept: bool
    weight: float
    match: Mapping[MatchRule, int]
    shown: Mapping[MatchRule, MatchSide]
    findings: int
    lost: int


# --- figures --------------------------------------------------------------------------


def average_precision(items: Sequence[Item]) -> float | None:
    """How well the kept records stand on top, 0 to 1. Equal matches count as one step."""
    all_kept = sum(weight for _, kept, weight in items if kept)
    if not all_kept:
        return None
    seen = kept_seen = total = 0.0
    for _, step in groupby(sorted(items, key=lambda i: -i[0]), key=lambda i: i[0]):
        rows = list(step)
        kept_here = sum(weight for _, kept, weight in rows if kept)
        seen += sum(weight for _, _, weight in rows)
        kept_seen += kept_here
        total += kept_seen / seen * kept_here / all_kept
    return total


def unread_at_95(items: Sequence[Item]) -> float | None:
    """Reading by match until 95% of the kept are found: the share of records left unread."""
    all_kept = sum(weight for _, kept, weight in items if kept)
    if not all_kept:
        return None
    kept_seen = 0.0
    for match, step in groupby(sorted(items, key=lambda i: -i[0]), key=lambda i: i[0]):
        kept_seen += sum(weight for _, kept, weight in step if kept)
        if kept_seen >= 0.95 * all_kept - 1e-9:
            return share((m < match, weight) for m, _, weight in items)
    return 0.0


def share(items: Iterable[tuple[bool, float]]) -> float | None:
    rows = list(items)
    total = sum(weight for _, weight in rows)
    return sum(weight for hit, weight in rows if hit) / total if total else None


def line_of(kept_matches: Sequence[int]) -> int | None:
    """The plan's line: the matches of the kept records upwards, position ``n * 5 // 100``."""
    n = len(kept_matches)
    return sorted(kept_matches)[n * 5 // 100] if n >= 10 else None


def kept_above_line(kept_matches: Sequence[int], after: int) -> tuple[int, float] | None:
    """The share of all kept records at or above the line made from ``after`` of them.

    The mean over 200 random choices of which were kept first. With fewer than ``after`` in
    the sample all are used, and their number is given back.
    """
    used = min(after, len(kept_matches))
    if used < 10:
        return None
    draw = random.Random(SEED)
    shares = []
    for _ in range(200):
        line = line_of(draw.sample(list(kept_matches), used))
        shares.append(sum(m >= (line or 0) for m in kept_matches) / len(kept_matches))
    return used, sum(shares) / len(shares)


def chosen_rule(pairs: Sequence[tuple[float | None, float | None]]) -> MatchRule | None:
    """The rule fixed before any run, from (overall, mean) average precision of each review."""
    better = [round(mean - overall, 9) for overall, mean in pairs if None not in (overall, mean)]  # type: ignore[operator]
    if len(better) < DECIDING_REVIEWS or len(better) != len(pairs):
        return None
    enough = round(sum(better) / len(better), 9) >= BETTER_BY
    return "mean" if enough and sum(b > 0 for b in better) >= BETTER_IN else "overall"


# --- report ---------------------------------------------------------------------------


def _mean(values: Sequence[float | None]) -> float | None:
    known = [value for value in values if value is not None]
    return sum(known) / len(known) if known else None


def _by_review(rows: Sequence[Reading]) -> list[list[Reading]]:
    names = dict.fromkeys(row.review for row in rows)
    return [[row for row in rows if row.review == name] for name in names]


def _figures(rows: Sequence[Reading], rule: MatchRule) -> dict[str, Any]:
    """Of one review, or of several: ranks are averaged over reviews, shares are pooled."""
    kept = [row for row in rows if row.kept]
    reviews = [[(float(r.match[rule]), r.kept, r.weight) for r in one] for one in _by_review(rows)]
    lines: dict[str, Any] = {}
    for after in LINE_AFTER:
        each = [
            kept_above_line([r.match[rule] for r in one if r.kept], after)
            for one in _by_review(rows)
        ]
        known = [found for found in each if found is not None]
        lines[str(after)] = {
            "kept_used": min((used for used, _ in known), default=None),
            "kept_above": _mean([above for _, above in known]),
        }
    return {
        "average_precision": _mean([average_precision(items) for items in reviews]),
        "unread_at_95": _mean([unread_at_95(items) for items in reviews]),
        "kept_under_30": share((r.match[rule] < LOW_MATCH, r.weight) for r in kept),
        "kept_suggested_exclude": share((r.shown[rule] == "exclude", r.weight) for r in kept),
        "unsure": share((r.shown[rule] == "unsure", r.weight) for r in rows),
        "line": lines,
    }


def _block(rows: Sequence[Reading], failed: Sequence[bool]) -> dict[str, Any]:
    """``failed``: for each record that could not be read, whether it was kept."""
    findings = sum(row.findings for row in rows)
    return {
        "read": len(rows),
        "kept_read": sum(row.kept for row in rows),
        "failed": len(failed),
        "kept_failed": sum(failed),
        "findings_lost": sum(row.lost for row in rows) / findings if findings else None,
        **{rule: _figures(rows, rule) for rule in RULES},
    }


def _repeated(pairs: Sequence[tuple[Reading, Reading]]) -> dict[str, Any]:
    apart = {rule: [abs(a.match[rule] - b.match[rule]) for a, b in pairs] for rule in RULES}
    return {
        "records": len(pairs),
        **{
            rule: {
                "mean_difference": _mean([float(d) for d in apart[rule]]),
                "more_than_10_apart": sum(d > 10 for d in apart[rule]),
                "another_side": sum(a.shown[rule] != b.shown[rule] for a, b in pairs),
            }
            for rule in RULES
        },
    }


def build_report(
    rows: Sequence[Reading],
    *,
    repeats: Sequence[tuple[Reading, Reading]],
    failed: Sequence[tuple[str, bool]],
    about: Mapping[str, Any],
) -> dict[str, Any]:
    deciding = [row for row in rows if row.role == "deciding"]
    reviews = [
        {
            "review": one[0].review,
            "role": one[0].role,
            **_block(one, [kept for review, kept in failed if review == one[0].review]),
        }
        for one in _by_review(rows)
    ]
    rule = chosen_rule(
        [
            (r["overall"]["average_precision"], r["mean"]["average_precision"])
            for r in reviews
            if r["role"] == "deciding"
        ]
    )
    names = {row.review for row in deciding}
    overall = _block(deciding, [kept for review, kept in failed if review in names])
    figures = overall[rule or "overall"]
    low, excluded = figures["kept_under_30"], figures["kept_suggested_exclude"]
    return {
        "about": dict(about),
        "rule": rule,
        "stops": {
            "kept_under_30": {"share": low, "stop": low is not None and low > MAX_KEPT_LOW},
            "kept_suggested_exclude": {
                "share": excluded,
                "stop": excluded is not None and excluded > MAX_KEPT_EXCLUDED,
            },
        },
        "deciding": overall,
        "reviews": reviews,
        "failed": len(failed),
        "read_twice": _repeated(repeats),
    }


def _number(value: float | None) -> str:
    return "none" if value is None else f"{value:.3f}"


def _percent(value: float | None) -> str:
    return "none" if value is None else f"{100 * value:.1f}%"


def _row(name: str, block: Mapping[str, Any], rule: MatchRule) -> str:
    figures = block[rule]
    lines = [
        "none" if at["kept_above"] is None else f"{_percent(at['kept_above'])} ({at['kept_used']})"
        for at in figures["line"].values()
    ]
    cells = [
        name,
        RULE_NAMES[rule],
        f"{block['read']} ({block['kept_read']})",
        f"{block['failed']} ({block['kept_failed']})",
        _number(figures["average_precision"]),
        _percent(figures["unread_at_95"]),
        _percent(figures["kept_under_30"]),
        _percent(figures["kept_suggested_exclude"]),
        _percent(figures["unsure"]),
        _percent(block["findings_lost"]),
        *lines,
    ]
    return f"| {' | '.join(cells)} |"


_HEAD = [
    "Review",
    "Match is",
    "Read (kept)",
    "Not read (kept)",
    "Average precision",
    "Left unread at 95% of kept",
    f"Kept with a match under {LOW_MATCH}",
    "Kept suggested Exclude",
    "AI is unsure",
    "Findings that lost their quote",
    *(f"Kept above the line after {n} (used)" for n in LINE_AFTER),
]


def _table(blocks: Sequence[tuple[str, Mapping[str, Any]]]) -> list[str]:
    return [
        f"| {' | '.join(_HEAD)} |",
        f"|{'---|' * len(_HEAD)}",
        *(_row(name, block, rule) for name, block in blocks for rule in RULES),
    ]


def _verdict(report: Mapping[str, Any]) -> list[str]:
    rule: MatchRule | None = report["rule"]
    if rule is None:
        first = (
            f"**The rule: this run cannot decide.** It needs {DECIDING_REVIEWS} deciding reviews "
            "with kept records that were read. The two figures below use the overall rating."
        )
    elif rule == "overall":
        first = "**The rule: the overall rating stays.** Nothing changes in the code."
    else:
        first = "**The rule: the mean of the criteria is better.** `MATCH_RULE` changes to `mean`."
    low, excluded = report["stops"]["kept_under_30"], report["stops"]["kept_suggested_exclude"]

    def said(figure: Mapping[str, Any], stop: str) -> str:
        if figure["share"] is None:
            return "Not known: no kept record was read."
        return f"**STOP: {stop}**" if figure["stop"] else "Fine."

    return [
        first,
        "",
        f"- Kept records with a match under {LOW_MATCH}: {_percent(low['share'])} (limit "
        f"{MAX_KEPT_LOW:.0%}). {said(low, 'talk before merging the first pull request.')}",
        f"- Kept records suggested Exclude: {_percent(excluded['share'])} (limit "
        f"{MAX_KEPT_EXCLUDED:.0%}). {said(excluded, 'talk before merging the second one.')}",
    ]


def trial_text(report: Mapping[str, Any]) -> str:
    """The figures of the review for trying the prompt, one below the other for a Terminal."""
    lines = []
    for block in report["reviews"]:
        for rule in RULES:
            cells = _row(block["review"], block, rule).strip("| ").split(" | ")
            lines += [f"{name}: {cell}" for name, cell in zip(_HEAD, cells, strict=True)] + [""]
    return "\n".join(lines)


def report_markdown(report: Mapping[str, Any]) -> str:
    about = report["about"]
    of = {
        role: [(r["review"], r) for r in report["reviews"] if r["role"] == role]
        for role in get_args(Role)
    }
    twice = report["read_twice"]
    means = about["kept_means"]
    same = means == "included in the review"
    lines = [
        "# Comparison of the two match rules",
        "",
        *(f"- {name.replace('_', ' ')}: {value}" for name, value in about.items()),
        f"- records that could not be read: {report['failed']}"
        + (". Start the same command again to try them again." if report["failed"] else ""),
        "",
        *_verdict(report),
        "",
        "## The reviews that decide",
        "",
        f"Kept means {means}."
        + (
            " A record that was kept at title and abstract and fell at full text counts among the "
            "others, so the two figures say nothing about those."
            if same
            else ""
        ),
        "",
        *_table([("**All**", report["deciding"]), *of["deciding"]]),
        "",
        "## Reported only (SYNERGY)",
        "",
        "Kept means included in the review"
        + ("." if same else ": another question.")
        + " These decide nothing.",
        "",
        *_table(of["reported"]),
        "",
        "## The review for trying the prompt",
        "",
        "It never counts.",
        "",
        *_table(of["trial"]),
        "",
        "## The same record read twice",
        "",
        f"{twice['records']} records.",
        "",
        *(
            f"- {RULE_NAMES[rule]}: {_number(twice[rule]['mean_difference'])} points apart on "
            f"average, {twice[rule]['more_than_10_apart']} more than 10 apart, "
            f"{twice[rule]['another_side']} with another side."
            for rule in RULES
        ),
        "",
        "## How to read this",
        "",
        "- Every share counts each record for as many as it stands for in its review.",
        "- In **All**, average precision, records left unread and the line are means over the "
        "reviews. The other figures pool the records.",
        "- The line is made from records drawn at random, 200 times. The number used stands in "
        "brackets: a sample holds 50 kept records at most.",
        "- Labels come from published lists, so they are approximate. This claims no accuracy.",
        "",
    ]
    return "\n".join(lines)
