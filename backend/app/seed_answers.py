"""The answers a signaling question offers, for every seeded instrument.

The code is what is stored and scored (``derived_judgment_service``); the label is
what people read on the form and in the workbook, in the instrument's own words.
A plain string is both.

Each list keeps its own identity: ``app.seed._signaling`` offers "not applicable"
for ``PROBAST_SIGNALING`` itself, never for a copy of it.
"""

from typing import Any

_YES = {"value": "Y", "label": "Yes"}
_NO = {"value": "N", "label": "No"}

# Classic PROBAST keeps "NI" and "NA" as coded dispositions (ADR-0016).
PROBAST_SIGNALING: list[Any] = [
    _YES,
    {"value": "PY", "label": "Probably yes"},
    {"value": "PN", "label": "Probably no"},
    _NO,
]

# PROBAST+AI 2.1.0 carries all five answers on the ONE select rather than splitting
# NI onto the separate marker button, which is turned off per field through
# ``allows_no_information``. NI scores as Unclear on every path.
PROBAST_AI_SIGNALING: list[Any] = [
    *PROBAST_SIGNALING,
    {"value": "NI", "label": "No information"},
]

QUADAS2_SIGNALING: list[Any] = [_YES, _NO, "Unclear"]
