"""
Articles Export Schemas.

Pydantic request/response for article export (CSV, RIS, RDF).
"""

from uuid import UUID

from pydantic import BaseModel, Field

# =================== REQUEST ===================


class ExportRequest(BaseModel):
    """Request to start an article export."""

    project_id: UUID = Field(..., description="Project ID")
    article_ids: list[UUID] = Field(..., description="IDs of the articles to export")
    formats: list[str] = Field(..., description="Formats: csv, ris, rdf (one or more)")
    file_scope: str = Field(..., description="File scope: none, main_only, all")


# =================== RESPONSE (JSON) ===================


class SkippedFileEntry(BaseModel):
    """Input for file that cannot be included in the export."""

    article_id: UUID
    storage_key: str
    reason: str


class ExportProgress(BaseModel):
    """Export progress (optional)."""

    current: int = Field(..., description="Current item")
    total: int = Field(..., description="Total number of items")
    stage: str = Field(..., description="Stage: metadata, files, etc.")


class ExportStatusResponse(BaseModel):
    """Response with the export job status."""

    job_id: str
    status: str = Field(
        ...,
        description="pending | running | completed | failed | cancelled",
    )
    progress: ExportProgress | None = None
    download_url: str | None = None
    expires_at: str | None = None
    skipped_files: list[SkippedFileEntry] | None = None
    error: str | None = None


class ExportStartedResponse(BaseModel):
    """202 response when the export is queued (async)."""

    job_id: str
    message: str | None = "Export started. Poll status for download link."


class ExportCancelResponse(BaseModel):
    """Response for cancelling the job."""

    cancelled: bool
