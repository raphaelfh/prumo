"""PubMed and Zotero imports name their search: the routes, the workers and the figures.

A request goes through its route; the queued task is then played by calling its service
with what ``delay`` was given. No test reaches NCBI or Zotero.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import pubmed_import, zotero_import
from app.core.config import settings
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.prisma import PrismaSourceCount
from app.services.pubmed_import_service import PubmedImportService
from app.services.search.identified import identified_by_source
from app.services.search.report import search_report
from app.services.zotero_import_service import ZoteroImportService
from app.worker import queue_health
from tests.fakes.queue import published
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.search_events import add_search, withdraw_search
from tests.integration.helpers.shared_fixtures import fixture_client, make_project

USER = SEED.primary_profile
PMIDS = ["42908551", "42875467", "42706533"]
KEYS = ["AAAA1111", "BBBB2222"]
SEARCHED_ON = date(2026, 3, 1)
CHANNELS = ["pubmed", "zotero"]


def _search(source: str) -> dict[str, str]:
    return {"source": source, "searched_on": SEARCHED_ON.isoformat()}


def _item(key: str, doi: str | None = None) -> dict[str, Any]:
    data = {"itemType": "journalArticle", "title": f"Study {key}"}
    return {"key": key, "data": data | ({"DOI": doi} if doi else {})}


@pytest.fixture
def tasks(monkeypatch: pytest.MonkeyPatch) -> dict[str, MagicMock]:
    """Email configured, queue up, every enqueue recorded."""
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    fakes: dict[str, MagicMock] = {}
    for name, task in (
        ("pubmed", pubmed_import.import_pubmed_task),
        ("zotero", zotero_import.import_zotero_collection_task),
        ("retry", zotero_import.retry_failed_zotero_sync_task),
    ):
        fakes[name] = MagicMock()
        monkeypatch.setattr(task, "apply_async", published(fakes[name]))
    return fakes


@pytest.fixture
async def pid(db_session: AsyncSession) -> UUID:
    return await make_project(db_session, manager=USER)


@asynccontextmanager
async def _client(db: AsyncSession) -> AsyncIterator[AsyncClient]:
    try:
        async with client_as(str(USER), db) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


async def _post(db: AsyncSession, project_id: UUID, channel: str, **extra: Any) -> Response:
    url = f"/api/v1/projects/{project_id}/imports/pubmed"
    body: dict[str, Any] = {"pmids": PMIDS}
    if channel == "zotero":
        url = "/api/v1/zotero/sync-collection"
        body = {"projectId": str(project_id), "collectionKey": "ABC", "includeAttachments": False}
    async with _client(db) as ac:
        return await ac.post(url, json=body | extra)


def _zotero(
    db: AsyncSession,
    items: list[dict[str, Any]],
    fails: str = "",
    error: BaseException | None = None,
) -> ZoteroImportService:
    """The service over a collection of ``items``; the item keyed ``fails`` raises ``error``."""
    service = ZoteroImportService(db=db, user_id=str(USER), storage=MagicMock(), trace_id="t")
    page = {"items": items, "total_results": len(items), "has_more": False}
    service._zotero = SimpleNamespace(  # type: ignore[assignment]
        fetch_items=AsyncMock(return_value=page),
        fetch_attachments=AsyncMock(return_value={"attachments": []}),
    )
    upsert = service._articles.upsert_by_canonical_identity

    async def upsert_or_fail(**kwargs: Any) -> Any:
        if kwargs["canonical_identity"].get("zotero_item_key") == fails:
            raise error or RuntimeError("boom")
        return await upsert(**kwargs)

    service._articles.upsert_by_canonical_identity = upsert_or_fail  # type: ignore[method-assign]
    return service


async def _work(
    db: AsyncSession,
    project_id: UUID,
    channel: str,
    tasks: dict[str, MagicMock],
    *,
    items: list[dict[str, Any]] | None = None,
    fails: str = "",
    error: BaseException | None = None,
) -> UUID:
    """What the queued task does with the run of the last request; returns the run's id."""
    queued = tasks[channel].call_args.kwargs
    run_id = UUID(queued["sync_run_id"])
    if channel == "pubmed":
        await PubmedImportService(db).run_import(
            project_id=project_id,
            sync_run_id=run_id,
            pmids=queued["pmids"],
            client=fixture_client(),
        )
    else:
        await _zotero(db, items or [_item(key) for key in KEYS], fails, error).import_collection(
            project_id=project_id,
            collection_key="ABC",
            import_pdfs=False,
            sync_run_id=run_id,
        )
    return run_id


async def _import(
    db: AsyncSession,
    project_id: UUID,
    channel: str,
    tasks: dict[str, MagicMock],
    **extra: Any,
) -> UUID:
    response = await _post(db, project_id, channel, **extra)
    assert response.status_code == 202, response.text
    return await _work(db, project_id, channel, tasks)


async def _all(db: AsyncSession, model: type, project_id: UUID) -> list[Any]:
    query = select(model).where(model.project_id == project_id)
    return list((await db.execute(query.execution_options(populate_existing=True))).scalars())


async def _events(db: AsyncSession, run_id: UUID) -> list[ArticleSyncEvent]:
    query = select(ArticleSyncEvent).where(ArticleSyncEvent.sync_run_id == run_id)
    return list((await db.execute(query.execution_options(populate_existing=True))).scalars())


async def _rows(db: AsyncSession, project_id: UUID) -> dict[str, PrismaSourceCount]:
    return {row.source: row for row in await identified_by_source(db, project_id)}


async def _counts(db: AsyncSession, project_id: UUID) -> dict[str, int]:
    return {source: row.count for source, row in (await _rows(db, project_id)).items()}


@pytest.mark.parametrize(("channel", "records"), [("pubmed", 3), ("zotero", 2)])
async def test_the_old_body_still_works(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], channel: str, records: int
) -> None:
    await _import(db_session, pid, channel, tasks)

    assert await _all(db_session, SearchRun, pid) == []
    [run] = await _all(db_session, ArticleSyncRun, pid)
    assert run.search_run_id is None
    assert (run.status, run.persisted) == ("completed", records)
    assert await _counts(db_session, pid) == {channel: records}


async def test_pubmed_under_a_search(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    run_id = await _import(db_session, pid, "pubmed", tasks, search=_search("pubmed"))

    [search] = await _all(db_session, SearchRun, pid)
    [run] = await _all(db_session, ArticleSyncRun, pid)
    assert run.search_run_id == search.id
    events = await _events(db_session, run_id)
    assert sorted(e.source_record_id for e in events) == sorted(PMIDS)
    row = (await _rows(db_session, pid))["pubmed"]
    assert (row.count, row.kind, row.first_searched_on) == (3, "database", SEARCHED_ON)


async def test_pubmed_events_carry_the_pmid_without_a_search(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    run_id = await _import(db_session, pid, "pubmed", tasks, pmids=[*PMIDS, PMIDS[0], "49999999"])

    events = await _events(db_session, run_id)
    assert all(e.source_record_id == e.event_payload["pmid"] for e in events)
    assert len(events) == 5
    assert await _counts(db_session, pid) == {"pubmed": 3}


async def test_zotero_under_embase(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    run_id = await _import(db_session, pid, "zotero", tasks, search=_search("embase"))

    events = await _events(db_session, run_id)
    assert sorted(e.source_record_id for e in events) == [f"zotero:{key}" for key in KEYS]
    assert await _counts(db_session, pid) == {"embase": 2}


async def test_a_skipped_and_a_failed_item_carry_their_key(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    await _import(db_session, pid, "zotero", tasks)

    assert (await _post(db_session, pid, "zotero", updateExisting=False)).status_code == 202
    run_id = UUID(tasks["zotero"].call_args.kwargs["sync_run_id"])
    await _zotero(db_session, [_item(KEYS[0]), _item("CCCC3333")], "CCCC3333").import_collection(
        project_id=pid,
        collection_key="ABC",
        import_pdfs=False,
        update_existing=False,
        sync_run_id=run_id,
    )

    events = await _events(db_session, run_id)
    assert {(e.status, e.source_record_id) for e in events} == {
        ("skipped", f"zotero:{KEYS[0]}"),
        ("failed", "zotero:CCCC3333"),
        ("removed_at_source", None),
    }


async def test_a_collection_synced_before_then_under_a_database(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    await _import(db_session, pid, "zotero", tasks)
    assert await _counts(db_session, pid) == {"zotero": 2}

    await _import(db_session, pid, "zotero", tasks, search=_search("embase"))

    assert await _counts(db_session, pid) == {"embase": 2}
    assert len(await _all(db_session, Article, pid)) == 2


@pytest.mark.parametrize(("channel", "records"), [("pubmed", 3), ("zotero", 2)])
async def test_an_import_joins_a_search_by_id(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], channel: str, records: int
) -> None:
    source = "pubmed" if channel == "pubmed" else "embase"
    search_id = await add_search(db_session, pid, source)

    await _import(db_session, pid, channel, tasks, search={"id": str(search_id)})

    assert [s.id for s in await _all(db_session, SearchRun, pid)] == [search_id]
    [run] = await _all(db_session, ArticleSyncRun, pid)
    assert run.search_run_id == search_id
    assert await _counts(db_session, pid) == {source: records}


@pytest.mark.parametrize("withdrawn", [False, True], ids=["live", "withdrawn-meanwhile"])
@pytest.mark.parametrize("retried_by", ["endpoint", "service"])
async def test_a_retry_keeps_the_search(
    db_session: AsyncSession,
    pid: UUID,
    tasks: dict[str, MagicMock],
    retried_by: str,
    withdrawn: bool,
) -> None:
    assert (await _post(db_session, pid, "zotero", search=_search("embase"))).status_code == 202
    source_run = await _work(db_session, pid, "zotero", tasks, fails=KEYS[1])
    [search] = await _all(db_session, SearchRun, pid)
    if withdrawn:
        await withdraw_search(db_session, search.id)

    target: UUID | None = None
    if retried_by == "endpoint":
        async with _client(db_session) as ac:
            response = await ac.post(
                "/api/v1/zotero/sync-retry-failed", json={"syncRunId": str(source_run)}
            )
        assert response.status_code == 202, response.text
        target = UUID(tasks["retry"].call_args.kwargs["sync_run_id"])
    retry_run, result = await _zotero(db_session, []).retry_failed_items(
        project_id=pid, source_run_id=source_run, target_run_id=target
    )

    assert result.imported == 1
    assert retry_run.id != source_run
    runs = await _all(db_session, ArticleSyncRun, pid)
    assert [run.search_run_id for run in runs] == [search.id, search.id]
    assert len(await _all(db_session, SearchRun, pid)) == 1
    assert await _counts(db_session, pid) == {"zotero" if withdrawn else "embase": 2}


class _WorkerLost(BaseException):
    """The worker dies: nothing in the service catches it."""


async def test_two_deliveries_cut_at_the_same_item_are_not_a_whole_import(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    items = [_item(f"KEY{n}") for n in range(5)]
    assert (await _post(db_session, pid, "zotero", search=_search("embase"))).status_code == 202
    for _delivery in range(2):
        with pytest.raises(_WorkerLost):
            await _work(
                db_session, pid, "zotero", tasks, items=items, fails="KEY3", error=_WorkerLost()
            )

    [run] = await _all(db_session, ArticleSyncRun, pid)
    assert (run.status, run.total_received) == ("running", 5)
    assert len(await _events(db_session, run.id)) == 6
    [search] = (await search_report(db_session, project_id=pid, user_id=USER)).searches
    assert (search.unfinished, search.imported) == (True, 3)

    await _work(db_session, pid, "zotero", tasks, items=items)

    [search] = (await search_report(db_session, project_id=pid, user_id=USER)).searches
    assert (search.unfinished, search.imported) == (False, 5)


async def test_zotero_does_not_match_by_doi(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    db_session.add(
        Article(project_id=pid, title="From a file", doi="10.1/x", ingestion_source="ris")
    )
    await db_session.flush()

    assert (await _post(db_session, pid, "zotero", search=_search("embase"))).status_code == 202
    await _work(db_session, pid, "zotero", tasks, items=[_item(KEYS[0], doi="10.1/x")])

    assert await _counts(db_session, pid) == {"ris": 1, "embase": 1}
    assert len(await _all(db_session, Article, pid)) == 2


async def _assert_nothing_started(
    db: AsyncSession, project_id: UUID, tasks: dict[str, MagicMock], searches: int = 0
) -> None:
    assert await _all(db, ArticleSyncRun, project_id) == []
    assert len(await _all(db, SearchRun, project_id)) == searches
    for task in tasks.values():
        task.assert_not_called()


@pytest.mark.parametrize("channel", CHANNELS)
async def test_a_refused_search_starts_nothing(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], channel: str
) -> None:
    other = await make_project(db_session, manager=USER)
    foreign = await add_search(db_session, other, "pubmed")

    response = await _post(db_session, pid, channel, search={"id": str(foreign)})

    assert response.status_code == 404
    await _assert_nothing_started(db_session, pid, tasks)


@pytest.mark.parametrize("missing", ["email", "queue"])
async def test_a_pubmed_start_that_cannot_run_writes_no_search(
    db_session: AsyncSession,
    pid: UUID,
    tasks: dict[str, MagicMock],
    monkeypatch: pytest.MonkeyPatch,
    missing: str,
) -> None:
    if missing == "email":
        monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    else:
        monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)

    response = await _post(db_session, pid, "pubmed", search=_search("pubmed"))

    assert response.status_code == 503
    await _assert_nothing_started(db_session, pid, tasks)


@pytest.mark.parametrize("channel", CHANNELS)
async def test_a_withdrawn_search_is_a_422(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], channel: str
) -> None:
    withdrawn = await add_search(db_session, pid, "pubmed", withdrawn=True)

    response = await _post(db_session, pid, channel, search={"id": str(withdrawn)})

    assert response.status_code == 422
    assert "withdrawn" in response.json()["error"]["message"]
    await _assert_nothing_started(db_session, pid, tasks, searches=1)


FAULTS = {
    "unknown-key": _search("embase") | {"run_here": True},
    "no-source-nor-id": {"searched_on": SEARCHED_ON.isoformat()},
}


@pytest.mark.parametrize("fault", FAULTS.values(), ids=FAULTS)
async def test_a_schema_fault_in_zotero_search_is_400(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], fault: dict[str, Any]
) -> None:
    response = await _post(db_session, pid, "zotero", search=fault)

    assert response.status_code == 400
    assert "Invalid or missing fields: search" in response.json()["error"]["message"]
    await _assert_nothing_started(db_session, pid, tasks)


@pytest.mark.parametrize("fault", FAULTS.values(), ids=FAULTS)
async def test_a_schema_fault_in_pubmed_search_is_422(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock], fault: dict[str, Any]
) -> None:
    response = await _post(db_session, pid, "pubmed", search=fault)

    assert response.status_code == 422
    await _assert_nothing_started(db_session, pid, tasks)


async def test_a_dry_run_writes_no_search(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    response = await _post(db_session, pid, "pubmed", search=_search("pubmed"), dry_run=True)

    assert response.status_code == 200
    await _assert_nothing_started(db_session, pid, tasks)


async def test_an_id_the_project_lacks_is_a_404(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    response = await _post(db_session, pid, "pubmed", search={"id": str(uuid4())})

    assert response.status_code == 404
    await _assert_nothing_started(db_session, pid, tasks)


async def test_a_zotero_run_that_cannot_be_queued_fails_and_its_late_message_does_nothing(
    db_session: AsyncSession, pid: UUID, tasks: dict[str, MagicMock]
) -> None:
    tasks["zotero"].side_effect = ConnectionError("broker down")

    response = await _post(db_session, pid, "zotero")

    assert response.status_code == 503, response.text
    run_id = UUID(tasks["zotero"].call_args.kwargs["sync_run_id"])

    async def status() -> str:
        found = select(ArticleSyncRun.status).where(ArticleSyncRun.id == run_id)
        return (await db_session.execute(found)).scalar_one()

    assert await status() == "failed"

    service = _zotero(db_session, [_item(KEYS[0])])
    result = await service.import_collection(
        project_id=pid, collection_key="ABC", import_pdfs=False, sync_run_id=run_id
    )

    assert (result.total_items, result.imported) == (0, 0)
    service._zotero.fetch_items.assert_not_awaited()  # type: ignore[attr-defined]
    assert await _events(db_session, run_id) == []
    assert await status() == "failed"
