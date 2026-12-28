"""The Zotero action handler coroutine, called directly.

Lines driven through httpx ASGITransport register no coverage, so the handler
(``__wrapped__`` strips ``@limiter.limit``) needs a direct call. The services,
the role predicates and the Celery tasks are faked;
``tests/integration/test_import_role_gates.py`` drives the gate unmocked.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import pubmed_import
from app.api.v1.endpoints import zotero_import as ep
from app.core.error_handler import AuthorizationError
from app.schemas.search_run import ImportSearch
from app.worker.off_loop import QueueNotAnsweringError

_handler = ep.zotero_action.__wrapped__

PROJECT = uuid4()
CALLER = str(uuid4())
SOURCE_RUN = uuid4()
NEW_RUN = uuid4()
SEARCH = uuid4()

IMPORT_ACTIONS = [
    (
        ep.ZoteroAction.SYNC_COLLECTION,
        {"projectId": str(PROJECT), "collectionKey": "ABC"},
        "import_zotero_collection_task",
    ),
    (
        ep.ZoteroAction.SYNC_RETRY_FAILED,
        {"syncRunId": str(SOURCE_RUN)},
        "retry_failed_zotero_sync_task",
    ),
]


class _Harness:
    """The fakes one handler call sees."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.db = SimpleNamespace(commit=AsyncMock())
        self.service = SimpleNamespace(
            create_sync_run=AsyncMock(return_value=SimpleNamespace(id=NEW_RUN, search_run_id=None)),
            get_sync_status=AsyncMock(
                return_value=SimpleNamespace(
                    id=SOURCE_RUN,
                    project_id=PROJECT,
                    source_collection_key="ABC",
                    search_run_id=SEARCH,
                )
            ),
        )
        self.is_member = AsyncMock(return_value=True)
        self.is_reviewer = AsyncMock(return_value=True)
        self.publish = AsyncMock()
        self.mark_failed = AsyncMock(return_value="failed")
        monkeypatch.setattr(pubmed_import, "publish", self.publish)
        monkeypatch.setattr(
            pubmed_import,
            "PubmedImportService",
            lambda _db: SimpleNamespace(mark_failed=self.mark_failed),
        )
        monkeypatch.setattr(ep, "ZoteroService", MagicMock())
        monkeypatch.setattr(ep, "ZoteroImportService", lambda **_: self.service)
        monkeypatch.setattr(ep, "create_storage_adapter", MagicMock())
        monkeypatch.setattr(ep, "is_project_member", self.is_member)
        monkeypatch.setattr(ep, "is_project_reviewer", self.is_reviewer)

    async def call(self, action: ep.ZoteroAction, body: dict[str, Any]) -> Any:
        return await _handler(
            request=SimpleNamespace(state=SimpleNamespace(trace_id="trace-1")),
            action=action,
            db=self.db,
            user=SimpleNamespace(sub=CALLER),
            supabase=MagicMock(),
            body=body,
        )


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch) -> _Harness:
    return _Harness(monkeypatch)


@pytest.mark.parametrize(("action", "body", "task"), IMPORT_ACTIONS, ids=["sync", "retry"])
async def test_a_viewer_is_refused_before_any_run(
    harness: _Harness,
    action: ep.ZoteroAction,
    body: dict[str, Any],
    task: str,  # noqa: ARG001
) -> None:
    harness.is_reviewer.return_value = False

    with pytest.raises(HTTPException) as exc_info:
        await harness.call(action, body)

    # The route turns the AuthorizationError into its HTTP form.
    assert isinstance(exc_info.value.__cause__, AuthorizationError)
    assert (exc_info.value.status_code, exc_info.value.detail) == (403, "Reviewer role required")
    harness.service.create_sync_run.assert_not_awaited()
    harness.publish.assert_not_awaited()


@pytest.mark.parametrize(("action", "body", "task"), IMPORT_ACTIONS, ids=["sync", "retry"])
async def test_a_reviewer_reaches_the_task(
    harness: _Harness, action: ep.ZoteroAction, body: dict[str, Any], task: str
) -> None:
    response = await harness.call(action, body)

    assert response.status_code == 202
    harness.is_reviewer.assert_awaited_once_with(harness.db, PROJECT, CALLER)
    harness.publish.assert_awaited_once()
    assert harness.publish.await_args.args == (getattr(ep, task),)


@pytest.mark.parametrize(("action", "body", "task"), IMPORT_ACTIONS, ids=["sync", "retry"])
async def test_a_run_that_cannot_be_queued_is_failed_and_503(
    harness: _Harness,
    action: ep.ZoteroAction,
    body: dict[str, Any],
    task: str,  # noqa: ARG001
) -> None:
    """The run is committed before the publish: ``pending`` would be for ever."""
    harness.publish.side_effect = QueueNotAnsweringError

    with pytest.raises(HTTPException) as exc_info:
        await harness.call(action, body)

    assert exc_info.value.status_code == 503
    harness.mark_failed.assert_awaited_once_with(
        project_id=PROJECT, sync_run_id=NEW_RUN, unstarted=True
    )
    assert harness.db.commit.await_count == 2


@pytest.mark.parametrize(
    "search", [None, {"source": "embase", "searched_on": "2026-03-01"}], ids=["none", "named"]
)
async def test_a_sync_passes_its_search_to_the_run(
    harness: _Harness, search: dict[str, str] | None
) -> None:
    body = {"projectId": str(PROJECT), "collectionKey": "ABC", "search": search}

    await harness.call(ep.ZoteroAction.SYNC_COLLECTION, body)

    harness.service.create_sync_run.assert_awaited_once_with(
        project_id=PROJECT,
        collection_key="ABC",
        search=None if search is None else ImportSearch.model_validate(search),
    )


@pytest.mark.parametrize("search_run_id", [None, SEARCH], ids=["none", "named"])
async def test_a_started_sync_answers_the_search_it_was_tied_to(
    harness: _Harness, search_run_id: UUID | None
) -> None:
    """A browser that sent a search reads here whether it was saved."""
    harness.service.create_sync_run.return_value.search_run_id = search_run_id

    response = await harness.call(
        ep.ZoteroAction.SYNC_COLLECTION, {"projectId": str(PROJECT), "collectionKey": "ABC"}
    )

    data = json.loads(response.body)["data"]
    assert data["syncRunId"] == str(NEW_RUN)
    assert "searchRunId" in data
    assert data["searchRunId"] == (str(search_run_id) if search_run_id else None)


async def test_a_retry_names_its_source_run(harness: _Harness) -> None:
    await harness.call(ep.ZoteroAction.SYNC_RETRY_FAILED, {"syncRunId": str(SOURCE_RUN)})

    harness.service.create_sync_run.assert_awaited_once()
    asked = harness.service.create_sync_run.await_args.kwargs
    assert (asked["project_id"], asked["collection_key"]) == (PROJECT, "ABC")
    assert (asked["retry_of"].id, asked["retry_of"].search_run_id) == (SOURCE_RUN, SEARCH)


@pytest.mark.parametrize(
    ("summary", "truncated_at", "error_code"),
    [
        ({"truncated_at": 1000}, 1000, None),
        ({"error_code": "ZOTERO_PAGE_FAILED"}, None, "ZOTERO_PAGE_FAILED"),
        ({"error_code": "IMPORT_STALE"}, None, "IMPORT_STALE"),
        ({"error_code": "NCBI_UNAVAILABLE"}, None, None),
        (None, None, None),
    ],
    ids=["cut", "page", "used-up", "foreign-code", "none"],
)
async def test_sync_status_returns_the_cut_and_the_error(
    harness: _Harness,
    summary: dict[str, Any] | None,
    truncated_at: int | None,
    error_code: str | None,
) -> None:
    harness.service.get_sync_status.return_value = SimpleNamespace(
        id=SOURCE_RUN,
        project_id=PROJECT,
        status="completed",
        total_received=1,
        persisted=1,
        updated=0,
        skipped=0,
        failed=0,
        removed_at_source=0,
        reactivated=0,
        started_at=datetime.now(UTC),
        completed_at=None,
        failure_summary=summary,
    )

    response = await harness.call(ep.ZoteroAction.SYNC_STATUS, {"syncRunId": str(SOURCE_RUN)})

    data = response.data
    assert (data.truncated_at, data.error_code) == (truncated_at, error_code)
