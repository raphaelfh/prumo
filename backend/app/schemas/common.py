"""
Common Schemas.

Schemas shared across the whole API.
Keeps the response shape consistent with the earlier Edge Functions.

API contract — error semantics
==============================
The API uses a hybrid error model on purpose:

1. **HTTP 4xx (400/401/403/404/422/429)** — surfaced for:
   - Pydantic / FastAPI request validation (422). The framework default body
     (``{"detail": [...]}``) is REPLACED by ``request_validation_error_handler``
     so these carry the envelope like every other error: code
     ``VALIDATION_ERROR``, a message naming the first offending location, and
     the full per-field list under ``error.details.errors``. An un-enveloped
     422 is unreadable to the typed client (it can only say "Unknown error")
     and is logged nowhere — that combination hid a broken publish path in
     production for three weeks.
   - Authentication / authorization failures (401/403)
   - Routing failures (404)
   - Rate limiting (429)
   - Direct ``raise HTTPException(...)`` calls

2. **HTTP 200 with ``{ok: false, error: {code, message}}``** — surfaced for:
   - Business validation that ran past Pydantic (e.g., empty list rejected by
     custom rule)
   - Domain rules that need a structured error envelope but where 4xx would be
     misleading (e.g., a job state machine refusal)

Frontend clients MUST therefore check both ``response.ok`` (HTTP) and
``body.ok`` (envelope) to determine success. The ``body.error.code`` field is
drawn from :class:`ApiErrorCode`; new codes should be added there before use.

Field naming convention
=======================
All request and response fields use **snake_case** on the wire
(e.g., ``project_id``, ``download_url``). Some legacy schemas keep camelCase
``alias=`` declarations for backward compatibility with the frontend; new
schemas should not introduce new aliases.
"""

from enum import StrEnum
from typing import Annotated, Any, Generic, TypeVar
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.utils.nul import nul_path

T = TypeVar("T")

RequestId = Annotated[
    UUID | None,
    Field(
        description="The client's name for this create. Sent again with the same one, "
        "after an answer that was lost, it returns what the first request made."
    ),
]


class ApiErrorCode(StrEnum):
    """
    Canonical set of error codes returned in :class:`ErrorDetail.code`.

    Add new codes here before using them in services so the contract stays
    discoverable. Values are short SCREAMING_SNAKE strings consumed by the
    frontend to drive UX (toasts, retry hints, recovery flows).
    """

    VALIDATION_ERROR = "VALIDATION_ERROR"
    AUTHENTICATION_ERROR = "AUTHENTICATION_ERROR"
    AUTHORIZATION_ERROR = "AUTHORIZATION_ERROR"
    FORBIDDEN = "FORBIDDEN"
    NOT_FOUND = "NOT_FOUND"
    CONFLICT = "CONFLICT"
    ALREADY_MEMBER = "ALREADY_MEMBER"
    INVITATION_CLOSED = "INVITATION_CLOSED"
    LAST_MANAGER = "LAST_MANAGER"
    AI_BATCH_ALREADY_ACTIVE = "AI_BATCH_ALREADY_ACTIVE"
    BATCH_SCOPE_CHANGED = "BATCH_SCOPE_CHANGED"
    RATE_LIMIT_EXCEEDED = "RATE_LIMIT_EXCEEDED"
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"
    SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE"
    NCBI_EMAIL_NOT_CONFIGURED = "NCBI_EMAIL_NOT_CONFIGURED"
    SEARCH_TOO_LARGE = "SEARCH_TOO_LARGE"
    RANDOM_TOO_LARGE = "RANDOM_TOO_LARGE"
    STRATEGY_CHANGED = "STRATEGY_CHANGED"
    ENGINE_CHANGED = "ENGINE_CHANGED"
    MESH_HEADING_UNKNOWN = "MESH_HEADING_UNKNOWN"
    REGISTER_EXPRESSION_REFUSED = "REGISTER_EXPRESSION_REFUSED"
    SCREENING_CONFIG_FROZEN = "SCREENING_CONFIG_FROZEN"
    SCREENING_POLICY_CHANGED = "SCREENING_POLICY_CHANGED"
    SCREENING_CONFIRM_NEEDED = "SCREENING_CONFIRM_NEEDED"
    SCREENING_TOO_FEW_REVIEWERS = "SCREENING_TOO_FEW_REVIEWERS"
    SCREENING_NOT_CONFIGURED = "SCREENING_NOT_CONFIGURED"
    SCREENING_REASON_REQUIRED = "SCREENING_REASON_REQUIRED"
    SCREENING_REVIEWER_CAP = "SCREENING_REVIEWER_CAP"
    SCREENING_UNKNOWN_EXCLUSION_REASON = "SCREENING_UNKNOWN_EXCLUSION_REASON"
    SCREENING_NOT_IN_CONFLICT = "SCREENING_NOT_IN_CONFLICT"
    SCREENING_STALE_DECISIONS = "SCREENING_STALE_DECISIONS"
    SCREENING_DECISION_FINAL = "SCREENING_DECISION_FINAL"
    SCREENING_PHASE_ADVANCED = "SCREENING_PHASE_ADVANCED"
    SCREENING_NOT_LAST_ANSWER = "SCREENING_NOT_LAST_ANSWER"
    SCREENING_UNDO_CLOSED = "SCREENING_UNDO_CLOSED"
    SCREENING_DECISION_NOT_IN_PHASE = "SCREENING_DECISION_NOT_IN_PHASE"
    SCREENING_AI_NO_PROTOCOL = "SCREENING_AI_NO_PROTOCOL"
    SCREENING_AI_NOT_IN_PHASE = "SCREENING_AI_NOT_IN_PHASE"
    SCREENING_AI_OFFER_CHANGED = "SCREENING_AI_OFFER_CHANGED"
    SCREENING_AI_NOTHING_TO_RUN = "SCREENING_AI_NOTHING_TO_RUN"
    SCREENING_AI_CHECK_OPEN = "SCREENING_AI_CHECK_OPEN"
    SCREENING_AI_CHECK_NOT_READY = "SCREENING_AI_CHECK_NOT_READY"
    SCREENING_AI_CHECK_CHANGED = "SCREENING_AI_CHECK_CHANGED"
    PROTOCOL_DRAFT_ACTIVE = "PROTOCOL_DRAFT_ACTIVE"
    PROTOCOL_DRAFT_LIMIT = "PROTOCOL_DRAFT_LIMIT"
    PROTOCOL_QUESTION_LIMIT = "PROTOCOL_QUESTION_LIMIT"
    PROTOCOL_HAS_CRITERIA = "PROTOCOL_HAS_CRITERIA"
    PROTOCOL_CHANGED = "PROTOCOL_CHANGED"
    PROTOCOL_MARK_NOT_POSSIBLE = "PROTOCOL_MARK_NOT_POSSIBLE"
    PROTOCOL_FINAL = "PROTOCOL_FINAL"
    PROTOCOL_EMPTY = "PROTOCOL_EMPTY"
    DUPLICATE_GROUP_CHANGED = "DUPLICATE_GROUP_CHANGED"
    DUPLICATE_CONFIRM_NEEDED = "DUPLICATE_CONFIRM_NEEDED"
    DUPLICATE_UNDO_CLOSED = "DUPLICATE_UNDO_CLOSED"
    DUPLICATE_NOT_REMOVED = "DUPLICATE_NOT_REMOVED"
    DRAFTED_AGAIN = "DRAFTED_AGAIN"
    QUESTION_CHANGED = "QUESTION_CHANGED"
    SCREENING_BEGUN = "SCREENING_BEGUN"
    CRITERION_CHANGED = "CRITERION_CHANGED"
    ANSWER_FIRST = "ANSWER_FIRST"
    ARTICLE_REMOVED_DUPLICATE = "ARTICLE_REMOVED_DUPLICATE"
    CONSENSUS_SETTLED_MEANWHILE = "CONSENSUS_SETTLED_MEANWHILE"
    ARTICLE_NOT_IN_PROJECT = "ARTICLE_NOT_IN_PROJECT"
    STUDY_ARTICLE_ALREADY_LINKED = "STUDY_ARTICLE_ALREADY_LINKED"
    STUDY_PRIMARY_EXISTS = "STUDY_PRIMARY_EXISTS"
    STUDY_FLAG_EXISTS = "STUDY_FLAG_EXISTS"
    EXTERNAL_SERVICE_ERROR = "EXTERNAL_SERVICE_ERROR"
    AI_EXTRACTION_ERROR = "AI_EXTRACTION_ERROR"
    PDF_PROCESSING_ERROR = "PDF_PROCESSING_ERROR"
    UNEXPECTED_ERROR = "UNEXPECTED_ERROR"
    HTTP_ERROR = "HTTP_ERROR"


def refuse_nul(data: Any) -> Any:
    """``data``, or a ``ValueError`` that names where its first U+0000 sits."""
    found = nul_path(data)
    if found is not None:
        where = ".".join(str(part) for part in found).replace("\x00", "\\u0000")
        raise ValueError(f"Strings must not contain the NUL character (U+0000): {where}")
    return data


class KnownKeysOnly(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _no_more_keys_than_fields(cls, data: Any) -> Any:
        """Refused before its keys are read: pydantic keeps one error for each unknown one."""
        if isinstance(data, dict) and len(data) > len(cls.model_fields):
            raise ValueError("More fields than this object has")
        return data


class ErrorDetail(BaseModel):
    """Standardized error details."""

    code: str = Field(..., description="Error code (see ApiErrorCode)")
    message: str = Field(..., description="Error message")
    details: dict[str, Any] | None = Field(
        default=None,
        description="Additional error details",
    )


class ApiResponse(BaseModel, Generic[T]):
    """
    Standardized API response.

    Compatible with the format used by the earlier Edge Functions:
    ``{ ok: boolean, data?: T, error?: { code, message }, trace_id?: string }``

    See module docstring for HTTP-status vs envelope semantics.
    """

    ok: bool = Field(..., description="Whether the operation succeeded")
    data: T | None = Field(default=None, description="Response data")
    error: ErrorDetail | None = Field(default=None, description="Error details")
    trace_id: str | None = Field(default=None, description="Trace identifier")

    @classmethod
    def success(cls, data: T, trace_id: str | None = None) -> "ApiResponse[T]":
        """Create a success response."""
        return cls(ok=True, data=data, trace_id=trace_id)

    @classmethod
    def failure(
        cls,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        trace_id: str | None = None,
    ) -> "ApiResponse[T]":
        """Create error response.

        Generic in ``T`` so callers can do
        ``return ApiResponse.failure(...)`` inside an endpoint typed
        ``-> ApiResponse[SomeModel]`` without a type error: an envelope
        without ``data`` satisfies ``ApiResponse[T]`` because
        ``data: T | None = None`` accepts the implicit ``None``.
        """
        return cls(
            ok=False,
            error=ErrorDetail(code=code, message=message, details=details),
            trace_id=trace_id,
        )


class PaginatedResponse(BaseModel, Generic[T]):
    """Paginated response for list endpoints."""

    items: list[T] = Field(..., description="List of items")
    total: int = Field(..., description="Total number of available items")
    page: int = Field(..., description="Current page")
    page_size: int = Field(..., description="Page size")
    has_more: bool = Field(..., description="Whether more pages exist")

    @property
    def total_pages(self) -> int:
        """Total number of pages."""
        return (self.total + self.page_size - 1) // self.page_size


class HealthResponse(BaseModel):
    """Health check response."""

    status: str = Field(default="healthy")
    version: str = Field(default="0.1.0")
