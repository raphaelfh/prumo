"""
Centralized error handler.

Defines the custom exceptions and the API exception handlers.
"""

from typing import Any

from fastapi import HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.logging import get_logger
from app.core.redaction import cleaned_errors, logged_path

logger = get_logger(__name__)


# =================== CUSTOM EXCEPTIONS ===================


class AppError(Exception):
    """
    Base application exception.

    All custom exceptions must inherit from this class.
    """

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = status.HTTP_400_BAD_REQUEST,
        details: dict[str, Any] | None = None,
    ):
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details
        super().__init__(message)


class NotFoundError(AppError):
    """Recurso not found."""

    def __init__(
        self,
        resource: str,
        resource_id: str | None = None,
        message: str | None = None,
    ):
        super().__init__(
            code="NOT_FOUND",
            message=message or f"{resource} not found",
            status_code=status.HTTP_404_NOT_FOUND,
            details={"resource": resource, "id": resource_id},
        )


class ValidationError(AppError):
    """Validation error."""

    def __init__(
        self,
        message: str,
        field: str | None = None,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(
            code="VALIDATION_ERROR",
            message=message,
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            details={"field": field, **(details or {})},
        )


class AuthenticationError(AppError):
    """Authentication error."""

    def __init__(self, message: str = "Authentication required"):
        super().__init__(
            code="AUTHENTICATION_ERROR",
            message=message,
            status_code=status.HTTP_401_UNAUTHORIZED,
        )


class AuthorizationError(AppError):
    """Authorization error."""

    def __init__(self, message: str = "Permission denied"):
        super().__init__(
            code="AUTHORIZATION_ERROR",
            message=message,
            status_code=status.HTTP_403_FORBIDDEN,
        )


class ConflictError(AppError):
    """Data conflict."""

    def __init__(
        self,
        message: str,
        resource: str | None = None,
    ):
        super().__init__(
            code="CONFLICT",
            message=message,
            status_code=status.HTTP_409_CONFLICT,
            details={"resource": resource} if resource else None,
        )


class RateLimitError(AppError):
    """Rate limit exceeded."""

    def __init__(
        self,
        message: str = "Rate limit exceeded",
        retry_after: int | None = None,
    ):
        super().__init__(
            code="RATE_LIMIT_EXCEEDED",
            message=message,
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after": retry_after} if retry_after else None,
        )


class ExternalServiceError(AppError):
    """Error in an external service (OpenAI, Zotero, etc.)."""

    def __init__(
        self,
        service: str,
        message: str,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(
            code="EXTERNAL_SERVICE_ERROR",
            message=f"{service}: {message}",
            status_code=status.HTTP_502_BAD_GATEWAY,
            details={"service": service, **(details or {})},
        )


class PDFProcessingError(AppError):
    """Error while processing a PDF."""

    def __init__(
        self,
        message: str,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(
            code="PDF_PROCESSING_ERROR",
            message=message,
            status_code=status.HTTP_400_BAD_REQUEST,
            details=details,
        )


class AIExtractionError(AppError):
    """Error during AI extraction."""

    def __init__(
        self,
        message: str,
        model: str | None = None,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(
            code="AI_EXTRACTION_ERROR",
            message=message,
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            details={"model": model, **(details or {})},
        )


# =================== EXCEPTION HANDLERS ===================


async def app_error_handler(request: Request, exc: AppError) -> JSONResponse:
    """Handler for AppError exceptions."""
    trace_id = getattr(request.state, "trace_id", None)

    logger.warning(
        "app_error",
        trace_id=trace_id,
        code=exc.code,
        message=exc.message,
        status_code=exc.status_code,
        path=logged_path(request),
    )

    return JSONResponse(
        status_code=exc.status_code,
        content={
            "ok": False,
            "error": {
                "code": exc.code,
                "message": exc.message,
                "details": exc.details,
            },
            "trace_id": trace_id,
        },
    )


async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    """Handler for FastAPI HTTPException."""
    trace_id = getattr(request.state, "trace_id", None)

    logger.warning(
        "http_exception",
        trace_id=trace_id,
        status_code=exc.status_code,
        detail=exc.detail,
        path=logged_path(request),
    )

    return JSONResponse(
        status_code=exc.status_code,
        content={
            "ok": False,
            "error": {
                "code": "HTTP_ERROR",
                "message": str(exc.detail),
            },
            "trace_id": trace_id,
        },
    )


# Of one 422: a body can hold a fault per item, and each one is answered and logged.
MAX_LISTED_ERRORS = 50


async def request_validation_error_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Handler for FastAPI request-validation errors (422).

    The framework default answers ``{"detail": [...]}`` — outside the
    ``ApiResponse`` envelope and logged nowhere — so the typed frontend
    client can only say "Unknown error" and the server keeps no trace.
    That mute shape is how the template-publish double-stringify outage
    went undiagnosed. The envelope's ``message`` names the first offending
    location; the per-field list survives in ``details.errors``, up to its first
    ``MAX_LISTED_ERRORS``.

    ``input`` is dropped from every error, and that is load-bearing rather
    than tidiness: for a ``missing``-type error Pydantic sets ``input`` to
    the WHOLE submitted body, so a request that omits one field of an
    endpoint carrying ``api_key`` would echo that key verbatim into the logs
    and back down the wire. Dropping the field closes the class outright —
    an allowlist of secret-ish names is one new field away from leaking
    again. The answer keeps ``type``/``loc``/``msg``; the log line, which reaches
    the trace, keeps only the cleaned ``type`` and ``loc``.
    """
    trace_id = getattr(request.state, "trace_id", None)
    # jsonable_encoder because ``loc`` can carry non-str parts, and the
    # values must survive json.dumps below.
    found = exc.errors()
    errors = [
        jsonable_encoder({"type": err.get("type"), "loc": err.get("loc"), "msg": err.get("msg")})
        for err in found[:MAX_LISTED_ERRORS]
    ]

    logger.warning(
        "request_validation_error",
        trace_id=trace_id,
        errors=cleaned_errors(request.app, errors),
        path=logged_path(request),
    )

    first = errors[0] if errors else {}
    loc = ".".join(str(part) for part in first.get("loc", [])) or "request"
    message = f"{loc}: {first.get('msg', 'Invalid request')}"
    if len(found) > 1:
        message += f" (+{len(found) - 1} more)"

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "ok": False,
            "error": {
                "code": "VALIDATION_ERROR",
                "message": message,
                "details": {"errors": errors},
            },
            "trace_id": trace_id,
        },
    )


async def generic_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Handler for unhandled exceptions."""
    trace_id = getattr(request.state, "trace_id", None)

    logger.error(
        "unhandled_exception",
        trace_id=trace_id,
        error=str(exc),
        error_type=type(exc).__name__,
        path=logged_path(request),
        exc_info=True,
    )

    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "ok": False,
            "error": {
                "code": "INTERNAL_ERROR",
                "message": "An unexpected error occurred",
            },
            "trace_id": trace_id,
        },
    )


def register_exception_handlers(app: Any) -> None:
    """
    Register all exception handlers on the application.

    Args:
        app: FastAPI instance.
    """
    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(HTTPException, http_exception_handler)
    app.add_exception_handler(RequestValidationError, request_validation_error_handler)
    app.add_exception_handler(Exception, generic_exception_handler)
