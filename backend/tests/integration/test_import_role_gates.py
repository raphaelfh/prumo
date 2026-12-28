"""Who may start an import (PubMed check, PubMed import, the two Zotero actions).

A read-only viewer is refused before any run is written or any task enqueued;
reading a run stays open to every member. No test reaches NCBI or Zotero: both
Celery ``delay`` calls are faked.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import pubmed_import, zotero_import
from app.core.config import settings
from app.main import app
from app.worker import queue_health
from tests.fakes.queue import published
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

CALLS = ["pubmed_check", "pubmed_import", "zotero_sync", "zotero_retry"]


@pytest.fixture
def delay(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    """Email configured, queue up, every enqueue recorded on one mock."""
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    fake = MagicMock()
    for task in (
        pubmed_import.import_pubmed_task,
        zotero_import.import_zotero_collection_task,
        zotero_import.retry_failed_zotero_sync_task,
    ):
        monkeypatch.setattr(task, "apply_async", published(fake))
    return fake


@asynccontextmanager
async def _client(profile: UUID, db_session: AsyncSession) -> AsyncIterator[AsyncClient]:
    try:
        async with client_as(str(profile), db_session) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


async def _zotero_run(db: AsyncSession, project_id: UUID, requester: UUID) -> UUID:
    """A finished Zotero run with one failure, requested by ``requester``."""
    run_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.article_sync_runs "
            "(id, project_id, requested_by_user_id, started_at, status, source, failed) "
            "VALUES (:id, :pid, :uid, now(), 'completed', 'zotero', 1)"
        ),
        {"id": str(run_id), "pid": str(project_id), "uid": str(requester)},
    )
    return run_id


async def _run_count(db: AsyncSession, project_id: UUID) -> int:
    result = await db.execute(
        text("SELECT count(*) FROM public.article_sync_runs WHERE project_id = :pid"),
        {"pid": str(project_id)},
    )
    return int(result.scalar_one())


async def _request_of(
    call: str, db: AsyncSession, project_id: UUID, caller: UUID
) -> tuple[str, dict[str, object]]:
    """The URL and body of ``call``; a retry needs a run of the caller first."""
    pubmed = f"/api/v1/projects/{project_id}/imports/pubmed"
    match call:
        case "pubmed_check":
            return pubmed, {"pmids": ["42908551"], "dry_run": True}
        case "pubmed_import":
            return pubmed, {"pmids": ["42908551"]}
        case "zotero_sync":
            return "/api/v1/zotero/sync-collection", {
                "projectId": str(project_id),
                "collectionKey": "ABC",
            }
        case _:
            run_id = await _zotero_run(db, project_id, caller)
            return "/api/v1/zotero/sync-retry-failed", {"syncRunId": str(run_id)}


async def _post(db: AsyncSession, caller: UUID, url: str, body: dict[str, object]) -> Response:
    async with _client(caller, db) as ac:
        return await ac.post(url, json=body)


@pytest.mark.parametrize("call", CALLS)
@pytest.mark.parametrize("role", ["manager", "reviewer"])
async def test_a_reviewer_capable_member_starts_it(
    db_session: AsyncSession, delay: MagicMock, role: str, call: str
) -> None:
    project_id = await make_project(db_session)
    caller = await add_member(db_session, project_id, role)
    url, body = await _request_of(call, db_session, project_id, caller)

    response = await _post(db_session, caller, url, body)

    assert response.status_code == (200 if call == "pubmed_check" else 202), response.text
    assert delay.call_count == (0 if call == "pubmed_check" else 1)


@pytest.mark.parametrize("call", CALLS)
async def test_a_viewer_is_refused_and_nothing_starts(
    db_session: AsyncSession, delay: MagicMock, call: str
) -> None:
    project_id = await make_project(db_session)
    viewer = await add_member(db_session, project_id, "viewer")
    url, body = await _request_of(call, db_session, project_id, viewer)
    runs_before = await _run_count(db_session, project_id)

    response = await _post(db_session, viewer, url, body)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["message"] == "Reviewer role required"
    assert await _run_count(db_session, project_id) == runs_before
    assert delay.call_count == 0


@pytest.mark.parametrize("call", CALLS)
async def test_a_non_member_keeps_todays_answer(
    db_session: AsyncSession, delay: MagicMock, call: str
) -> None:
    project_id = await make_project(db_session)
    outsider = SEED.outsider_profile
    url, body = await _request_of(call, db_session, project_id, outsider)
    runs_before = await _run_count(db_session, project_id)

    response = await _post(db_session, outsider, url, body)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["message"] == (
        "Project access denied"
        if call.startswith("pubmed")
        else "User is not authorized for this project"
    )
    assert await _run_count(db_session, project_id) == runs_before
    assert delay.call_count == 0


async def test_a_viewer_still_reads_the_status_of_their_run(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    viewer = await add_member(db_session, project_id, "viewer")
    run_id = await _zotero_run(db_session, project_id, viewer)
    body = {"syncRunId": str(run_id)}

    async with _client(viewer, db_session) as ac:
        responses = [
            await ac.post("/api/v1/zotero/sync-status", json=body),
            await ac.post("/api/v1/zotero/sync-item-result", json=body),
            await ac.get(f"/api/v1/projects/{project_id}/imports/{run_id}"),
        ]

    assert [r.status_code for r in responses] == [200, 200, 200], [r.text for r in responses]
