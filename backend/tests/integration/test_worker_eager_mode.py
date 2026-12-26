"""Eager-mode coverage for every Celery task.

Runs each task synchronously via ``task_always_eager`` +
``task_eager_propagates``. Validates serialisation (UUIDs come in as
strings, parse correctly), kwargs alignment, and per-task client
construction.

Does NOT validate the event-loop bug — eager mode runs the coroutine
on the pytest event loop, so loop reuse is impossible by construction.
For loop coverage see the CI smoke job added in PR 3.

Each test patches the *imports inside the task closure* (the task
module imports ``worker_session``, ``get_supabase_client`` and the
service classes lazily inside ``async def run``), then triggers the
task via ``.apply(kwargs=...)`` which exercises the kwargs serialiser
and the ``run_task`` async bridge.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from itertools import product
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
import structlog

from app.worker.celery_app import celery_app

# ----------------------------------------------------------------------
# Shared fixtures / helpers
# ----------------------------------------------------------------------


@pytest.fixture(autouse=True)
def eager_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    """Run every Celery task synchronously in the pytest process."""
    monkeypatch.setattr(celery_app.conf, "task_always_eager", True)
    monkeypatch.setattr(celery_app.conf, "task_eager_propagates", True)


@pytest.fixture(autouse=True)
def asked_check(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """What the import tasks ask for once their records are committed."""
    ask = AsyncMock()
    monkeypatch.setattr("app.worker.tasks.import_tasks.request_check_after_import", ask)
    return ask


class _FakeAsyncSession:
    """Drop-in for an SQLAlchemy ``AsyncSession`` that records lifecycle.

    Tasks call ``await session.commit()`` / ``await session.rollback()``
    on the result of ``async with worker_session() as session``. We
    don't need real SQL — just need awaitable no-ops so ``async with``
    and the commit/rollback calls succeed without raising.
    """

    def __init__(self) -> None:
        self.commit = AsyncMock()
        self.rollback = AsyncMock()
        self.close = AsyncMock()
        self.flush = AsyncMock()
        self.refresh = AsyncMock()


def _session_factory_returning(session: _FakeAsyncSession) -> Any:
    """Return a callable that mimics ``worker_session()``.

    ``worker_session()`` returns an async context manager whose
    ``__aenter__`` yields the session. We can't use ``MagicMock`` here
    because ``async with`` requires ``__aenter__``/``__aexit__`` to be
    real coroutines.
    """

    @asynccontextmanager
    async def _cm() -> AsyncIterator[_FakeAsyncSession]:
        yield session

    def _factory() -> Any:
        return _cm()

    return _factory


# ----------------------------------------------------------------------
# 1. extraction_export_tasks.export_extraction_task
# ----------------------------------------------------------------------


def _export_kwargs() -> dict[str, Any]:
    return {
        "project_id": str(uuid4()),
        "template_id": str(uuid4()),
        "mode": "consensus",
        "article_ids": [str(uuid4())],
        "scope": None,
        "user_id": str(uuid4()),
        "reviewer_id": None,
        "include_ai_metadata": False,
        "anonymize_reviewer_names": False,
        "shape": "dictionary",
    }


def _fake_export_storage() -> MagicMock:
    storage = MagicMock()
    storage.upload = AsyncMock(return_value=None)
    storage.get_signed_url = AsyncMock(return_value="https://signed.example/url")
    return storage


def test_export_extraction_task_accepts_the_legacy_article_scope_kwarg() -> None:
    """A message queued before the rename still carries ``article_scope``."""
    from app.services.exports.extraction.run import ExportFile
    from app.worker.tasks.extraction_export_tasks import export_extraction_task

    kwargs = {**_export_kwargs(), "article_scope": "current_list"}
    del kwargs["scope"]
    with (
        patch(
            "app.services.exports.extraction.run.build_export",
            new=AsyncMock(return_value=ExportFile(b"PK..", "f.xlsx")),
        ),
        patch("app.core.factories.create_storage_adapter", return_value=_fake_export_storage()),
        patch(
            "app.worker._session.worker_session",
            new=_session_factory_returning(_FakeAsyncSession()),
        ),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
    ):
        result = export_extraction_task.apply(kwargs=kwargs, task_id="job-legacy").get(timeout=5)
    assert result["download_url"] == "https://signed.example/url"


def test_export_extraction_task_signature_and_kwargs_alignment() -> None:
    """The 10 task kwargs must align with what the endpoint passes."""
    from app.services.exports.extraction.run import ExportFile
    from app.services.exports.extraction.workbook import ExportShape
    from app.worker.tasks.extraction_export_tasks import export_extraction_task

    session = _FakeAsyncSession()
    fake_storage = _fake_export_storage()
    kwargs = _export_kwargs()

    with (
        patch(
            "app.services.exports.extraction.run.build_export",
            new=AsyncMock(return_value=ExportFile(b"PK..", "P_T_consensus_20261031-000000.xlsx")),
        ) as build_export,
        patch("app.core.factories.create_storage_adapter", return_value=fake_storage),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
    ):
        result = export_extraction_task.apply(kwargs=kwargs, task_id="job-1").get(timeout=5)

    assert result["download_url"] == "https://signed.example/url"
    assert "expires_at" in result
    assert result["user_id"] == kwargs["user_id"]
    assert (
        fake_storage.upload.call_args.args[1]
        == f"exports/extraction/{kwargs['user_id']}/job-1/P_T_consensus_20261031-000000.xlsx"
    )
    assert fake_storage.upload.call_args.args[3] == (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert build_export.await_args.args[0] is session
    assert build_export.await_args.args[1].shape is ExportShape.DICTIONARY
    assert build_export.await_args.kwargs == {"user_id": kwargs["user_id"], "trace_id": "job-1"}
    fake_storage.get_signed_url.assert_awaited_once()


def test_export_extraction_task_fails_with_a_coded_message_when_empty() -> None:
    from app.services.exports.extraction.run import EmptyExportError
    from app.worker.tasks.extraction_export_tasks import export_extraction_task

    session = _FakeAsyncSession()
    fake_storage = _fake_export_storage()

    with (
        patch(
            "app.services.exports.extraction.run.build_export",
            new=AsyncMock(side_effect=EmptyExportError()),
        ),
        patch("app.core.factories.create_storage_adapter", return_value=fake_storage),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
    ):
        res = export_extraction_task.apply(kwargs=_export_kwargs(), throw=False)

    assert res.state == "FAILURE"
    assert str(res.result).startswith("EMPTY_ELIGIBLE_ARTICLES: ")
    fake_storage.upload.assert_not_awaited()


def test_task_fails_without_retry_on_export_too_large() -> None:
    from app.services.exports.extraction.run import ExportTooLargeError
    from app.worker.tasks.extraction_export_tasks import export_extraction_task

    session = _FakeAsyncSession()
    fake_storage = _fake_export_storage()

    with (
        patch(
            "app.services.exports.extraction.run.build_export",
            new=AsyncMock(side_effect=ExportTooLargeError("EXPORT_TOO_LARGE: 9 cells")),
        ) as build_export,
        patch("app.core.factories.create_storage_adapter", return_value=fake_storage),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
    ):
        res = export_extraction_task.apply(kwargs=_export_kwargs(), throw=False)

    assert res.state == "FAILURE"
    assert str(res.result).startswith("EXPORT_TOO_LARGE: ")
    build_export.assert_awaited_once()
    fake_storage.upload.assert_not_awaited()


# ----------------------------------------------------------------------
# 2. export_tasks.export_articles_task
# ----------------------------------------------------------------------


def test_export_articles_task_signature_and_kwargs_alignment() -> None:
    """Mirror of the extraction export — but for the articles ZIP path."""
    from app.worker.tasks.export_tasks import export_articles_task

    session = _FakeAsyncSession()
    fake_service = MagicMock()
    fake_service.run_export_async = AsyncMock(
        return_value={
            "download_url": "https://signed.example/zip",
            "expires_at": "2026-05-24T12:00:00+00:00",
            "skipped_files": [],
        }
    )

    with (
        patch(
            "app.services.articles_export_service.ArticlesExportService",
            return_value=fake_service,
        ),
        patch(
            "app.core.factories.create_storage_adapter",
            return_value=MagicMock(),
        ),
        patch(
            "app.worker._session.worker_session",
            new=_session_factory_returning(session),
        ),
        patch(
            "app.core.deps.get_supabase_client",
            return_value=MagicMock(),
        ),
    ):
        result = export_articles_task.apply(
            kwargs={
                "project_id": str(uuid4()),
                "article_ids": [str(uuid4()), str(uuid4())],
                "formats": ["csv", "ris"],
                "file_scope": "none",
                "user_id": str(uuid4()),
            }
        ).get(timeout=5)

    assert result["download_url"] == "https://signed.example/zip"
    assert result["skipped_files"] == []
    # The task augments the service result with ``user_id`` on the way out.
    assert "user_id" in result
    fake_service.run_export_async.assert_awaited_once()
    # Transaction management belongs to the service — the task body must
    # not perform a raw commit. Catches a future regression where someone
    # adds an `await session.commit()` to the task wrapper.
    session.commit.assert_not_awaited()


# ----------------------------------------------------------------------
# 3. import_tasks.import_zotero_collection_task
# ----------------------------------------------------------------------


def test_import_zotero_collection_task_signature_and_kwargs_alignment(
    asked_check: AsyncMock,
) -> None:
    """The Zotero collection import — service returns a dataclass with
    a ``results`` list; the task flattens it into a JSON-safe dict.
    """
    from app.services.zotero_import_service import (
        ZoteroImportItemResult,
        ZoteroImportResult,
    )
    from app.worker.tasks.import_tasks import import_zotero_collection_task

    order: list[str] = []
    session = _recording_session(order)
    asked_check.side_effect = lambda *_: order.append("ask")
    fake_service = MagicMock()
    fake_service.import_collection = AsyncMock(
        return_value=ZoteroImportResult(
            total_items=1,
            imported=1,
            failed=0,
            skipped=0,
            updated=0,
            removed_at_source=0,
            reactivated=0,
            results=[
                ZoteroImportItemResult(
                    zotero_key="KEY1",
                    title="Sample article",
                    success=True,
                    article_id=str(uuid4()),
                    pdf_imported=False,
                ),
            ],
            sync_run_id=str(uuid4()),
        )
    )

    with (
        patch(
            "app.services.zotero_import_service.ZoteroImportService",
            return_value=fake_service,
        ),
        patch(
            "app.core.factories.create_storage_adapter",
            return_value=MagicMock(),
        ),
        patch(
            "app.worker._session.worker_session",
            new=_session_factory_returning(session),
        ),
        patch(
            "app.core.deps.get_supabase_client",
            return_value=MagicMock(),
        ),
    ):
        result = import_zotero_collection_task.apply(
            kwargs={
                "project_id": str(uuid4()),
                "collection_key": "ABCD1234",
                "user_id": str(uuid4()),
                "import_pdfs": False,
                "max_items": 10,
                "update_existing": True,
                "sync_run_id": str(uuid4()),
            }
        ).get(timeout=5)

    assert result["total_items"] == 1
    assert result["imported"] == 1
    assert result["results"][0]["zotero_key"] == "KEY1"
    fake_service.import_collection.assert_awaited_once()
    assert order == ["commit", "ask"]  # one duplicate check, after the task's own commit


def test_retry_failed_zotero_sync_task_asks_for_a_check_after_its_commit(
    asked_check: AsyncMock,
) -> None:
    from uuid import UUID

    from app.worker.tasks.import_tasks import retry_failed_zotero_sync_task

    order: list[str] = []
    session = _recording_session(order)
    asked_check.side_effect = lambda *_: order.append("ask")
    result = MagicMock(imported=1, updated=0, failed=0, skipped=0)
    fake_service = MagicMock(retry_failed_items=AsyncMock(return_value=(None, result)))
    project_id = str(uuid4())

    with (
        patch("app.services.zotero_import_service.ZoteroImportService", return_value=fake_service),
        patch("app.core.factories.create_storage_adapter", return_value=MagicMock()),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
    ):
        payload = retry_failed_zotero_sync_task.apply(
            kwargs={
                "project_id": project_id,
                "source_sync_run_id": str(uuid4()),
                "user_id": str(uuid4()),
                "sync_run_id": str(uuid4()),
            }
        ).get(timeout=5)

    assert payload["imported"] == 1
    assert order == ["commit", "ask"]
    asked_check.assert_awaited_once_with(session, UUID(project_id))


class _RetryAsked(Exception):
    """Stands in for Celery's ``Retry``."""


@pytest.mark.parametrize("task_name", ["import", "retry"])
def test_a_zotero_task_that_fails_asks_for_a_check(asked_check: AsyncMock, task_name: str) -> None:
    """The items before the failure are committed one by one, so they still need a check."""
    from uuid import UUID

    from app.worker.tasks import import_tasks

    order: list[str] = []
    session = _recording_session(order)
    asked_check.side_effect = lambda *_: order.append("ask")
    failure = RuntimeError("Zotero went away")
    fake_service = MagicMock(
        import_collection=AsyncMock(side_effect=failure),
        retry_failed_items=AsyncMock(side_effect=failure),
    )
    project_id = str(uuid4())
    kwargs = {"project_id": project_id, "user_id": str(uuid4()), "sync_run_id": str(uuid4())}
    if task_name == "import":
        task = import_tasks.import_zotero_collection_task
        kwargs["collection_key"] = "ABCD1234"
    else:
        task = import_tasks.retry_failed_zotero_sync_task
        kwargs["source_sync_run_id"] = str(uuid4())

    with (
        patch("app.services.zotero_import_service.ZoteroImportService", return_value=fake_service),
        patch("app.core.factories.create_storage_adapter", return_value=MagicMock()),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
        patch.object(task, "retry", side_effect=_RetryAsked) as retry,
        pytest.raises(_RetryAsked),
    ):
        task.apply(kwargs=kwargs).get(timeout=5)

    assert order == ["rollback", "ask"]
    asked_check.assert_awaited_once_with(session, UUID(project_id))
    retry.assert_called_once_with(exc=failure)


@pytest.mark.parametrize("has_run", [True, False])
def test_zotero_task_at_its_time_limit_fails_the_run(asked_check: AsyncMock, has_run: bool) -> None:
    from uuid import UUID

    from celery.exceptions import SoftTimeLimitExceeded

    from app.worker.tasks.import_tasks import import_zotero_collection_task

    order: list[str] = []
    session = _recording_session(order)
    asked_check.side_effect = lambda *_: order.append("ask")
    zotero = MagicMock()
    zotero.import_collection = AsyncMock(side_effect=SoftTimeLimitExceeded())
    service_cls, service = _fake_pubmed_service(order)
    kwargs = {
        "project_id": str(uuid4()),
        "collection_key": "ABCD1234",
        "user_id": str(uuid4()),
        "sync_run_id": str(uuid4()) if has_run else None,
    }

    with (
        patch("app.services.zotero_import_service.ZoteroImportService", return_value=zotero),
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.core.factories.create_storage_adapter", return_value=MagicMock()),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch.object(import_zotero_collection_task, "retry") as retry,
    ):
        result = import_zotero_collection_task.apply(kwargs=kwargs).get(timeout=5)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "failed"}
    zotero.import_collection.assert_awaited_once()
    retry.assert_not_called()
    asked_check.assert_awaited_once_with(session, UUID(kwargs["project_id"]))
    if not has_run:
        service.mark_failed.assert_not_awaited()
        assert order == ["ask"]
        return
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
        error_code="IMPORT_TIME_LIMIT",
    )
    assert order == ["mark_failed", "commit", "ask"]


def _zotero_task(task_name: str) -> tuple[Any, dict[str, Any]]:
    from app.worker.tasks import import_tasks

    kwargs = {"project_id": str(uuid4()), "user_id": str(uuid4()), "sync_run_id": str(uuid4())}
    if task_name == "import":
        return import_tasks.import_zotero_collection_task, kwargs | {"collection_key": "ABCD1234"}
    return import_tasks.retry_failed_zotero_sync_task, kwargs | {"source_sync_run_id": str(uuid4())}


@pytest.mark.parametrize(
    ("task_name", "case"),
    [
        *product(("import", "retry"), ("marked", "retries-left", "no-database")),
        ("import", "no-run"),  # only an import may come without its run
    ],
)
def test_a_zotero_run_is_failed_when_its_retries_are_used_up(task_name: str, case: str) -> None:
    """The browser waits while the run is pending; whatever happens, the task ends with its error."""
    from uuid import UUID

    from celery.exceptions import Retry

    order: list[str] = []
    session = _recording_session(order)
    failure = RuntimeError("the cause")
    zotero = MagicMock(
        import_collection=AsyncMock(side_effect=failure),
        retry_failed_items=AsyncMock(side_effect=failure),
    )
    service_cls, service = _fake_pubmed_service(order)
    if case == "no-database":
        service.mark_failed.side_effect = ConnectionError("database is down")
    task, kwargs = _zotero_task(task_name)
    if case == "no-run":
        kwargs["sync_run_id"] = None

    with (
        patch("app.services.zotero_import_service.ZoteroImportService", return_value=zotero),
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.core.factories.create_storage_adapter", return_value=MagicMock()),
        patch("app.core.deps.get_supabase_client", return_value=MagicMock()),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        structlog.testing.capture_logs() as logs,
    ):
        if case == "retries-left":
            stop = patch.object(task, "retry", side_effect=Retry())
            with stop, pytest.raises(Retry):
                task.apply(kwargs=kwargs, retries=task.max_retries - 1)
        else:
            with pytest.raises(RuntimeError) as raised:
                task.apply(kwargs=kwargs, retries=task.max_retries)
            assert raised.value is failure

    if case in ("retries-left", "no-run"):
        service.mark_failed.assert_not_awaited()
        return
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
        error_code="IMPORT_STALE",
    )
    if case == "marked":
        assert order[-2:] == ["mark_failed", "commit"]
    else:
        assert [
            (line["error_type"], line["cause"])
            for line in logs
            if line["event"] == "zotero_import.run_not_marked_failed"
        ] == [("ConnectionError", "RuntimeError")]


# ----------------------------------------------------------------------
# 4. import_tasks.import_pubmed_task
# ----------------------------------------------------------------------


def _fake_pubmed_service(
    order: list[str], run_import: AsyncMock | None = None
) -> tuple[MagicMock, MagicMock]:
    """A ``PubmedImportService`` class double and the instance it returns."""
    instance = MagicMock()
    instance.run_import = run_import or AsyncMock(return_value="completed")
    instance.mark_failed = AsyncMock(side_effect=lambda **_: order.append("mark_failed"))
    return MagicMock(return_value=instance), instance


def _pubmed_kwargs() -> dict[str, Any]:
    return {
        "project_id": str(uuid4()),
        "sync_run_id": str(uuid4()),
        "pmids": ["42908551"],
        "trace_id": "t-1",
    }


def _recording_session(order: list[str]) -> _FakeAsyncSession:
    session = _FakeAsyncSession()
    session.commit = AsyncMock(side_effect=lambda: order.append("commit"))
    session.rollback = AsyncMock(side_effect=lambda: order.append("rollback"))
    return session


def test_import_pubmed_task_signature_and_kwargs_alignment(
    monkeypatch: pytest.MonkeyPatch, asked_check: AsyncMock
) -> None:
    import json
    from uuid import UUID

    from app.core.config import settings
    from app.services.pubmed_client import PubMedClient, RedisIntervalGate
    from app.worker.tasks.import_tasks import import_pubmed_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    order: list[str] = []
    asked_check.side_effect = lambda *_: order.append("ask")
    session = _recording_session(order)
    service_cls, service = _fake_pubmed_service(order)
    kwargs = _pubmed_kwargs()
    assert json.loads(json.dumps(kwargs)) == kwargs

    with (
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
    ):
        result = import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "completed"}
    service.run_import.assert_awaited_once()
    call = service.run_import.await_args.kwargs
    assert call["project_id"] == UUID(kwargs["project_id"])
    assert call["sync_run_id"] == UUID(kwargs["sync_run_id"])
    assert call["pmids"] == ["42908551"]
    assert isinstance(call["client"], PubMedClient)
    assert isinstance(call["client"]._gate, RedisIntervalGate)  # one gate for every worker
    assert order == ["commit", "ask"]
    asked_check.assert_awaited_once_with(session, UUID(kwargs["project_id"]))
    service.mark_failed.assert_not_awaited()


def test_import_pubmed_task_fails_the_run_when_run_import_raises(
    monkeypatch: pytest.MonkeyPatch, asked_check: AsyncMock
) -> None:
    from uuid import UUID

    from app.core.config import settings
    from app.worker.tasks.import_tasks import import_pubmed_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    order: list[str] = []
    asked_check.side_effect = lambda *_: order.append("ask")
    session = _recording_session(order)
    service_cls, service = _fake_pubmed_service(
        order, run_import=AsyncMock(side_effect=RuntimeError("db went away"))
    )
    kwargs = _pubmed_kwargs()

    with (
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        patch.object(import_pubmed_task, "retry") as retry,
    ):
        result = import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "failed"}
    assert order == ["rollback", "mark_failed", "commit", "ask"]
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
    )
    retry.assert_not_called()


def test_import_pubmed_task_without_ncbi_email_fails_the_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uuid import UUID

    from app.core.config import settings
    from app.worker.tasks.import_tasks import import_pubmed_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    order: list[str] = []
    session = _recording_session(order)
    service_cls, service = _fake_pubmed_service(order)
    kwargs = _pubmed_kwargs()

    with (
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
    ):
        result = import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "failed"}
    service.run_import.assert_not_awaited()
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
    )


def test_import_pubmed_task_fails_the_run_at_the_soft_time_limit(
    monkeypatch: pytest.MonkeyPatch, asked_check: AsyncMock
) -> None:
    from uuid import UUID

    from celery.exceptions import SoftTimeLimitExceeded

    from app.core.config import settings
    from app.worker.tasks.import_tasks import import_pubmed_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    order: list[str] = []
    asked_check.side_effect = lambda *_: order.append("ask")
    session = _recording_session(order)
    service_cls, service = _fake_pubmed_service(
        order, run_import=AsyncMock(side_effect=SoftTimeLimitExceeded())
    )
    kwargs = _pubmed_kwargs()

    with (
        patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
    ):
        result = import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "failed"}
    assert order[-3:] == ["mark_failed", "commit", "ask"]
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
        error_code="IMPORT_TIME_LIMIT",
    )


def test_import_pubmed_task_fails_the_run_when_the_soft_limit_signal_lands_mid_await(
    monkeypatch: pytest.MonkeyPatch, asked_check: AsyncMock
) -> None:
    """Prefork delivers the soft limit by signal: it escapes ``asyncio.run``."""
    import asyncio
    import signal
    from uuid import UUID

    from celery.exceptions import SoftTimeLimitExceeded

    from app.core.config import settings
    from app.worker.tasks.import_tasks import import_pubmed_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    order: list[str] = []
    asked_check.side_effect = lambda *_: order.append("ask")
    session = _recording_session(order)

    async def awaits_io(**_: Any) -> str:
        await asyncio.sleep(5)  # interrupted by the timer below
        return "completed"

    service_cls, service = _fake_pubmed_service(order, run_import=AsyncMock(side_effect=awaits_io))
    kwargs = _pubmed_kwargs()

    def soft_limit(_signum: int, _frame: Any) -> None:
        raise SoftTimeLimitExceeded()

    previous = signal.signal(signal.SIGALRM, soft_limit)
    try:
        with (
            patch("app.services.pubmed_import_service.PubmedImportService", new=service_cls),
            patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
        ):
            signal.setitimer(signal.ITIMER_REAL, 0.05)
            result = import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)

    assert result == {"sync_run_id": kwargs["sync_run_id"], "status": "failed"}
    service.mark_failed.assert_awaited_once_with(
        project_id=UUID(kwargs["project_id"]),
        sync_run_id=UUID(kwargs["sync_run_id"]),
        error_code="IMPORT_TIME_LIMIT",
    )
    assert order[-3:] == ["mark_failed", "commit", "ask"]


def test_import_pubmed_task_never_retries() -> None:
    from app.worker.tasks.import_tasks import import_pubmed_task

    assert import_pubmed_task.max_retries == 0
    assert import_pubmed_task.time_limit == 1800
    assert import_pubmed_task.soft_time_limit == 1740
    assert (
        import_pubmed_task.time_limit
        < celery_app.conf.broker_transport_options["visibility_timeout"]
    )


def test_the_register_task_uses_the_register_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    """``RedisIntervalGate`` keeps PubMed's defaults, so each task has to say its own."""
    import asyncio

    import httpx

    from app.core.config import settings
    from app.services.clinicaltrials_client import GATE_INTERVAL_S, GATE_KEY, ClinicalTrialsClient
    from app.services.pubmed_client import (
        GATE_LOCK_KEY,
        MIN_REQUEST_INTERVAL_S,
        RedisIntervalGate,
    )
    from app.worker.tasks.import_tasks import import_pubmed_task, import_register_task

    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    session = _FakeAsyncSession()
    register_cls, register = _fake_pubmed_service([])
    pubmed_cls, pubmed = _fake_pubmed_service([])

    with (
        patch("app.services.register_import_service.RegisterImportService", new=register_cls),
        patch("app.services.pubmed_import_service.PubmedImportService", new=pubmed_cls),
        patch("app.worker._session.worker_session", new=_session_factory_returning(session)),
    ):
        kwargs = _pubmed_kwargs()
        import_pubmed_task.apply(kwargs=kwargs).get(timeout=5)
        del kwargs["pmids"]
        kwargs["nct_ids"] = ["NCT00000001"]
        import_register_task.apply(kwargs=kwargs).get(timeout=5)

    pubmed_gate = pubmed.run_import.await_args.kwargs["client"]._gate
    assert (pubmed_gate._key, pubmed_gate._interval_s) == (GATE_LOCK_KEY, MIN_REQUEST_INTERVAL_S)

    client = register.run_import.await_args.kwargs["client"]
    assert isinstance(client, ClinicalTrialsClient)
    assert isinstance(client._gate, RedisIntervalGate)
    # One request through it, with no network and no Redis: the gate it takes is the register's.
    redis = MagicMock()
    redis.lock.return_value.acquire = AsyncMock(return_value=True)
    client._gate._redis = redis
    client._transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"studies": []}))
    assert asyncio.run(client.studies(["NCT00000001"])) == {}
    redis.lock.assert_called_once()
    assert redis.lock.call_args.args == (GATE_KEY,)
    assert redis.lock.call_args.kwargs["timeout"] == GATE_INTERVAL_S
