"""Single source of truth for the analysis role vocabulary (spec 5.11).

Migration ``0101_analysis_roles`` inlines a literal copy in its CHECK and
``tests/unit/test_analysis_role_parity.py`` pins the two together.
"""

from __future__ import annotations

from typing import Final, Literal, get_args

AnalysisRole = Literal[
    "estimate",
    "lower",
    "upper",
    "se",
    "n",
    "events",
    "cohort",
    "model",
    "timepoint",
    "outcome",
    "none",
]

ANALYSIS_ROLES: Final[tuple[str, ...]] = get_args(AnalysisRole)

MEASURE_MAX_LENGTH: Final[int] = 80
