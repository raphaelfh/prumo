"""
Pydantic Schemas.

Exports all schemas to ease importing.
"""

from app.schemas.article import (
    ArticleFileResponse,
    ConfirmUploadRequest,
)
from app.schemas.common import (
    ApiResponse,
    ErrorDetail,
)
from app.schemas.extraction import (
    ExtractionOptions,
    SectionExtractionRequest,
)
from app.schemas.zotero import (
    ListCollectionsResponse,
    SaveCredentialsRequest,
    SaveCredentialsResponse,
    TestConnectionResponse,
)

__all__ = [
    # Common
    "ApiResponse",
    "ErrorDetail",
    # Zotero
    "SaveCredentialsRequest",
    "SaveCredentialsResponse",
    "ListCollectionsResponse",
    "TestConnectionResponse",
    # Extraction
    "SectionExtractionRequest",
    "ExtractionOptions",
    # Article
    "ArticleFileResponse",
    "ConfirmUploadRequest",
]
