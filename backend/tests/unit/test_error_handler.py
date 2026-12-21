"""
Error Handler Unit Tests.
"""

from fastapi import status

from app.core.error_handler import (
    AIExtractionError,
    AppError,
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    ExternalServiceError,
    NotFoundError,
    PDFProcessingError,
    RateLimitError,
    ValidationError,
)


class TestAppError:
    """Tests for the base AppError."""

    def test_app_error_creation(self) -> None:
        """Test AppError creation."""
        error = AppError(
            code="TEST_ERROR",
            message="Test message",
            status_code=400,
            details={"key": "value"},
        )

        assert error.code == "TEST_ERROR"
        assert error.message == "Test message"
        assert error.status_code == 400
        assert error.details == {"key": "value"}
        assert str(error) == "Test message"

    def test_app_error_defaults(self) -> None:
        """Test AppError default values."""
        error = AppError(code="TEST", message="Test")

        assert error.status_code == status.HTTP_400_BAD_REQUEST
        assert error.details is None


class TestNotFoundError:
    """Tests for NotFoundError."""

    def test_not_found_error(self) -> None:
        """Test NotFoundError creation."""
        error = NotFoundError(resource="Article", resource_id="123")

        assert error.code == "NOT_FOUND"
        assert error.status_code == status.HTTP_404_NOT_FOUND
        assert error.details["resource"] == "Article"
        assert error.details["id"] == "123"

    def test_not_found_with_custom_message(self) -> None:
        """Test NotFoundError with a custom message."""
        error = NotFoundError(
            resource="Article",
            message="Article not found in project",
        )

        assert error.message == "Article not found in project"


class TestValidationError:
    """Tests for ValidationError."""

    def test_validation_error(self) -> None:
        """Test ValidationError creation."""
        error = ValidationError(
            message="Invalid field",
            field="email",
            details={"format": "email"},
        )

        assert error.code == "VALIDATION_ERROR"
        assert error.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
        assert error.details["field"] == "email"
        assert error.details["format"] == "email"


class TestAuthErrors:
    """Tests for authentication/authorization errors."""

    def test_authentication_error(self) -> None:
        """Test AuthenticationError."""
        error = AuthenticationError()

        assert error.code == "AUTHENTICATION_ERROR"
        assert error.status_code == status.HTTP_401_UNAUTHORIZED
        assert error.message == "Authentication required"

    def test_authorization_error(self) -> None:
        """Test AuthorizationError."""
        error = AuthorizationError()

        assert error.code == "AUTHORIZATION_ERROR"
        assert error.status_code == status.HTTP_403_FORBIDDEN
        assert error.message == "Permission denied"


class TestConflictError:
    """Tests for ConflictError."""

    def test_conflict_error(self) -> None:
        """Test ConflictError creation."""
        error = ConflictError(
            message="Article already exists",
            resource="Article",
        )

        assert error.code == "CONFLICT"
        assert error.status_code == status.HTTP_409_CONFLICT
        assert error.details["resource"] == "Article"


class TestRateLimitError:
    """Tests for RateLimitError."""

    def test_rate_limit_error(self) -> None:
        """Test RateLimitError creation."""
        error = RateLimitError(retry_after=60)

        assert error.code == "RATE_LIMIT_EXCEEDED"
        assert error.status_code == status.HTTP_429_TOO_MANY_REQUESTS
        assert error.details["retry_after"] == 60


class TestExternalServiceError:
    """Tests for ExternalServiceError."""

    def test_external_service_error(self) -> None:
        """Test ExternalServiceError creation."""
        error = ExternalServiceError(
            service="OpenAI",
            message="API timeout",
            details={"timeout": 30},
        )

        assert error.code == "EXTERNAL_SERVICE_ERROR"
        assert error.status_code == status.HTTP_502_BAD_GATEWAY
        assert "OpenAI" in error.message
        assert error.details["service"] == "OpenAI"


class TestPDFProcessingError:
    """Tests for PDFProcessingError."""

    def test_pdf_processing_error(self) -> None:
        """Test PDFProcessingError creation."""
        error = PDFProcessingError(
            message="PDF corrompido",
            details={"page": 5},
        )

        assert error.code == "PDF_PROCESSING_ERROR"
        assert error.status_code == status.HTTP_400_BAD_REQUEST


class TestAIExtractionError:
    """Tests for AIExtractionError."""

    def test_ai_extraction_error(self) -> None:
        """Test AIExtractionError creation."""
        error = AIExtractionError(
            message="Extraction failed",
            model="gpt-4o-mini",
        )

        assert error.code == "AI_EXTRACTION_ERROR"
        assert error.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert error.details["model"] == "gpt-4o-mini"
