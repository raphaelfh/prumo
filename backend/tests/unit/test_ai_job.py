"""What every AI job says of a failure of its engine."""

from __future__ import annotations

import pytest
from pydantic_ai.exceptions import ModelHTTPError

from app.llm.provider import MissingLLMKeyError
from app.services import ai_job
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (MissingLLMKeyError("no key"), "MISSING_API_KEY"),
        (EngineRetiredError("gone"), "ENGINE_RETIRED"),
        (ModelHTTPError(410, "m"), "ENGINE_RETIRED"),
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
        (ModelHTTPError(401, "m"), None),
        (ModelHTTPError(402, "m"), None),
        (ModelHTTPError(429, "m"), None),
        (ValueError("x"), None),
    ],
    ids=["missing_key", "retired", "410", "connection", "401", "402", "429", "value_error"],
)
def test_engine_failure_names_only_engine_problems(error: Exception, code: str | None) -> None:
    assert ai_job.engine_failure(error) == code


@pytest.mark.parametrize(
    ("error", "problem"),
    [
        (MissingCredentialError("openai"), "MISSING_API_KEY"),
        (
            MissingCredentialError("openai", reason="DEPLOYMENT_KEY_NOT_ALLOWED"),
            "MISSING_API_KEY",
        ),
        (EngineRetiredError("gone"), "ENGINE_RETIRED"),
        (EngineRetiredError("gone", own=True), "OWN_ENGINE_RETIRED"),
        (ConnectionUnavailableError("gone"), "LLM_ENDPOINT_UNAVAILABLE"),
    ],
    ids=["no_key", "deployment_key_refused", "retired", "own_retired", "connection"],
)
def test_engine_problem_tells_the_callers_own_choice_apart(
    error: MissingCredentialError | EngineRetiredError | ConnectionUnavailableError,
    problem: str,
) -> None:
    assert ai_job.engine_problem(error) == problem
