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


class StudiesRead(BaseModel):
    studies: list[StudyRead]
