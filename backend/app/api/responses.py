"""Response bodies several endpoints answer the same way."""

from __future__ import annotations

from fastapi import status
from fastapi.responses import JSONResponse

from app.schemas.common import ApiResponse


def queue_unavailable_response(trace_id: str) -> JSONResponse:
    """THE 503 an endpoint answers when the background queue did not answer its probe."""
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content=ApiResponse.failure(
            code="SERVICE_UNAVAILABLE",
            message="Background extraction queue is unavailable. Please try again later.",
            trace_id=trace_id,
        ).model_dump(),
    )
