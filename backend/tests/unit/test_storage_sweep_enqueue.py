"""Queuing the sweeps: bounded publish, batches, and a broker outage that never raises."""

from collections.abc import Generator
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.services import article_storage_sweep_service as svc
from app.worker.tasks import storage_sweep_tasks as tasks


@pytest.fixture
def publish() -> Generator[AsyncMock, None, None]:
    with patch("app.worker.publish.publish", new=AsyncMock()) as published:
        yield published


async def test_a_sweep_is_published(publish: AsyncMock) -> None:
    pid, aid = uuid4(), uuid4()
    await svc.enqueue_storage_sweep(project_id=pid, article_id=aid)
    publish.assert_awaited_once_with(tasks.sweep_unregistered_objects_task, (str(pid), str(aid)))


async def test_deleted_articles_are_queued_in_batches(publish: AsyncMock) -> None:
    pid = uuid4()
    ids = [uuid4() for _ in range(250)]
    await svc.enqueue_deleted_article_cleanup(project_id=pid, article_ids=ids)
    batches = [c.args[1][1] for c in publish.await_args_list]
    assert [len(batch) for batch in batches] == [svc.CLEANUP_BATCH, svc.CLEANUP_BATCH, 50]
    assert svc.CLEANUP_BATCH == 100
    assert [i for batch in batches for i in batch] == [str(i) for i in ids]


async def test_a_broker_outage_stops_the_batches_and_never_raises(publish: AsyncMock) -> None:
    publish.side_effect = OSError("redis down")
    await svc.enqueue_deleted_article_cleanup(
        project_id=uuid4(), article_ids=[uuid4() for _ in range(250)]
    )
    assert publish.await_count == 1  # no point retrying 2 more times against a dead broker


async def test_no_deleted_articles_queue_nothing(publish: AsyncMock) -> None:
    await svc.enqueue_deleted_article_cleanup(project_id=uuid4(), article_ids=[])
    publish.assert_not_awaited()


@pytest.mark.parametrize("limit", [tasks._SOFT_TIME_LIMIT_SECONDS_CLEANUP])
def test_a_batch_fits_the_soft_time_limit(limit: int) -> None:
    # 100 articles x at most 1.5 s each (list + registered-key read + delete) = 150 s < 240 s.
    assert limit > svc.CLEANUP_BATCH * 1.5
