from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_sync_collection_rejects_non_member(client: AsyncClient) -> None:
    with patch(
        "app.api.v1.endpoints.zotero_import.is_project_member",
        AsyncMock(return_value=False),
    ):
        response = await client.post(
            "/api/v1/zotero/sync-collection",
            json={"projectId": str(uuid4()), "collectionKey": "ABC"},
        )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_sync_status_returns_404_for_unknown_run(client: AsyncClient) -> None:
    with patch("app.api.v1.endpoints.zotero_import.ZoteroImportService") as service_cls:
        service = MagicMock()
        service.get_sync_status = AsyncMock(return_value=None)
        service_cls.return_value = service

        response = await client.post(
            "/api/v1/zotero/sync-status",
            json={"syncRunId": str(uuid4())},
        )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_sync_item_result_returns_items(client: AsyncClient) -> None:
    run = MagicMock()
    run.id = uuid4()
    run.project_id = uuid4()
    run.status = "completed"
    run.total_received = 1
    run.persisted = 1
    run.updated = 0
    run.skipped = 0
    run.failed = 0
    run.removed_at_source = 0
    run.reactivated = 0
    run.started_at = None
    run.completed_at = None

    event = MagicMock()
    event.zotero_item_key = "A"
    event.article_id = uuid4()
    event.status = "success"
    event.error_code = None
    event.error_message = None
    event.authority_rule_applied = "source_parity_wins"
    event.processed_at = "2026-03-28T00:00:00Z"

    with (
        patch("app.api.v1.endpoints.zotero_import.ZoteroImportService") as service_cls,
        # The endpoint re-checks project membership before returning results.
        patch(
            "app.api.v1.endpoints.zotero_import.is_project_member",
            AsyncMock(return_value=True),
        ),
    ):
        service = MagicMock()
        service.get_sync_status = AsyncMock(return_value=run)
        service.get_sync_item_results = AsyncMock(return_value=([event], 1))
        service_cls.return_value = service

        response = await client.post(
            "/api/v1/zotero/sync-item-result",
            json={"syncRunId": str(uuid4()), "offset": 0, "limit": 10},
        )
    assert response.status_code == 200
    data = response.json()
    assert data["ok"] is True
    assert data["data"]["total"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("summary", "truncated_at"), [({"truncated_at": 1000}, 1000), (None, None)]
)
async def test_sync_status_returns_the_cut_and_the_error(
    client: AsyncClient, summary: dict[str, int] | None, truncated_at: int | None
) -> None:
    run = SimpleNamespace(
        id=uuid4(),
        project_id=uuid4(),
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
    with (
        patch("app.api.v1.endpoints.zotero_import.ZoteroImportService") as service_cls,
        patch(
            "app.api.v1.endpoints.zotero_import.is_project_member",
            AsyncMock(return_value=True),
        ),
    ):
        service_cls.return_value.get_sync_status = AsyncMock(return_value=run)
        response = await client.post("/api/v1/zotero/sync-status", json={"syncRunId": str(run.id)})

    assert response.status_code == 200
    data = response.json()["data"]
    assert (data["truncatedAt"], data["errorCode"]) == (truncated_at, None)
