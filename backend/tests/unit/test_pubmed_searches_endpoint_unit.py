"""The PubMed search handler coroutines, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so each
handler's own body needs a direct call.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import pubmed_searches as ep
from app.core.error_handler import ExternalServiceError
from app.schemas.pubmed_search import (
    PubmedQuery,
    PubmedRecord,
    PubmedRecordsQuery,
    PubmedRecordsRead,
    PubmedRunQuery,
    QueryWarning,
    SourcePreview,
)
from app.services.search.queued_run import QueuedImport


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


async def test_the_records_of_a_page_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    record = PubmedRecord(
        pmid="1", title="T", journal=None, year=2025, abstract=None, mesh=["Sepsis"], doi=None
    )
    service = AsyncMock(return_value=PubmedRecordsRead(count=31, records=[record], not_shown=2))
    monkeypatch.setattr(ep, "read_records", service)
    project_id, user_sub = uuid4(), uuid4()

    response = await ep.read_pubmed_records.__wrapped__(
        project_id=project_id,
        body=PubmedRecordsQuery(query_text="asthma", order="random", page=3),
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        db="db",
        user_sub=user_sub,
        open_client="opener",
        cache="cache",
    )

    service.assert_awaited_once_with(
        "db",
        "asthma",
        "random",
        3,
        project_id=project_id,
        user_id=user_sub,
        open_client="opener",
        cache="cache",
    )
    assert (response.ok, response.trace_id) == (True, "t-1")
    assert response.data.model_dump() == {
        "count": 31,
        "records": [
            {
                "pmid": "1",
                "title": "T",
                "journal": None,
                "year": 2025,
                "abstract": None,
                "mesh": ["Sepsis"],
                "doi": None,
            }
        ],
        "not_shown": 2,
    }


@pytest.mark.parametrize("route", ["run", "retry"])
@pytest.mark.parametrize(("queued", "import_status"), [(True, "pending"), (False, "failed")])
async def test_a_saved_import_is_queued_or_said_to_have_failed(
    monkeypatch: pytest.MonkeyPatch, route: str, queued: bool, import_status: str
) -> None:
    saved = QueuedImport(
        search_id=uuid4(), sync_run_id=uuid4(), count=2, source="pubmed", ids=["1", "2"]
    )
    service, enqueue = AsyncMock(return_value=saved), AsyncMock(return_value=queued)
    monkeypatch.setattr(ep, "enqueue_import", enqueue)
    project_id, user_sub, today = uuid4(), uuid4(), datetime.now(UTC).date()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
    common: dict[str, Any] = {
        "project_id": project_id,
        "request": request,
        "db": "db",
        "user_sub": user_sub,
    }

    if route == "run":
        monkeypatch.setattr(ep, "run_pubmed_search", service)
        response = await ep.run_pubmed_query.__wrapped__(
            body=PubmedRunQuery(query_text="asthma", searched_on=today, strategy_version=3),
            open_client="opener",
            **common,
        )
        service.assert_awaited_once_with(
            "db",
            project_id=project_id,
            user_id=user_sub,
            query="asthma",
            searched_on=today,
            strategy_version=3,
            open_client="opener",
        )
    else:
        monkeypatch.setattr(ep, "retry_search", service)
        response = await ep.retry_pubmed_import.__wrapped__(search_run_id=saved.search_id, **common)
        service.assert_awaited_once_with(
            "db", project_id=project_id, user_id=user_sub, search_run_id=saved.search_id
        )

    enqueue.assert_awaited_once_with(
        "db",
        project_id=project_id,
        sync_run_id=saved.sync_run_id,
        source="pubmed",
        ids=["1", "2"],
        trace_id="t-1",
    )
    assert response.trace_id == "t-1"
    assert response.data.model_dump() == {
        "search_id": saved.search_id,
        "sync_run_id": saved.sync_run_id,
        "count": 2,
        "import_status": import_status,
    }


async def test_a_run_that_could_not_be_failed_is_told_as_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved = QueuedImport(
        search_id=uuid4(), sync_run_id=uuid4(), count=1, source="pubmed", ids=["1"]
    )
    monkeypatch.setattr(ep, "retry_search", AsyncMock(return_value=saved))
    monkeypatch.setattr(ep, "enqueue_import", AsyncMock(side_effect=OSError("database gone")))

    response = await ep.retry_pubmed_import.__wrapped__(
        project_id=uuid4(),
        search_run_id=saved.search_id,
        request=SimpleNamespace(state=SimpleNamespace()),
        db="db",
        user_sub=uuid4(),
    )

    assert (response.data.sync_run_id, response.data.import_status) == (saved.sync_run_id, "failed")


async def test_zero_results_queue_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    saved = QueuedImport(search_id=uuid4(), sync_run_id=None, count=0, source="pubmed", ids=[])
    enqueue = AsyncMock()
    monkeypatch.setattr(ep, "run_pubmed_search", AsyncMock(return_value=saved))
    monkeypatch.setattr(ep, "enqueue_import", enqueue)

    response = await ep.run_pubmed_query.__wrapped__(
        project_id=uuid4(),
        body=PubmedRunQuery(query_text="asthma"),
        request=SimpleNamespace(state=SimpleNamespace()),
        db="db",
        user_sub=uuid4(),
        open_client="opener",
    )

    enqueue.assert_not_awaited()
    assert response.data.model_dump() == {
        "search_id": saved.search_id,
        "sync_run_id": None,
        "count": 0,
        "import_status": None,
    }
