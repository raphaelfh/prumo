"""The PubMed check handler coroutine, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import pubmed_searches as ep
from app.core.error_handler import ExternalServiceError
from app.schemas.pubmed_search import PubmedQuery, QueryWarning, SourcePreview


async def _call(monkeypatch: pytest.MonkeyPatch, answer: SourcePreview) -> Any:
    service = AsyncMock(return_value=[answer])
    monkeypatch.setattr(ep, "preview_search", service)
    project_id, user_sub = uuid4(), uuid4()
    try:
        return await ep.check_pubmed_query.__wrapped__(
            project_id=project_id,
            body=PubmedQuery(query_text="hea*"),
            request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
            db="db",
            user_sub=user_sub,
            open_client="opener",
        )
    finally:
        service.assert_awaited_once_with(
            "db",
            "hea*",
            ["pubmed"],
            0,
            project_id=project_id,
            user_id=user_sub,
            open_client="opener",
        )


async def test_the_answer_of_pubmed_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    warning = QueryWarning(code="SHORT_WILDCARD", text="hea*")

    response = await _call(
        monkeypatch,
        SourcePreview(
            source="pubmed",
            status="ok",
            count=3,
            record_ids=[],
            reading="hea",
            skipped=["x"],
            warnings=[warning],
        ),
    )

    assert response.trace_id == "t-1"
    assert response.data.model_dump() == {
        "count": 3,
        "reading": "hea",
        "skipped": ["x"],
        "warnings": [{"code": "SHORT_WILDCARD", "text": "hea*"}],
        "limit": 9_999,
    }


async def test_a_pubmed_that_failed_is_a_502(monkeypatch: pytest.MonkeyPatch) -> None:
    failed = SourcePreview(
        source="pubmed",
        status="failed",
        count=None,
        record_ids=[],
        reading=None,
        skipped=[],
        warnings=[],
    )

    with pytest.raises(ExternalServiceError) as exc:
        await _call(monkeypatch, failed)

    assert (exc.value.status_code, exc.value.message) == (
        502,
        "PubMed: did not answer. Nothing was saved.",
    )
