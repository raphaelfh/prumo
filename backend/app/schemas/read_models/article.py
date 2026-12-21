"""
Article Read Models.

DTOs optimized for article listings and details.
"""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class ArticleFileReadModel(BaseModel):
    """Article file for reading."""

    id: UUID
    file_type: str
    storage_key: str
    size_bytes: int | None = None

    model_config = ConfigDict(from_attributes=True)


class ArticleListReadModel(BaseModel):
    """
    Article for listings.

    Includes denormalized data to avoid N+1 queries.
    """

    id: UUID
    title: str
    authors: str | None = None
    publication_year: int | None = None

    # Project data (JOIN)
    project_id: UUID
    project_name: str | None = None

    # Counts (aggregations)
    files_count: int = 0
    extractions_count: int = 0

    # Computed status
    has_pdf: bool = False

    # Timestamps
    created_at: datetime
    updated_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class ArticleDetailReadModel(BaseModel):
    """
    Article with full details.

    Includes files and extractions.
    """

    id: UUID
    title: str
    authors: str | None = None
    publication_year: int | None = None
    abstract: str | None = None
    doi: str | None = None
    journal: str | None = None
    volume: str | None = None
    issue: str | None = None
    pages: str | None = None

    # Project data
    project_id: UUID
    project_name: str | None = None
    review_title: str | None = None

    # Files (eager loaded)
    files: list[ArticleFileReadModel] = []

    # Extraction summary
    extractions_total: int = 0
    extractions_completed: int = 0
    models_extracted: int = 0

    # Computed statuses
    has_pdf: bool = False
    extraction_progress: float = 0.0  # 0-100%
    overall_status: str = "pending"  # pending, in_progress, completed

    # Metadata
    zotero_key: str | None = None
    created_at: datetime
    updated_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def compute_progress(cls, completed: int, total: int) -> float:
        """Compute the progress percentage."""
        if total == 0:
            return 0.0
        return round((completed / total) * 100, 1)

    @classmethod
    def compute_overall_status(
        cls,
        extraction_progress: float,
    ) -> str:
        """Compute the overall article status."""
        if extraction_progress == 0:
            return "pending"
        if extraction_progress >= 100:
            return "completed"
        return "in_progress"
