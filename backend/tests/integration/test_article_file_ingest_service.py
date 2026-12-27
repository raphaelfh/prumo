from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from app.services.article_file_ingest_service import ArticleFileIngestService
from app.worker.queue_health import QueueUnavailableError

_PROBE = "app.services.article_file_ingest_service.is_queue_available"


def test_enqueue_parse_at_ingest_dispatches_task():
    af_id, project_id, user_id = uuid4(), uuid4(), str(uuid4())
    with (
        patch(_PROBE, return_value=True),
        patch("app.services.article_file_ingest_service.parse_article_file_task") as task,
    ):
        task.delay.return_value = MagicMock(id="task-123")
        task_id = ArticleFileIngestService().enqueue_parse_at_ingest(
            article_file_id=af_id,
            project_id=project_id,
            user_id=user_id,
            trace_id="t-1",
        )
    assert task_id == "task-123"
    task.delay.assert_called_once_with(
        article_file_id=str(af_id),
        project_id=str(project_id),
        user_id=user_id,
        trace_id="t-1",
    )


def test_with_no_broker_nothing_is_published_and_the_caller_hears_it_at_once():
    """A publish without a broker tries again for about 20 seconds before it says so."""
    with (
        patch(_PROBE, return_value=False),
        patch("app.services.article_file_ingest_service.parse_article_file_task") as task,
        pytest.raises(QueueUnavailableError),
    ):
        ArticleFileIngestService().enqueue_parse_at_ingest(
            article_file_id=uuid4(), project_id=uuid4(), user_id="u", trace_id=None
        )
    task.delay.assert_not_called()
