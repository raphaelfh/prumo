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
AnalysisGapReason = Literal["not_extracted", "absent", "rejected", "cleared", "nonconforming"]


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
    """What is missing overall: how many rows, how many have a gap, and per role."""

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
