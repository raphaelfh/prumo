"""Read models of ``GET /projects/{id}/extraction-analysis``: published values, copied as stored.

Every field is required (no defaults) so the generated types are non-optional. A value
is ``int | float | str | bool | None`` in that order so a stored integer is not widened
to a float: nothing is converted, rounded or derived (spec D7).
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict

AnalysisScalar = int | float | str | bool | None
AnalysisFlag = Literal[
    "missing_uncertainty",
    "unit_mismatch",
    "repeated_cohort",
    "shared_study",
    "open_overlap",
    "version_differs",
]
AnalysisOmitReason = Literal[
    "no_estimate", "estimate_not_answered", "identity_not_joinable", "not_finalized"
]
# ``ambiguous_siblings``: the section has 2+ estimate fields, so a lower/upper/se/n/events
# field beside them is not attached to any (never guessed); the value may exist but is unread.
AnalysisGapReason = Literal[
    "not_extracted", "ambiguous_siblings", "absent", "rejected", "cleared", "nonconforming"
]


class AnalysisEvidenceRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    article_id: UUID
    article_file_id: UUID | None
    page: int | None
    locator: str | None
    quote: str | None
    stale: bool


class AnalysisValueRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    field_name: str
    status: str
    value: AnalysisScalar
    unit: str | None
    evidence: AnalysisEvidenceRead


class AnalysisGapRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    reason: AnalysisGapReason


class AnalysisRowRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    unit_key: str
    article_id: UUID
    article_label: str
    outcome: str | None
    timepoint: str | None
    model: str | None
    cohort: str | None
    measure: str | None
    estimate: AnalysisScalar
    lower: AnalysisScalar
    upper: AnalysisScalar
    se: AnalysisScalar
    n: AnalysisScalar
    events: AnalysisScalar
    unit: str | None
    flags: list[AnalysisFlag]
    gaps: list[AnalysisGapRead]
    values: list[AnalysisValueRead]


class AnalysisOmittedRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    article_id: UUID
    article_label: str
    unit_key: str | None
    detail: str | None
    reason: AnalysisOmitReason


class AnalysisFacetsRead(BaseModel):
    """Distinct identity values of the ROWS RETURNED (the same set as ``missing``)."""

    model_config = ConfigDict(extra="forbid")
    outcomes: list[str]
    timepoints: list[str]
    models: list[str]
    cohorts: list[str]


class AnalysisMissingRoleRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    rows: int


class AnalysisMissingRead(BaseModel):
    """What is missing in the ROWS RETURNED (the same set as ``facets``, after the row cap):
    how many rows, how many have a gap, and how many lack each role."""

    model_config = ConfigDict(extra="forbid")
    rows: int
    rows_with_gaps: int
    by_role: list[AnalysisMissingRoleRead]


class AnalysisPreviewRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template_id: UUID
    mapped: bool
    roles_present: list[str]
    evaluated_articles: int
    truncated: bool
    facets: AnalysisFacetsRead
    missing: AnalysisMissingRead
    rows: list[AnalysisRowRead]
    omitted: list[AnalysisOmittedRead]
