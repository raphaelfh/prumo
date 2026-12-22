"""Both storage sweep Celery tasks, executed eagerly through ``.apply()``.

The task body runs for real (``run_task`` -> ``worker_session`` -> the service) against
the real database; only the storage adapter is a fake. The rows are committed through
their own session because the task opens its own connection, so every test deletes what
it wrote.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator, Sequence
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock, patch
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from structlog.testing import capture_logs

from app.infrastructure.storage.base import StorageObjectInfo
from app.worker._session import worker_session
from app.worker.celery_app import celery_app
from app.worker.tasks.storage_sweep_tasks import (
    cleanup_deleted_articles_task,
    sweep_unregistered_objects_task,
)
from tests.integration.conftest import SEED

OLD = (datetime.now(UTC) - timedelta(hours=30)).isoformat()
YOUNG = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
OLD_NAME = "1700000000000-abc123xyz.pdf"
OTHER_NAME = "1700000000001-def456uvw.pdf"
HUMAN_NAME = "Smith 2020 - Trial.pdf"


class FakeStorage:
    def __init__(self, objects: dict[str, Sequence[StorageObjectInfo]]) -> None:
        self.objects, self.listed, self.deleted = objects, [], []

    async def list_objects(self, _bucket: str, prefix: str, **_: object) -> list[StorageObjectInfo]:
        self.listed.append(prefix)
        return list(self.objects.get(prefix, []))

    async def delete_many(self, _bucket: str, paths: Sequence[str]) -> list[str]:
        self.deleted.extend(paths)
        return []


@pytest.fixture(autouse=True)
def eager(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(celery_app.conf, "task_always_eager", True)
    monkeypatch.setattr(celery_app.conf, "task_eager_propagates", True)


@pytest.fixture
def storage_for_task() -> Iterator[Callable[[FakeStorage], None]]:
    """Make the task's lazily imported factories hand out the fake storage."""
    patches: list = []

    def install(storage: FakeStorage) -> None:
        patches.append(patch("app.core.deps.get_supabase_client", return_value=MagicMock()))
        patches.append(patch("app.core.factories.create_storage_adapter", return_value=storage))
        for p in patches:
            p.start()

    yield install
    for p in patches:
        p.stop()


def _db(coro_fn: Callable[..., object], *args: object) -> object:
    async def run() -> object:
        async with worker_session() as session:
            result = await coro_fn(session, *args)  # type: ignore[misc]
            await session.commit()
            return result

    return asyncio.run(run())


async def _insert_article(session, article_id: UUID, key: str | None = None) -> None:
    await session.execute(
        text(
            "INSERT INTO public.articles (id, project_id, title, row_version) "
            "VALUES (:id, :pid, 'sweep-task-probe', 1)"
        ),
        {"id": str(article_id), "pid": str(SEED.primary_project)},
    )
    if key is not None:
        await session.execute(
            text(
                "INSERT INTO public.article_files "
                "(project_id, article_id, file_type, storage_key, file_role) "
                "VALUES (:pid, :aid, 'application/pdf', :key, 'MAIN')"
            ),
            {"pid": str(SEED.primary_project), "aid": str(article_id), "key": key},
        )


async def _delete_articles(session, ids: Sequence[UUID]) -> None:
    await session.execute(
        text("DELETE FROM public.articles WHERE id = ANY(:ids)"), {"ids": [str(i) for i in ids]}
    )


def _obj(name: str, created_at: str | None = OLD) -> StorageObjectInfo:
    return StorageObjectInfo(name=name, created_at=created_at)


def test_the_sweep_task_removes_only_what_is_old_generated_and_unregistered(
    storage_for_task,
) -> None:
    pid, aid = SEED.primary_project, uuid4()
    prefix = f"{pid}/{aid}/"
    storage = FakeStorage(
        {
            prefix: [
                _obj(OLD_NAME),
                _obj(OTHER_NAME),  # registered below
                _obj("1700000000002-young12345.pdf", YOUNG),
                _obj(HUMAN_NAME),
            ]
        }
    )
    storage_for_task(storage)
    _db(_insert_article, aid, prefix + OTHER_NAME)
    try:
        with capture_logs() as logs:
            result = sweep_unregistered_objects_task.apply(args=(str(pid), str(aid))).get()
    finally:
        _db(_delete_articles, [aid])

    assert storage.listed == [prefix]
    assert storage.deleted == [prefix + OLD_NAME]
    assert result == {"listed": 4, "candidates": 2, "removed": 1, "failed": 0}
    assert [e["removed_keys"] for e in logs if e["event"] == "article_storage_sweep"] == [
        [prefix + OLD_NAME]
    ]


def test_the_sweep_task_does_nothing_for_an_article_not_in_that_project(storage_for_task) -> None:
    aid = uuid4()
    storage = FakeStorage({f"{SEED.primary_project}/{aid}/": [_obj(OLD_NAME)]})
    storage_for_task(storage)
    _db(_insert_article, aid)
    try:
        sweep_unregistered_objects_task.apply(args=(str(SEED.secondary_project), str(aid))).get()
    finally:
        _db(_delete_articles, [aid])
    assert storage.listed == [] and storage.deleted == []


def test_the_cleanup_task_removes_leftovers_of_gone_articles_only(storage_for_task) -> None:
    pid = SEED.primary_project
    gone, held, alive, holder = uuid4(), uuid4(), uuid4(), uuid4()
    p = lambda a: f"{pid}/{a}/"  # noqa: E731
    storage = FakeStorage(
        {
            p(gone): [_obj(OLD_NAME, YOUNG), _obj(HUMAN_NAME)],  # no age rule; human name kept
            p(held): [_obj(OLD_NAME), _obj(OTHER_NAME)],  # OLD_NAME still has a row elsewhere
            p(alive): [_obj(OLD_NAME)],  # the article still exists: skipped
        }
    )
    storage_for_task(storage)
    _db(_insert_article, holder, p(held) + OLD_NAME)
    _db(_insert_article, alive)
    try:
        result = cleanup_deleted_articles_task.apply(
            args=(str(pid), [str(gone), str(held), str(alive)])
        ).get()
    finally:
        _db(_delete_articles, [holder, alive])

    assert sorted(storage.listed) == sorted([p(gone), p(held)])  # `alive` is never listed
    assert sorted(storage.deleted) == sorted([p(gone) + OLD_NAME, p(held) + OTHER_NAME])
    assert result == {"articles": 3, "skipped": 1, "removed": 2, "failed": 0}
