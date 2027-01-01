"""Error-code taxonomy for extraction failures.

The Celery extraction task can fail in a few distinct ways the frontend wants
to surface differently (see ``ExtractionErrorCode`` for the full list). This
module turns the *exception types* the pipeline raises into a stable
``ExtractionErrorCode`` and wraps them in ``ExtractionTaskError`` so the code
survives the Celery JSON result boundary — the status endpoint reads it back
without parsing the exception repr.
"""

from __future__ import annotations

from pydantic_ai.exceptions import ModelHTTPError

from app.schemas.extraction import ExtractionErrorCode

# Default human message when a generic failure carries no usable text of its own.
_GENERIC_MESSAGE = "Section extraction failed."


class ExtractionTaskError(Exception):
    """Terminal extraction failure carrying a machine-readable code.

    Celery's result backend serializes exceptions as JSON (it stores
    ``exc.args``) and reconstructs them with ``cls(*args)``. Keeping the code
    as the first positional arg — and rebuilding ``error_code`` from it in
    ``__init__`` — lets the status endpoint recover the code after the
    worker→web round-trip, with no exception-repr parsing.
    """

    def __init__(self, error_code: ExtractionErrorCode | str, message: str = "") -> None:
        # Store the plain string value (not the enum) so the JSON-serialized
        # args stay primitive and the reconstruction is exact.
        self.error_code: str = (
            error_code.value if isinstance(error_code, ExtractionErrorCode) else str(error_code)
        )
        self.message: str = message
        super().__init__(self.error_code, message)

    def __str__(self) -> str:
        # The human-facing message, never the (code, message) tuple repr.
        return self.message or self.error_code


def classify_extraction_error(exc: BaseException) -> tuple[ExtractionErrorCode, str]:
    """Map a raised exception to ``(code, human_message)``.

    Type-based — never string-matches the exception repr. Anything without a
    known type maps to ``EXTRACTION_FAILED`` with its own message.
    """
    # Lazy import: ``app.llm.provider`` pulls in pydantic-ai model classes, and
    # this module is imported on the API process too (only for the enum/type).
    from app.llm.provider import MissingLLMKeyError
    from app.services.article_read_service import ArticleRemovedDuplicateError
    from app.services.entity_key import MissingEntityKeyError
    from app.services.extraction_run_write import (
        RUN_BUSY_MESSAGE,
        RUN_FINALIZED_MESSAGE,
        RunWriteError,
    )
    from app.services.llm_connection_service import ConnectionUnavailableError
    from app.services.llm_engine_service import EngineRetiredError

    if isinstance(exc, MissingLLMKeyError):
        # The provider message already tells the user how to fix it (BYOK key
        # or env var) — keep it verbatim.
        return ExtractionErrorCode.MISSING_API_KEY, str(exc).strip() or _GENERIC_MESSAGE

    if isinstance(exc, EngineRetiredError):
        # Roster change mid-flight (enqueue-time validation passed). The
        # message already says a manager must choose a new model.
        return ExtractionErrorCode.ENGINE_RETIRED, str(exc).strip() or _GENERIC_MESSAGE

    if isinstance(exc, ModelHTTPError) and exc.status_code == 410:
        # The upstream half of the retired signal: the provider retired a
        # model our catalogue or the connection still offers (410 Gone).
        # Same remedy as a catalogue miss — pick a new model.
        return (
            ExtractionErrorCode.ENGINE_RETIRED,
            f"The model {exc.model_name} was retired by its provider. Pick a new model.",
        )

    if isinstance(exc, ConnectionUnavailableError):
        # The ENGINE_RETIRED pattern for host-connection engines: a pinned
        # connection gone / foreign / undecryptable. The message already says
        # how to recover.
        return ExtractionErrorCode.LLM_ENDPOINT_UNAVAILABLE, str(exc).strip() or _GENERIC_MESSAGE

    if isinstance(exc, RunWriteError) and exc.run_finalized:
        # The run was finalized between enqueue and execution: same copy as
        # the kickoff's typed 409, never the raw message with the run uuid.
        return ExtractionErrorCode.RUN_FINALIZED, RUN_FINALIZED_MESSAGE

    if isinstance(exc, RunWriteError) and exc.run_busy:
        # The run entered consensus between enqueue and execution; the raw
        # message carries the run uuid, so surface the friendly copy.
        return ExtractionErrorCode.RUN_BUSY, RUN_BUSY_MESSAGE

    if isinstance(exc, ArticleRemovedDuplicateError):
        # Removed between enqueue and execution, or while the model answered:
        # the sentence every other refusal of such an article carries.
        return ExtractionErrorCode.ARTICLE_REMOVED_DUPLICATE, exc.message

    if isinstance(exc, MissingEntityKeyError):
        # Keyless repeating group: the message already names the section and the fix.
        return ExtractionErrorCode.MISSING_ENTITY_KEY, str(exc).strip() or _GENERIC_MESSAGE

    if isinstance(exc, FileNotFoundError):
        # The raw message is "No PDF for article <uuid>"; surface the friendly,
        # actionable copy the pre-async endpoint used instead.
        return ExtractionErrorCode.PDF_NOT_FOUND, "PDF not found. Upload a PDF first."

    return ExtractionErrorCode.EXTRACTION_FAILED, str(exc).strip() or _GENERIC_MESSAGE
