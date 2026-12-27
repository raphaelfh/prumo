"""``count_concept`` and its route: a concept alone, and the query without it.

No test reaches NCBI. The role is read in a session of its own, so every project here is
committed.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from typing import Any
from uuid import UUID

import httpx
import pytest

from app.api.deps.pubmed import day_cache, pubmed_opener
from app.core.error_handler import RateLimitError
from app.main import app
from app.schemas.search_strategy import ConceptCounts
from app.services.pubmed_client import PubMedFetchError, PubMedSearch
from app.services.search import concept_counts
from app.services.search.day_cache import DayCache
from app.services.search.quotas import TERM_COUNTS, spend
from app.services.search.strategy import save_strategy
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, member_client, units_left
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import (
    MemoryRedis,
    PubMedStub,
    found,
    memory_cache,
    saved_strategy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

_URL = "/api/v1/projects/{}/search-strategy/concept-counts"
_HUMANS = '("Animals"[mh] NOT "Humans"[mh])'
_ALONE = '("sepsis"[tiab] OR "septic shock"[tiab])'
_WITHOUT = (
    '((("lactate"[tiab]) AND ("mortality"[tiab])) AND 2000/01/01:3000[dp] AND (english[la])) '
    f"NOT {_HUMANS}"
)


def _concept(ident: str, *terms: str) -> dict[str, Any]:
    return {
        "id": ident,
        "name": ident.upper(),
        "terms": [{"kind": "word", "text": term} for term in terms],
    }


def _three(*last: str) -> dict[str, Any]:
    """Three concepts, the last with the terms ``last``, and limits."""
    return blocks(
        concepts=[
            _concept("c1", "sepsis", "septic shock"),
            _concept("c2", "lactate"),
            _concept("c3", *last),
        ],
        limits={
            "dates": {"from_date": "2000-01-01", "reason": "r"},
            "languages": {"languages": ["english"], "reason": "r"},
            "humans": {"reason": "r"},
        },
    )


@asynccontextmanager
async def _strategy(factory: Factory, raw: dict[str, Any]) -> AsyncIterator[tuple[UUID, UUID, int]]:
    async with throwaway_project(factory) as pid:
        user = await committed_member(factory, pid)
        yield pid, user, await saved_strategy(factory, pid, user, raw)


async def _save_over(
    factory: Factory, project_id: UUID, user_id: UUID, version: int, raw: dict[str, Any]
) -> int:
    async with factory() as session:
        saved = await save_strategy(
            session,
            project_id=project_id,
            user_id=user_id,
            row_version=version,
            document=document(raw),
        )
    return saved.row_version


async def _count(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    version: int,
    stub: PubMedStub,
    cache: DayCache,
    concept_id: str = "c1",
) -> ConceptCounts:
    async with factory() as session:
        return await concept_counts.count_concept(
            session,
            project_id=project_id,
            user_id=user_id,
            strategy_version=version,
            concept_id=concept_id,
            open_client=stub.open,
            cache=cache,
        )


@asynccontextmanager
async def _route(
    factory: Factory,
    stub: PubMedStub,
    raw: dict[str, Any],
    role: str | None = "reviewer",
    cache: DayCache | None = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, str, UUID, int]]:
    cache = cache or memory_cache()
    async with member_client(factory, role) as (client, pid, user):
        author = await committed_member(factory, pid)
        version = await saved_strategy(factory, pid, author, raw)
        app.dependency_overrides[pubmed_opener] = lambda: stub.open
        app.dependency_overrides[day_cache] = lambda: cache
        try:
            yield client, _URL.format(pid), user, version
        finally:
            app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("role", "status"),
    [("reviewer", 200), ("viewer", 403), (None, 404)],
    ids=["reviewer 200", "viewer 403", "stranger 404"],
)
async def test_who_counts_a_concept(
    session_factory: Factory, role: str | None, status: int
) -> None:
    stub = PubMedStub()

    async with _route(session_factory, stub, _three("mortality"), role) as (
        client,
        url,
        user,
        version,
    ):
        response = await client.post(url, json={"strategy_version": version, "concept_id": "c1"})

    assert response.status_code == status, response.text
    assert len(stub.calls) == (2 if status == 200 else 0)
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount - len(stub.calls)


async def test_count_and_without(session_factory: Factory) -> None:
    stub = PubMedStub(lambda query: found(count=3 if query == _ALONE else 11))

    async with _route(session_factory, stub, _three("mortality")) as (client, url, _, version):
        response = await client.post(url, json={"strategy_version": version, "concept_id": "c1"})

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {"count": 3, "without": 11}
    assert stub.calls == [(_ALONE, 0), (_WITHOUT, 0)]


@pytest.mark.parametrize(
    "raw",
    [
        blocks(concepts=[_concept("c1", "sepsis"), _concept("c2", "lactate")]),
        _three(),
    ],
    ids=["two", "three, one empty"],
)
async def test_two_concepts_have_no_without(session_factory: Factory, raw: dict[str, Any]) -> None:
    stub = PubMedStub()

    async with _strategy(session_factory, raw) as (pid, user, version):
        counts = await _count(session_factory, pid, user, version, stub, memory_cache())

    assert counts == ConceptCounts(count=7, without=None)
    assert len(stub.calls) == 1


@pytest.mark.parametrize(
    ("raw", "concept_id"),
    [(_three("mortality"), "zz"), (_three(), "c3"), (text_mode("sepsis"), "c1")],
    ids=["unknown", "no_terms", "text"],
)
async def test_refused_before_quota_and_call(
    session_factory: Factory, raw: dict[str, Any], concept_id: str
) -> None:
    stub = PubMedStub()

    async with _route(session_factory, stub, raw) as (client, url, user, version):
        response = await client.post(
            url, json={"strategy_version": version, "concept_id": concept_id}
        )

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_another_version_is_409(session_factory: Factory) -> None:
    stub = PubMedStub()

    async with _route(session_factory, stub, _three("mortality")) as (client, url, user, version):
        response = await client.post(
            url, json={"strategy_version": version + 1, "concept_id": "c1"}
        )

    assert (response.status_code, response.json()["error"]["code"]) == (409, "STRATEGY_CHANGED")
    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_each_query_is_cached_on_its_own(session_factory: Factory) -> None:
    redis, stub = MemoryRedis(), PubMedStub()
    cache = DayCache(redis, today=lambda: date(2026, 3, 1))  # type: ignore[arg-type]

    async with _strategy(session_factory, _three("mortality")) as (pid, user, version):
        first = await _count(session_factory, pid, user, version, stub, cache)
        again = await _count(session_factory, pid, user, version, stub, cache)
        assert len(stub.calls) == 2
        # A change in another concept: the concept alone is still counted.
        changed = await _save_over(session_factory, pid, user, version, _three("death"))
        await _count(session_factory, pid, user, changed, stub, cache)
        assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount - 3

    assert first == again == ConceptCounts(count=7, without=7)
    assert len(stub.calls) == 3
    assert stub.calls[2][0] != _WITHOUT
    digest = hashlib.sha256(_ALONE.encode()).hexdigest()
    assert redis.values[f"search:concept:2026-03-01:{digest}"] == b"7"


@pytest.mark.parametrize(
    "kept",
    [b"seven", b"-1", b"7.5", b"", b"\xff\xfe"],
    ids=["word", "negative", "float", "empty", "not-utf8"],
)
async def test_an_unreadable_cached_count_is_counted_again(
    session_factory: Factory, kept: bytes
) -> None:
    redis, stub = MemoryRedis(), PubMedStub()
    cache = DayCache(redis, today=lambda: date(2026, 3, 1))  # type: ignore[arg-type]
    redis.values[f"search:concept:2026-03-01:{hashlib.sha256(_ALONE.encode()).hexdigest()}"] = kept

    async with _strategy(session_factory, _three()) as (pid, user, version):
        counts = await _count(session_factory, pid, user, version, stub, cache)

    assert counts == ConceptCounts(count=7, without=None)
    assert len(stub.calls) == 1


async def test_pubmed_down_is_null(session_factory: Factory) -> None:
    stub = PubMedStub(lambda _query: PubMedFetchError("down"))

    async with _strategy(session_factory, _three("mortality")) as (pid, user, version):
        counts = await _count(session_factory, pid, user, version, stub, memory_cache())

    assert counts == ConceptCounts(count=None, without=None)
    assert len(stub.calls) == 1


async def test_down_after_the_first_keeps_the_first(session_factory: Factory) -> None:
    stub = PubMedStub(lambda query: found(count=3) if query == _ALONE else PubMedFetchError("down"))

    async with _strategy(session_factory, _three("mortality")) as (pid, user, version):
        counts = await _count(session_factory, pid, user, version, stub, memory_cache())

    assert counts == ConceptCounts(count=3, without=None)


@pytest.mark.parametrize(
    ("hangs_on", "expected"),
    [("sepsis", (None, None)), ("mortality", (7, None))],
    ids=["first", "second"],
)
async def test_the_time_is_for_both(
    session_factory: Factory,
    monkeypatch: pytest.MonkeyPatch,
    hangs_on: str,
    expected: tuple[int | None, int | None],
) -> None:
    monkeypatch.setattr(concept_counts, "_ASKING_S", 0.2)

    class Hanging(PubMedStub):
        async def esearch(self, query: str, *, limit: int) -> PubMedSearch:
            answered = await super().esearch(query, limit=limit)
            if hangs_on in query:
                await asyncio.sleep(30)
            return answered

    stub = Hanging()
    async with _strategy(session_factory, _three("mortality")) as (pid, user, version):
        counts = await _count(session_factory, pid, user, version, stub, memory_cache())

    assert (counts.count, counts.without) == expected
    assert len(stub.calls) == (1 if hangs_on == "sepsis" else 2)


async def test_a_spent_quota_is_429(session_factory: Factory) -> None:
    stub, cache = PubMedStub(), memory_cache()

    async with _route(session_factory, stub, _three("mortality"), cache=cache) as (
        client,
        url,
        user,
        version,
    ):
        body = {"strategy_version": version, "concept_id": "c1"}
        for _ in range(TERM_COUNTS.amount - 1):
            spend(TERM_COUNTS, "term", user)
        response = await client.post(url, json=body)
        assert response.status_code == 429, response.text
        # The count made before the quota ended is kept.
        assert await cache.get("concept", _ALONE) == "7"
        with pytest.raises(RateLimitError):
            spend(TERM_COUNTS, "term", user)
        assert (await client.post(url, json=body)).status_code == 429

    assert stub.queries == [_ALONE]


async def test_no_transaction_is_open_while_pubmed_counts(session_factory: Factory) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []

    async with (
        _strategy(session_factory, _three("mortality")) as (pid, user, version),
        session_factory() as caller,
    ):
        stub = PubMedStub(during=lambda: seen.append((caller.in_transaction(), pool.checkedout())))
        await concept_counts.count_concept(
            caller,
            project_id=pid,
            user_id=user,
            strategy_version=version,
            concept_id="c1",
            open_client=stub.open,
            cache=memory_cache(),
        )

    assert seen == [(False, 0)] * 2
