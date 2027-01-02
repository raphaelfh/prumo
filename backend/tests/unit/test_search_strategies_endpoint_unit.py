"""The search strategy handler coroutines, called directly.

Handler lines driven through httpx ASGITransport register no coverage, so the
handler's own body needs a direct call.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import search_strategies as ep
from app.core.error_handler import NotFoundError
from app.schemas.protocol_query import ProtocolQueryRead
from app.schemas.search_strategy import (
    ConceptCounts,
    ConceptCountsRequest,
    KnownArticlesCheck,
    KnownArticlesRead,
    MeshHeadingQuery,
    MeshHeadingRead,
    MeshSearch,
    ProtocolLimitFields,
    StrategyPageRead,
    StrategyRead,
    StrategySave,
    TermCount,
    TermCountsRequest,
    TextStrategy,
    WordTerm,
)
from app.services.mesh_client import MeshHeading

_DOCUMENT = TextStrategy(version=1, mode="text", query_text="sepsis", known_articles=[], reused=[])


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))


async def test_the_page_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    page = StrategyPageRead(strategy=None, concepts=[], keywords=[], can_review=True)
    member = AsyncMock(return_value=True)
    service = AsyncMock(return_value=page)
    monkeypatch.setattr(ep, "is_project_member", member)
    monkeypatch.setattr(ep, "read_page", service)

    response = await ep.read_search_strategy.__wrapped__(
        project_id=project_id, request=_request(), db="db", user_sub=user_sub
    )

    assert (response.data, response.trace_id) == (page, "t-1")
    member.assert_awaited_once_with("db", project_id, user_sub)
    service.assert_awaited_once_with("db", project_id=project_id, user_id=user_sub)


async def test_a_non_member_reads_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    service = AsyncMock()
    monkeypatch.setattr(ep, "is_project_member", AsyncMock(return_value=False))
    monkeypatch.setattr(ep, "read_page", service)

    with pytest.raises(NotFoundError, match="Project not found"):
        await ep.read_search_strategy.__wrapped__(
            project_id=uuid4(), request=_request(), db="db", user_sub=uuid4()
        )

    service.assert_not_awaited()


async def test_a_save_is_forwarded(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    saved = StrategyRead(
        row_version=4,
        document=_DOCUMENT,
        query_text="sepsis",
        updated_at=datetime(2026, 3, 1, tzinfo=UTC),
        updated_by_name=None,
        protocol_fields=ProtocolLimitFields(),
    )
    gate = AsyncMock()
    service = AsyncMock(return_value=saved)
    monkeypatch.setattr(ep, "ensure_can_search", gate)
    monkeypatch.setattr(ep, "save_strategy", service)

    response = await ep.save_search_strategy.__wrapped__(
        project_id=project_id,
        body=StrategySave(row_version=3, document=_DOCUMENT),
        request=_request(),
        db="db",
        user_sub=user_sub,
    )

    assert (response.data, response.trace_id) == (saved, "t-1")
    gate.assert_awaited_once_with("db", project_id, user_sub)
    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, row_version=3, document=_DOCUMENT
    )


async def test_the_headings_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    service = AsyncMock(return_value=[MeshHeading(descriptor="D006333", heading="Heart Failure")])
    monkeypatch.setattr(ep, "find_headings", service)

    response = await ep.search_mesh_headings.__wrapped__(
        project_id=project_id,
        body=MeshSearch(text="heart"),
        request=_request(),
        db="db",
        user_sub=user_sub,
        client="client",
    )

    assert response.data is not None
    assert [hit.model_dump() for hit in response.data.headings] == [
        {"descriptor": "D006333", "heading": "Heart Failure"}
    ]
    assert response.trace_id == "t-1"
    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, text="heart", client="client"
    )


async def test_a_heading_is_returned_with_its_synonyms(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    read = MeshHeadingRead(
        descriptor="D006333", heading="Heart Failure", synonyms=["Cardiac Failure"]
    )
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "known_heading", service)

    response = await ep.read_mesh_heading.__wrapped__(
        project_id=project_id,
        body=MeshHeadingQuery(heading="heart failure"),
        request=_request(),
        db="db",
        user_sub=user_sub,
        client="client",
    )

    assert (response.data, response.trace_id) == (read, "t-1")
    service.assert_awaited_once_with(
        "db", project_id=project_id, user_id=user_sub, heading="heart failure", client="client"
    )


async def test_the_counts_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    counted = TermCount(status="counted", count=7, skipped=False)
    service = AsyncMock(return_value=[counted])
    monkeypatch.setattr(ep, "count_terms", service)
    terms = [WordTerm(kind="word", text="sepsis")]

    response = await ep.count_search_terms.__wrapped__(
        project_id=project_id,
        body=TermCountsRequest(terms=terms),
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
        cache="cache",
    )

    assert response.data is not None
    assert (response.data.counts, response.trace_id) == ([counted], "t-1")
    service.assert_awaited_once_with(
        "db",
        project_id=project_id,
        user_id=user_sub,
        terms=terms,
        open_client="opener",
        cache="cache",
    )


async def test_the_known_articles_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    read = KnownArticlesRead(articles=[], checked_at=datetime(2026, 3, 1, tzinfo=UTC))
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "check_known_articles", service)

    response = await ep.check_search_known_articles.__wrapped__(
        project_id=project_id,
        body=KnownArticlesCheck(strategy_version=3),
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
        cache="cache",
    )

    assert (response.data, response.trace_id) == (read, "t-1")
    service.assert_awaited_once_with(
        "db",
        project_id=project_id,
        user_id=user_sub,
        version=3,
        open_client="opener",
        cache="cache",
    )


async def test_read_protocol_query_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    read = ProtocolQueryRead(
        origin="typed",
        query_text=None,
        strategy_version=None,
        document=None,
        saved_at=None,
        saved_by_name=None,
        written=None,
        databases=[],
        protocol_text="prose",
        protocol_version=2,
        question_changed=False,
    )
    member = AsyncMock(return_value=False)
    service = AsyncMock(return_value=read)
    monkeypatch.setattr(ep, "is_project_member", member)
    monkeypatch.setattr(ep, "read_protocol_query", service)

    async def call():  # type: ignore[no-untyped-def]
        return await ep.read_search_strategy_protocol.__wrapped__(
            project_id=project_id, request=_request(), db="db", user_sub=user_sub
        )

    with pytest.raises(NotFoundError, match="Project not found"):
        await call()
    service.assert_not_awaited()

    member.return_value = True
    response = await call()

    assert (response.data, response.trace_id) == (read, "t-1")
    member.assert_awaited_with("db", project_id, user_sub)
    service.assert_awaited_once_with("db", project_id)


async def test_the_counts_of_a_concept_are_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user_sub = uuid4(), uuid4()
    counts = ConceptCounts(count=3, without=None)
    service = AsyncMock(return_value=counts)
    monkeypatch.setattr(ep, "count_concept", service)

    response = await ep.count_search_concept.__wrapped__(
        project_id=project_id,
        body=ConceptCountsRequest(strategy_version=3, concept_id="c1"),
        request=_request(),
        db="db",
        user_sub=user_sub,
        open_client="opener",
        cache="cache",
    )

    assert (response.data, response.trace_id) == (counts, "t-1")
    service.assert_awaited_once_with(
        "db",
        project_id=project_id,
        user_id=user_sub,
        strategy_version=3,
        concept_id="c1",
        open_client="opener",
        cache="cache",
    )
