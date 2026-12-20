"""Extraction Export Schemas.

Pydantic v2 request/response models for the
`/api/v1/projects/{project_id}/extraction-export` endpoint family.

Feature: 009-extraction-excel-export. Contract:
`specs/009-extraction-excel-export/contracts/extraction-export.openapi.yaml`.
"""

from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.article_scope import ArticleScopeName


class ExtractionExportMode(StrEnum):
    """Source-of-values for the exported workbook."""

    CONSENSUS = "consensus"
    SINGLE_USER = "single_user"
    ALL_USERS = "all_users"


class ExtractionExportShape(StrEnum):
    """Which sheets the produced workbook carries.

    Mirrors ``services.extraction_export_service.ExportShape`` by value, the
    same way ``ExtractionExportMode`` mirrors ``ExportMode`` — the schema
    layer never imports the service layer.
    """

    COMPLETE = "complete"
    DICTIONARY = "dictionary"
    PUBLICATION = "publication"
    ANALYSIS = "analysis"


class ExtractionExportRequest(BaseModel):
    """Start an extraction export."""

    model_config = ConfigDict(populate_by_name=True, str_strip_whitespace=True)

    template_id: UUID = Field(
        ...,
        description="Active project_extraction_templates id.",
    )
    mode: ExtractionExportMode = Field(
        default=ExtractionExportMode.CONSENSUS,
        description="Source of values.",
    )
    reviewer_id: UUID | None = Field(
        default=None,
        description=(
            "Required when mode=single_user. Caller may only target other "
            "reviewers if they hold the project manager role."
        ),
    )
    scope: ArticleScopeName | None = Field(
        default=None,
        description=(
            "Review scope the server resolves itself (included, all, external). When set it is "
            "intersected with article_ids; an empty article_ids then means every article in scope."
        ),
    )
    article_ids: list[UUID] = Field(
        default_factory=list,
        description=(
            "Candidate article ids. Optional when scope is set or shape=dictionary; "
            "ids outside the scope are omitted."
        ),
    )
    include_ai_metadata: bool = Field(
        default=False,
        description=(
            "Adds the AI proposals sheet and, in All users mode, an AI column in Verification."
        ),
    )
    anonymize_reviewer_names: bool = Field(
        default=False,
        description="Replaces names with Member A/B/… in every mode, adjudicators included.",
    )
    shape: ExtractionExportShape = Field(
        default=ExtractionExportShape.COMPLETE,
        description="Which sheets the workbook carries. Defaults to every sheet.",
    )

    @model_validator(mode="after")
    def _require_articles_unless_dictionary(self) -> "ExtractionExportRequest":
        if (
            not self.article_ids
            and self.scope is None
            and self.shape is not ExtractionExportShape.DICTIONARY
        ):
            raise ValueError(
                "article_ids must not be empty unless shape=dictionary or scope is set."
            )
        return self


ExportOmitReason = Literal[
    "outside_scope",
    "no_run",
    "pending",
    "extract",
    "consensus",
    "cancelled",
    "no_decisions_from_reviewer",
]


class ExportOmittedRead(BaseModel):
    """One article an export would leave out, with the reason."""

    article_id: UUID
    reason: ExportOmitReason


class ExtractionExportPreviewRequest(BaseModel):
    """What an export would include; the same ids and eligibility the export itself uses."""

    model_config = ConfigDict(extra="forbid")

    template_id: UUID
    mode: ExtractionExportMode = ExtractionExportMode.CONSENSUS
    reviewer_id: UUID | None = None
    scope: ArticleScopeName
    article_ids: list[UUID] = Field(default_factory=list)
    include_omitted: bool = Field(
        default=False,
        description="When false only the counts are returned and omitted stays empty.",
    )


class ExtractionExportPreviewRead(BaseModel):
    """Counts, and optionally the omitted articles, of a would-be export."""

    scope: ArticleScopeName
    resolved_count: int = Field(description="Reports in the scope after intersecting article_ids.")
    exportable_count: int = Field(description="Of those, the reports the mode would write.")
    omitted: list[ExportOmittedRead]


class ExtractionExportStartedResponse(BaseModel):
    """202 payload returned when the export is queued."""

    job_id: str
    message: str | None = "Export started. Poll status for download link."


class ExtractionExportStatusResponse(BaseModel):
    """GET /status/{job_id} payload."""

    job_id: str
    status: str = Field(
        ...,
        description="pending | running | completed | failed | cancelled",
    )
    download_url: str | None = None
    expires_at: str | None = None
    error: str | None = None


class ExtractionExportCancelResponse(BaseModel):
    """Cancel endpoint payload."""

    cancelled: bool
