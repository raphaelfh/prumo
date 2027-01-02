"""
Article Schemas.

Pydantic schemas for scientific articles and files.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

# =================== ARTICLE FILE SCHEMAS ===================


class ArticleFileResponse(BaseModel):
    """Article file response."""

    id: UUID
    project_id: UUID = Field(..., alias="projectId")
    article_id: UUID = Field(..., alias="articleId")
    file_type: str = Field(..., alias="fileType")
    storage_key: str = Field(..., alias="storageKey")
    original_filename: str | None = Field(default=None, alias="originalFilename")
    bytes: int | None = None
    file_role: str = Field(..., alias="fileRole")

    extraction_status: str = Field(default="pending", alias="extractionStatus")
    extraction_error: str | None = Field(default=None, alias="extractionError")
    extracted_at: datetime | None = Field(default=None, alias="extractedAt")

    has_text: bool = Field(default=False, alias="hasText")

    created_at: datetime = Field(..., alias="createdAt")
    updated_at: datetime = Field(..., alias="updatedAt")

    model_config = ConfigDict(populate_by_name=True, from_attributes=True)


class ArticleFileListItem(BaseModel):
    """Item in an article's file list (document switcher)."""

    id: UUID
    file_role: str = Field(..., alias="fileRole")
    file_type: str = Field(..., alias="fileType")
    original_filename: str | None = Field(default=None, alias="originalFilename")
    extraction_status: str = Field(default="pending", alias="extractionStatus")
    extraction_error: str | None = Field(default=None, alias="extractionError")
    bytes: int | None = None
    storage_key: str = Field(..., alias="storageKey")
    created_at: datetime = Field(..., alias="createdAt")

    model_config = ConfigDict(populate_by_name=True, from_attributes=True)


class ArticleContentMarkdownResponse(BaseModel):
    """The stored block-projection markdown for an article's MAIN file — the
    exact text sent to the LLM (ADR-0013), surfaced by the review popover's
    "How this was generated" dialog. camelCase on the wire like its siblings."""

    file_name: str | None = Field(default=None, alias="fileName")
    content_markdown: str | None = Field(default=None, alias="contentMarkdown")

    model_config = ConfigDict(populate_by_name=True, from_attributes=True)


# =================== UPLOAD SCHEMAS ===================


class ConfirmUploadRequest(BaseModel):
    """Request to confirm an upload."""

    article_id: UUID = Field(..., alias="articleId")
    storage_key: str = Field(..., alias="storageKey")
    original_filename: str = Field(..., alias="originalFilename")
    content_type: str = Field(..., alias="contentType")
    bytes: int
    file_role: Literal[
        "MAIN", "SUPPLEMENT", "PROTOCOL", "DATASET", "APPENDIX", "FIGURE", "OTHER"
    ] = Field(default="MAIN", alias="fileRole")

    model_config = ConfigDict(populate_by_name=True)
