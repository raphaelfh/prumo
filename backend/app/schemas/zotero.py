"""
Zotero Schemas.

Pydantic schemas for the Zotero API integration.
"""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.search_run import ImportSearch

# Why a sync run stopped short of the whole collection. ``IMPORT_STALE``: its task failed
# on every try.
ZoteroSyncErrorCode = Literal["ZOTERO_PAGE_FAILED", "IMPORT_TIME_LIMIT", "IMPORT_STALE"]

# =================== REQUEST SCHEMAS ===================


class SaveCredentialsRequest(BaseModel):
    """Request to save Zotero credentials."""

    zotero_user_id: str = Field(..., alias="zoteroUserId", min_length=1)
    api_key: str = Field(..., alias="apiKey", min_length=1)
    library_type: Literal["user", "group"] = Field(..., alias="libraryType")

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class FetchItemsRequest(BaseModel):
    """Request to fetch the items of a collection."""

    collection_key: str = Field(..., alias="collectionKey", min_length=1)
    limit: int = Field(default=100, ge=1, le=100)
    start: int = Field(default=0, ge=0)

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class FetchAttachmentsRequest(BaseModel):
    """Request to fetch the attachments of an item."""

    item_key: str = Field(..., alias="itemKey", min_length=1)

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class DownloadAttachmentRequest(BaseModel):
    """Request to download an attachment."""

    attachment_key: str = Field(..., alias="attachmentKey", min_length=1)

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class ImportToProjectRequest(BaseModel):
    """Request to import Zotero items into a project."""

    project_id: str = Field(..., alias="projectId")
    collection_key: str = Field(..., alias="collectionKey")
    item_keys: list[str] = Field(default=[], alias="itemKeys")
    import_pdfs: bool = Field(default=True, alias="importPdfs")

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class SyncCollectionRequest(BaseModel):
    project_id: str = Field(..., alias="projectId")
    collection_key: str = Field(..., alias="collectionKey", min_length=1)
    max_items: int = Field(default=1000, alias="maxItems", ge=1, le=10000)
    include_attachments: bool = Field(default=True, alias="includeAttachments")
    update_existing: bool = Field(default=True, alias="updateExisting")
    search: ImportSearch | None = None

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class SyncStatusRequest(BaseModel):
    sync_run_id: str = Field(..., alias="syncRunId")

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class SyncRetryFailedRequest(BaseModel):
    sync_run_id: str = Field(..., alias="syncRunId")
    limit: int = Field(default=100, ge=1, le=1000)

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


class SyncItemResultRequest(BaseModel):
    sync_run_id: str = Field(..., alias="syncRunId")
    status_filter: str | None = Field(default=None, alias="statusFilter")
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=50, ge=1, le=200)

    model_config = ConfigDict(populate_by_name=True, hide_input_in_errors=True)


# =================== RESPONSE SCHEMAS ===================


class ZoteroCreator(BaseModel):
    """Author or creator in Zotero."""

    creator_type: str = Field(alias="creatorType")
    first_name: str | None = Field(default=None, alias="firstName")
    last_name: str | None = Field(default=None, alias="lastName")
    name: str | None = None  # For corporate authors

    model_config = ConfigDict(populate_by_name=True)


class ZoteroItemData(BaseModel):
    """Data of a Zotero item."""

    key: str
    version: int
    item_type: str = Field(alias="itemType")
    title: str | None = None
    creators: list[ZoteroCreator] = []
    abstract_note: str | None = Field(default=None, alias="abstractNote")
    date: str | None = None

    # Publication fields
    publication_title: str | None = Field(default=None, alias="publicationTitle")
    journal_abbreviation: str | None = Field(default=None, alias="journalAbbreviation")
    volume: str | None = None
    issue: str | None = None
    pages: str | None = None

    # Identifiers
    doi: str | None = Field(default=None, alias="DOI")
    issn: str | None = Field(default=None, alias="ISSN")
    url: str | None = None

    # Tags and notes
    tags: list[dict[str, str]] = []

    model_config = ConfigDict(populate_by_name=True, extra="allow")


class ZoteroItem(BaseModel):
    """Full Zotero item."""

    key: str
    version: int
    library: dict[str, Any]
    links: dict[str, Any] = {}
    meta: dict[str, Any] = {}
    data: ZoteroItemData

    model_config = ConfigDict(extra="allow")


class ZoteroCollection(BaseModel):
    """Zotero collection."""

    key: str
    version: int
    name: str
    parent_collection: str | None = Field(default=None, alias="parentCollection")
    num_items: int | None = Field(default=None, alias="numItems")
    num_collections: int | None = Field(default=None, alias="numCollections")

    model_config = ConfigDict(populate_by_name=True, extra="allow")


class ZoteroAttachment(BaseModel):
    """Zotero attachment."""

    key: str
    version: int
    link_mode: str = Field(alias="linkMode")
    content_type: str | None = Field(default=None, alias="contentType")
    filename: str | None = None
    title: str | None = None

    model_config = ConfigDict(populate_by_name=True, extra="allow")


class SaveCredentialsResponse(BaseModel):
    """Response for saving credentials."""

    integration_id: str


# no_answer says nothing about the key: Zotero could not be asked.
ZoteroConnectionProblem = Literal[
    "not_configured", "key_refused", "other_user", "no_library_access", "no_answer"
]


class TestConnectionResponse(BaseModel):
    """Whether the saved credentials can read the saved library, and if not, why."""

    success: bool
    user_name: str | None = None
    problem: ZoteroConnectionProblem | None = None


class ListCollectionsResponse(BaseModel):
    """Response for listing collections."""

    collections: list[dict[str, Any]]


class FetchItemsResponse(BaseModel):
    """Response for fetching items."""

    items: list[dict[str, Any]]
    total_results: int | None = None
    has_more: bool = False


class FetchAttachmentsResponse(BaseModel):
    """Response for fetching attachments."""

    attachments: list[dict[str, Any]]


class DownloadAttachmentResponse(BaseModel):
    """Attachment download response."""

    base64: str
    filename: str
    content_type: str
    size: int


class ImportResult(BaseModel):
    """Result of importing one item."""

    zotero_key: str
    article_id: str | None = None
    success: bool
    error: str | None = None
    pdf_imported: bool = False


class ImportToProjectResponse(BaseModel):
    """Response for the project import."""

    total_items: int
    imported: int
    failed: int
    results: list[ImportResult]


class SyncCollectionResponse(BaseModel):
    sync_run_id: str = Field(alias="syncRunId")
    status: str
    message: str
    search_run_id: str | None = Field(
        default=None,
        alias="searchRunId",
        description="The search the import was saved under; null when it has none.",
    )

    model_config = ConfigDict(populate_by_name=True)


class SyncCountsResponse(BaseModel):
    total_received: int = Field(alias="totalReceived")
    persisted: int
    updated: int
    skipped: int
    failed: int
    removed_at_source: int = Field(alias="removedAtSource")
    reactivated: int

    model_config = ConfigDict(populate_by_name=True)


class SyncStatusResponse(BaseModel):
    sync_run_id: str = Field(alias="syncRunId")
    status: str
    counts: SyncCountsResponse
    started_at: datetime = Field(alias="startedAt")
    completed_at: datetime | None = Field(default=None, alias="completedAt")
    trace_id: str = Field(alias="traceId")
    truncated_at: int | None = Field(default=None, alias="truncatedAt")
    error_code: ZoteroSyncErrorCode | None = Field(default=None, alias="errorCode")

    model_config = ConfigDict(populate_by_name=True)


class SyncRetryFailedResponse(BaseModel):
    sync_run_id: str = Field(alias="syncRunId")
    retry_of_sync_run_id: str = Field(alias="retryOfSyncRunId")
    queued_items: int = Field(alias="queuedItems")

    model_config = ConfigDict(populate_by_name=True)


class SyncItemResultEntry(BaseModel):
    zotero_item_key: str | None = Field(default=None, alias="zoteroItemKey")
    article_id: str | None = Field(default=None, alias="articleId")
    status: str
    error_code: str | None = Field(default=None, alias="errorCode")
    error_message: str | None = Field(default=None, alias="errorMessage")
    authority_rule_applied: str | None = Field(default=None, alias="authorityRuleApplied")
    processed_at: datetime = Field(alias="processedAt")

    model_config = ConfigDict(populate_by_name=True)


class SyncItemResultsResponse(BaseModel):
    items: list[SyncItemResultEntry]
    total: int
    offset: int
    limit: int


# Union of every payload ``POST /zotero/{action}`` can return. The action
# is selected by the URL path, so this is a plain (non-discriminated)
# union — OpenAPI consumers narrow by the action they called.
ZoteroActionData = (
    SaveCredentialsResponse
    | TestConnectionResponse
    | ListCollectionsResponse
    | FetchItemsResponse
    | FetchAttachmentsResponse
    | DownloadAttachmentResponse
    | SyncCollectionResponse
    | SyncStatusResponse
    | SyncRetryFailedResponse
    | SyncItemResultsResponse
)
