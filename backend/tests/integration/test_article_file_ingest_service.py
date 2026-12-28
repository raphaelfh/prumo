from unittest.mock import AsyncMock, patch
from uuid import uuid4

from app.services.article_file_ingest_service import ArticleFileIngestService
from app.worker.tasks.parsing_tasks import parse_article_file_task


async def test_enqueue_parse_at_ingest_dispatches_task():
    af_id, project_id, user_id = uuid4(), uuid4(), str(uuid4())
    with patch(
        "app.services.article_file_ingest_service.publish", new=AsyncMock(return_value="task-123")
    ) as publish:
        task_id = await ArticleFileIngestService().enqueue_parse_at_ingest(
            article_file_id=af_id,
            project_id=project_id,
            user_id=user_id,
            trace_id="t-1",
        )
    assert task_id == "task-123"
    publish.assert_awaited_once_with(
        parse_article_file_task,
        kwargs={
            "article_file_id": str(af_id),
            "project_id": str(project_id),
            "user_id": user_id,
            "trace_id": "t-1",
        },
    )
