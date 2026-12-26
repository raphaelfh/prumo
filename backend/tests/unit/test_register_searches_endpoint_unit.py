"""The ClinicalTrials.gov handler coroutines and the choice of the import task, called directly.

Handler lines driven through httpx ASGITransport register no coverage.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.api.deps.clinicaltrials import clinicaltrials_opener
from app.api.v1.endpoints import pubmed_import, pubmed_searches
from app.api.v1.endpoints import register_searches as ep
from app.schemas.register_search import (
    RegisterCheck,
    RegisterPick,
    RegisterRunQuery,
    RegisterWordCount,
    RegisterWordsRequest,
)
from app.services.search.queued_run import QueuedImport
from app.services.search.register_run import web_clinicaltrials_client

_PICK = {"strategy_version": 2, "concept_ids": ["c1"]}


def _request() -> Any:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


def _saved(sync_run_id: Any) -> QueuedImport:
    return QueuedImport(
        search_id=uuid4(),
        sync_run_id=sync_run_id,
        count=1,
        source="clinicaltrials",
        ids=["NCT00000001"],
    )


def test_the_opener_is_the_web_client() -> None:
    assert clinicaltrials_opener() is web_clinicaltrials_client


async def test_the_check_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    read = RegisterCheck(expression='("a")', count=3, words=[], left_out=[], as_phrase=[])
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "check_register", service)
    project_id, user_sub, pick = uuid4(), uuid4(), RegisterPick(**_PICK)

    response = await ep.check_register_search.__wrapped__(
        project_id=project_id,
        body=pick,
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
    )

    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, pick=pick, open_client="opener"
    )
    assert (response.data, response.trace_id) == (read, "t-1")


async def test_the_word_counts_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    counts = [RegisterWordCount(status="counted", count=3)]
    service = AsyncMock(return_value=counts)
    monkeypatch.setattr(ep, "count_words", service)
    project_id, user_sub = uuid4(), uuid4()

    response = await ep.count_register_words.__wrapped__(
        project_id=project_id,
        body=RegisterWordsRequest(words=["asthma"]),
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
        cache="cache",
    )

    service.assert_awaited_once_with(
        "db",
        project_id=project_id,
        user_id=user_sub,
        words=["asthma"],
        open_client="opener",
        cache="cache",
    )
    assert (response.data.counts, response.trace_id) == (counts, "t-1")


@pytest.mark.parametrize(("queued", "import_status"), [(True, "pending"), (False, "failed")])
async def test_a_saved_run_is_queued_or_said_to_have_failed(
    monkeypatch: pytest.MonkeyPatch, queued: bool, import_status: str
) -> None:
    saved = _saved(uuid4())
    service, enqueue = AsyncMock(return_value=saved), AsyncMock(return_value=queued)
    monkeypatch.setattr(ep, "run_register_search", service)
    monkeypatch.setattr(pubmed_searches, "enqueue_import", enqueue)
    project_id, user_sub, query = uuid4(), uuid4(), RegisterRunQuery(**_PICK)

    response = await ep.run_register_query.__wrapped__(
        project_id=project_id,
        body=query,
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
    )

    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, query=query, open_client="opener"
    )
    enqueue.assert_awaited_once_with(
        "db",
        project_id=project_id,
        sync_run_id=saved.sync_run_id,
        source="clinicaltrials",
        ids=["NCT00000001"],
        trace_id="t-1",
    )
    assert response.data.model_dump() == {
        "search_id": saved.search_id,
        "sync_run_id": saved.sync_run_id,
        "count": 1,
        "import_status": import_status,
    }


@pytest.mark.parametrize(
    ("source", "task", "other", "ids_name"),
    [
        ("pubmed", "import_pubmed_task", "import_register_task", "pmids"),
        ("clinicaltrials", "import_register_task", "import_pubmed_task", "nct_ids"),
    ],
)
async def test_the_source_picks_the_task(
    monkeypatch: pytest.MonkeyPatch, source: str, task: str, other: str, ids_name: str
) -> None:
    picked, left = MagicMock(), MagicMock()
    monkeypatch.setattr(pubmed_import, task, picked)
    monkeypatch.setattr(pubmed_import, other, left)
    project_id, sync_run_id = uuid4(), uuid4()

    assert await pubmed_import.enqueue_import(
        "db",  # type: ignore[arg-type]
        project_id=project_id,
        sync_run_id=sync_run_id,
        source=source,
        ids=["1"],
        trace_id="t-1",
    )

    picked.delay.assert_called_once_with(
        project_id=str(project_id),
        sync_run_id=str(sync_run_id),
        trace_id="t-1",
        **{ids_name: ["1"]},
    )
    left.delay.assert_not_called()
