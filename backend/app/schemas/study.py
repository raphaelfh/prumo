"""Wire models of the related-publication endpoints (spec 5.8)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

StudyRole = Literal["primary", "secondary"]
_Justification = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
]
_Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class StudyReportWrite(BaseModel):
    """One report to link, with the role and the manager's justification."""

    model_config = ConfigDict(extra="forbid")

    article_id: UUID
    role: StudyRole = "secondary"
    justification: _Justification


class StudyCreate(BaseModel):
    """A new study with its first reports, written all-or-none."""

    model_config = ConfigDict(extra="forbid")

    label: _Label
    reports: list[StudyReportWrite] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def _distinct_reports_one_primary(self) -> StudyCreate:
        ids = [report.article_id for report in self.reports]
        if len(set(ids)) != len(ids):
            raise ValueError("A report can be listed once")
        if sum(report.role == "primary" for report in self.reports) > 1:
            raise ValueError("A study has at most one primary report")
        return self


class StudyReportRead(BaseModel):
    """A link and the report's identifying fields; never a decision or a reviewer."""

    article_id: UUID
    title: str
    doi: str | None
    pmid: str | None
    publication_year: int | None
    journal_title: str | None
    role: StudyRole
    justification: str
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    removed_at: datetime | None
    removed_by: UUID | None
    removed_by_name: str | None


class StudyRead(BaseModel):
    id: UUID
    label: str
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    reports: list[StudyReportRead]
    # Live links hidden because their report is a removed duplicate (still hold the primary slot).
    hidden_reports: int


FlagStatus = Literal["open", "dismissed", "confirmed"]
_Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class OverlapFlagCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    article_a: UUID
    article_b: UUID
    reason: _Reason

    @model_validator(mode="after")
    def _two_articles(self) -> OverlapFlagCreate:
        if self.article_a == self.article_b:
            raise ValueError("A flag names two different reports")
        return self


class OverlapFlagStatusWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: FlagStatus


class OverlapFlagRead(BaseModel):
    """A suspected shared dataset; it merges and counts nothing."""

    id: UUID
    article_a: UUID
    article_b: UUID
    title_a: str
    title_b: str
    reason: str
    status: FlagStatus
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    decided_by: UUID | None
    decided_by_name: str | None
    decided_at: datetime | None


class StudiesRead(BaseModel):
    studies: list[StudyRead]
    overlap_flags: list[OverlapFlagRead]


class ReconciliationWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reconciled: bool


class ReconciliationRead(BaseModel):
    studies_reconciled_at: datetime | None
    studies_included: int | None
    studies_reconciled_reports: int | None
    studies_current_reports: int | None
