"""The server owns the extraction engine: a client cannot choose it.

The frontend is not the only client, so the schemas a client can reach set
``extra='forbid'``: a ``model`` key is refused with a loud 422, never dropped in
silence and never passed on to ``build_model()``.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas.extraction import (
    ExtractionOptions,
    SectionExtractionRequest,
)

_IDS = {
    "projectId": "ffffffff-9999-0001-0000-000000000001",
    "articleId": "ffffffff-9999-0002-0000-0000000009c1",
    "templateId": "ffffffff-9999-0003-0000-000000000001",
}


def test_the_section_request_rejects_a_client_supplied_model() -> None:
    assert "model" not in SectionExtractionRequest.model_fields

    with pytest.raises(ValidationError) as exc:
        SectionExtractionRequest(
            **_IDS,
            entityTypeId="ffffffff-9999-0004-0000-000000000001",
            model="gpt-5",  # type: ignore[call-arg]
        )

    assert exc.value.errors()[0]["type"] == "extra_forbidden"


def test_the_worker_rebuild_of_a_current_payload_still_validates() -> None:
    """The other half of the forbid trade: `forbid` must reject smuggled keys
    WITHOUT breaking the Celery round-trip for payloads the current web
    process actually enqueues. This is the replay the deferral protected."""
    payload = SectionExtractionRequest(
        **_IDS,
        entityTypeId="ffffffff-9999-0004-0000-000000000001",
    )
    rebuilt = SectionExtractionRequest(**payload.model_dump(mode="json"))
    assert rebuilt == payload


def test_extraction_options_reject_a_client_supplied_model() -> None:
    assert "model" not in ExtractionOptions.model_fields

    with pytest.raises(ValidationError) as exc:
        ExtractionOptions(model="gpt-5")  # type: ignore[call-arg]

    assert exc.value.errors()[0]["type"] == "extra_forbidden"
