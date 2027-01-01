"""Unit tests for the extraction error-code taxonomy.

``classify_extraction_error`` maps the *types* the extraction pipeline can
raise to a stable ``ExtractionErrorCode`` (no exception-repr parsing), and
``ExtractionTaskError`` carries that code across the Celery JSON result
boundary so the status endpoint can surface specific frontend copy.
"""

from __future__ import annotations

from app.llm.provider import MissingLLMKeyError
from app.schemas.extraction import ExtractionErrorCode
from app.services.extraction_errors import (
    ExtractionTaskError,
    classify_extraction_error,
)


class TestClassifyExtractionError:
    def test_file_not_found_maps_to_pdf_not_found(self) -> None:
        code, message = classify_extraction_error(FileNotFoundError("No PDF for article 1234"))
        assert code is ExtractionErrorCode.PDF_NOT_FOUND
        # Friendly, actionable copy — not the raw "No PDF for article <uuid>".
        assert message == "PDF not found. Upload a PDF first."

    def test_finalized_run_maps_to_run_finalized(self) -> None:
        """The run was finalized between enqueue and execution: the typed code
        and the same friendly copy the kickoff 409 carries, not the raw uuid."""
        from uuid import uuid4

        from app.services.extraction_run_write import RunFinalizedError, RunWriteError

        code, message = classify_extraction_error(
            RunWriteError("x", reason="stage", run_id=uuid4(), stage="finalized")
        )
        assert code == ExtractionErrorCode.RUN_FINALIZED
        assert message == RunFinalizedError(None).message
        assert message == "The answers of this article are published. Reopen it to run AI again."

    def test_missing_llm_key_maps_to_missing_api_key(self) -> None:
        code, message = classify_extraction_error(
            MissingLLMKeyError("No OpenAI API key available: pass a BYOK key.")
        )
        assert code is ExtractionErrorCode.MISSING_API_KEY
        # The provider message is already actionable — pass it through.
        assert message == "No OpenAI API key available: pass a BYOK key."

    def test_connection_unavailable_maps_to_llm_endpoint_unavailable(self) -> None:
        """A pinned host connection gone / foreign / undecryptable mid-flight
        classifies to the typed code — never the generic EXTRACTION_FAILED
        (the ENGINE_RETIRED pattern)."""
        from app.services.llm_connection_service import ConnectionUnavailableError

        code, message = classify_extraction_error(
            ConnectionUnavailableError("The project's engine uses a custom endpoint that is gone.")
        )
        assert code is ExtractionErrorCode.LLM_ENDPOINT_UNAVAILABLE
        assert message == "The project's engine uses a custom endpoint that is gone."

    def test_missing_entity_key_maps_to_missing_entity_key(self) -> None:
        """A keyless repeating group refuses before any LLM call; the code
        lets the run form show "Entry key missing" instead of the generic
        failure, and the message already names the fix."""
        from uuid import uuid4

        from app.services.entity_key import MissingEntityKeyError

        exc = MissingEntityKeyError(uuid4(), "Final predictors")
        code, message = classify_extraction_error(exc)
        assert code is ExtractionErrorCode.MISSING_ENTITY_KEY
        assert message == str(exc)

    def test_upstream_410_maps_to_engine_retired(self) -> None:
        """A provider that retired a model still offered to the user answers
        410 Gone (Ollama Cloud: "was retired at ..."). Same outcome as a
        catalogue miss — pick a new model — never the generic failure with
        the raw ``status_code: 410, ...`` repr."""
        from pydantic_ai.exceptions import ModelHTTPError

        from app.llm.errors import is_transient_llm_error

        exc = ModelHTTPError(
            status_code=410,
            model_name="deepseek-v3.2",
            body={"error": "model 'deepseek-v3.2' was retired at 2026-07-15"},
        )
        assert not is_transient_llm_error(exc)  # precondition: fails fast, no retry
        code, message = classify_extraction_error(exc)
        assert code is ExtractionErrorCode.ENGINE_RETIRED
        assert message == "The model deepseek-v3.2 was retired by its provider. Pick a new model."

    def test_other_upstream_http_error_stays_generic(self) -> None:
        """Only 410 means retired; a 404 (unknown id, wrong host) is not."""
        from pydantic_ai.exceptions import ModelHTTPError

        exc = ModelHTTPError(status_code=404, model_name="typo-model", body=None)
        code, message = classify_extraction_error(exc)
        assert code is ExtractionErrorCode.EXTRACTION_FAILED
        assert message == str(exc)

    def test_unknown_error_maps_to_generic(self) -> None:
        code, message = classify_extraction_error(RuntimeError("llm exploded"))
        assert code is ExtractionErrorCode.EXTRACTION_FAILED
        assert message == "llm exploded"

    def test_blank_message_falls_back_to_default(self) -> None:
        code, message = classify_extraction_error(ValueError("   "))
        assert code is ExtractionErrorCode.EXTRACTION_FAILED
        assert message == "Section extraction failed."


class TestExtractionTaskError:
    def test_carries_code_and_message(self) -> None:
        err = ExtractionTaskError(ExtractionErrorCode.PDF_NOT_FOUND, "PDF not found.")
        # error_code is a plain string (enum value) so JSON args stay clean.
        assert err.error_code == "PDF_NOT_FOUND"
        assert err.message == "PDF not found."
        # str() is the human message, never the (code, message) tuple repr.
        assert str(err) == "PDF not found."

    def test_accepts_plain_string_code(self) -> None:
        err = ExtractionTaskError("MISSING_API_KEY", "no key")
        assert err.error_code == "MISSING_API_KEY"
        assert str(err) == "no key"

    def test_survives_celery_json_round_trip(self) -> None:
        """The Celery result backend serializes exceptions as JSON (exc.args)
        and reconstructs them via ``cls(*args)``. The code must survive that
        round-trip so the status endpoint can read it after worker→web."""
        from celery.backends.base import Backend

        from app.worker.celery_app import celery_app

        backend = Backend(app=celery_app, serializer="json")
        original = ExtractionTaskError(
            ExtractionErrorCode.MISSING_API_KEY, "No OpenAI API key available."
        )

        rebuilt = backend.exception_to_python(backend.prepare_exception(original))

        assert isinstance(rebuilt, ExtractionTaskError)
        assert rebuilt.error_code == "MISSING_API_KEY"
        assert str(rebuilt) == "No OpenAI API key available."
