"""Queuing the sweeps: bounded publish, batches, and a broker outage that never raises."""

from unittest.mock import patch
from uuid import uuid4

import pytest

from app.services import article_storage_sweep_service as svc
from app.worker.tasks import storage_sweep_tasks as tasks


def test_a_sweep_is_published_without_publish_retries() -> None:
    pid, aid = uuid4(), uuid4()
    with patch.object(tasks.sweep_unregistered_objects_task, "apply_async") as publish:
        svc.enqueue_storage_sweep(project_id=pid, article_id=aid)
    publish.assert_called_once_with(args=(str(pid), str(aid)), retry=False)


def test_deleted_articles_are_queued_in_batches_without_publish_retries() -> None:
    pid = uuid4()
    ids = [uuid4() for _ in range(250)]
    with patch.object(tasks.cleanup_deleted_articles_task, "apply_async") as publish:
        svc.enqueue_deleted_article_cleanup(project_id=pid, article_ids=ids)
    sizes = [len(c.kwargs["args"][1]) for c in publish.call_args_list]
    assert sizes == [svc.CLEANUP_BATCH, svc.CLEANUP_BATCH, 50]
    assert svc.CLEANUP_BATCH == 100
    assert all(c.kwargs["retry"] is False for c in publish.call_args_list)
    flat = [i for c in publish.call_args_list for i in c.kwargs["args"][1]]
    assert flat == [str(i) for i in ids]


def test_a_broker_outage_stops_the_batches_and_never_raises() -> None:
    with patch.object(
        tasks.cleanup_deleted_articles_task, "apply_async", side_effect=OSError("redis down")
    ) as publish:
        svc.enqueue_deleted_article_cleanup(
            project_id=uuid4(), article_ids=[uuid4() for _ in range(250)]
        )
    assert publish.call_count == 1  # no point retrying 2 more times against a dead broker


def test_no_deleted_articles_queue_nothing() -> None:
    with patch.object(tasks.cleanup_deleted_articles_task, "apply_async") as publish:
        svc.enqueue_deleted_article_cleanup(project_id=uuid4(), article_ids=[])
    publish.assert_not_called()


@pytest.mark.parametrize("limit", [tasks._SOFT_TIME_LIMIT_SECONDS_CLEANUP])
def test_a_batch_fits_the_soft_time_limit(limit: int) -> None:
    # 100 articles x at most 1.5 s each (list + registered-key read + delete) = 150 s < 240 s.
    assert limit > svc.CLEANUP_BATCH * 1.5
