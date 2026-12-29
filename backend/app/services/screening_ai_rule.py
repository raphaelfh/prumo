"""What the AI alone would decide about a record, and what a random check can say of it.

Pure: no database, no model. The check and the decisions after it ask the same
``ai_decision`` of the same readings, so what was checked is exactly what decides.
"""

from __future__ import annotations

import math
from decimal import Decimal
from typing import TYPE_CHECKING, Literal

from app.services.screening_ai_checks import supported_side

if TYPE_CHECKING:  # ``screening_ai_results`` reads the database; the rule must not need it
    from app.services.screening_ai_results import Reading

AiDecision = Literal["exclude", "include", "person"]

#: How often the true share may lie above the bound: one-sided, 95% confidence.
_MISS = 0.05


def ai_decision(reading: Reading) -> AiDecision:
    """THE rule of AI only. ``person``: the AI leaves the record to people.

    It never reads the match, nor any line: a line can be moved after the check, and the
    check would then have measured something else.
    """
    if reading.outcome != "read" or reading.side is None:
        return "person"
    side = supported_side(
        reading.side, [f for f, _ in reading.findings], [c for _, c in reading.findings]
    )
    return "person" if side == "unsure" else side


def upper_bound(dropped: int, kept: int) -> float:
    """The exact one-sided 95% bound (Clopper-Pearson) of the share the AI would drop, when it
    would have dropped ``dropped`` of ``kept`` records drawn at random."""
    if not 0 <= dropped <= kept or kept == 0:
        raise ValueError("dropped must lie between 0 and kept, and kept above 0")
    if dropped == kept:
        return 1.0
    low, high = 0.0, 1.0
    while low < (middle := (low + high) / 2) < high:
        if _at_most(dropped, kept, middle) > _MISS:
            low = middle
        else:
            high = middle
    return high


def _at_most(dropped: int, kept: int, share: float) -> float:
    """The chance to see ``dropped`` or fewer of ``kept`` when the AI drops ``share`` of all."""
    return math.fsum(
        math.comb(kept, seen) * share**seen * (1 - share) ** (kept - seen)
        for seen in range(dropped + 1)
    )


def shown_percent(bound: float) -> int:
    """A bound as a whole percent, rounded up, so it never says less than it is.

    Through ``Decimal``: 100 * 0.07 in floating point is a hair above 7 and would read 8.
    """
    return math.ceil(100 * Decimal(str(bound)))
