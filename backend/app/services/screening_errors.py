"""Errors the screening services raise for a state that refuses the request."""

from __future__ import annotations

from typing import Any

from app.core.error_handler import AppError
from app.schemas.common import ApiErrorCode


class ScreeningStateError(AppError):
    """A 409: the screening state does not allow this request."""

    def __init__(
        self, code: ApiErrorCode, message: str, details: dict[str, Any] | None = None
    ) -> None:
        super().__init__(code=code.value, message=message, status_code=409, details=details)


def not_configured() -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.SCREENING_NOT_CONFIGURED, "Screening is not set up for this project."
    )
