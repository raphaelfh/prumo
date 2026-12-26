"""A Zotero run whose task fails for the last time ends for the person who waits, on real rows."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article_author import ArticleSyncRun
from app.services.zotero_import_service import ZoteroImportService
from app.worker.tasks import import_tasks
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import throwaway_project


@pytest.mark.parametrize("task_name", ["import", "retry"])
async def test_the_pending_run_is_failed(
    session_factory: async_sessionmaker[AsyncSession], task_name: str
) -> None:
    user = str(SEED.primary_profile)
    async with throwaway_project(session_factory) as project_id:
        async with session_factory() as db:
            service = ZoteroImportService(db=db, user_id=user, storage=MagicMock(), trace_id="t")
            run = await service.create_sync_run(project_id=project_id, collection_key="ABC")
            await db.commit()
        run_id: UUID = run.id
        kwargs = {"project_id": str(project_id), "user_id": user, "sync_run_id": str(run_id)}
        if task_name == "import":
            task = import_tasks.import_zotero_collection_task
            kwargs["collection_key"] = "ABC"
        else:
            task = import_tasks.retry_failed_zotero_sync_task
            kwargs["source_sync_run_id"] = str(run_id)
        broken = AsyncMock(side_effect=RuntimeError("boom"))
        with (
            patch.object(ZoteroImportService, "import_collection", broken),
            patch.object(ZoteroImportService, "retry_failed_items", broken),
            patch("app.core.factories.create_storage_adapter", return_value=MagicMock()),
            patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
            patch.object(import_tasks, "request_check_after_import", AsyncMock()),
        ):
            result = await asyncio.to_thread(task.apply, kwargs=kwargs, retries=task.max_retries)
        assert isinstance(result.result, RuntimeError)

        async with session_factory() as db:
            ended = await db.get(ArticleSyncRun, run_id)
            assert ended is not None
            assert ended.status == "failed"
            assert ended.failure_summary == {"error_code": "IMPORT_STALE"}
            assert ended.completed_at is not None
