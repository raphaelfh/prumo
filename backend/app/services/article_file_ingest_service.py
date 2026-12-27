"""Single parse-at-ingest hook for ALL ingest routes.

Every code path that creates an ArticleFile (Zotero today, direct-upload and
future routes) MUST call enqueue_parse_at_ingest immediately after the row is
created. This is the only sanctioned way to trigger parsing at ingest; the
per-project parser preference is resolved inside the Celery task
(single source of truth), so this hook stays route-agnostic.
"""

from __future__ import annotations

from uuid import UUID

from app.worker.queue_health import QueueUnavailableError, is_queue_available
from app.worker.tasks.parsing_tasks import parse_article_file_task


class ArticleFileIngestService:
    """Thin enqueue wrapper — no DB session, route-agnostic."""

    def enqueue_parse_at_ingest(
        self,
        *,
        article_file_id: UUID,
        project_id: UUID,
        user_id: str,
        trace_id: str | None,
    ) -> str:
        """Enqueue parse_article_file_task for a freshly created ArticleFile.

        Blocking, so the API calls it through ``asyncio.to_thread``. The probe comes first
        because its timeouts are short: with the broker away, a publish tries again for
        about 20 seconds before it raises.

        Returns:
            The Celery task id.

        Raises:
            QueueUnavailableError: the broker did not answer; nothing was published.
        """
        if not is_queue_available():
            raise QueueUnavailableError("the queue did not answer")
        async_result = parse_article_file_task.delay(
            article_file_id=str(article_file_id),
            project_id=str(project_id),
            user_id=user_id,
            trace_id=trace_id,
        )
        return async_result.id
