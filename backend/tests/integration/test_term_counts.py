"""``count_terms`` and its route. No test reaches NCBI.

The role is read in a session of its own, so every project here is committed.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from redis.exceptions import RedisError

from app.api.deps.pubmed import day_cache, pubmed_opener
from app.core.error_handler import AuthorizationError, NotFoundError
from app.main import app
from app.schemas.search_strategy import MeshTerm, NearbyTerm, Term, TermCount, WordTerm
from app.services.pubmed_client import PubMedClient, PubMedFetchError
from app.services.search import term_counts
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed
from app.services.search.quotas import TERM_COUNTS, spend
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, member_client, units_left
from tests.integration.helpers.search_terms import MemoryRedis, PubMedStub, found, memory_cache
from tests.integration.helpers.shared_fixtures import throwaway_project

_URL = "/api/v1/projects/{}/search-strategy/term-counts"
_FIXTURES = Path(__file__).parents[1] / "fixtures/pubmed"


def _words(*texts: str) -> list[Term]:
    return [WordTerm(kind="word", text=text) for text in texts]


@asynccontextmanager
async def _reviewer(factory: Factory) -> AsyncIterator[tuple[UUID, UUID]]:
    async with throwaway_project(factory) as pid:
        yield pid, await committed_member(factory, pid)


async def _count(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    terms: Sequence[Term],
    opener: OpenPubMed,
    cache: DayCache,
) -> list[TermCount]:
    async with factory() as session:
        return await term_counts.count_terms(
            session,
            project_id=project_id,
            user_id=user_id,
            terms=terms,
            open_client=opener,
            cache=cache,
        )


def _states(counts: list[TermCount]) -> list[tuple[str, int | None, bool]]:
    return [(item.status, item.count, item.skipped) for item in counts]


async def test_each_term_is_counted_alone(session_factory: Factory) -> None:
    stub = PubMedStub()
    terms: list[Term] = [
        MeshTerm(kind="mesh", heading="Heart Failure", descriptor="D006333"),
        NearbyTerm(kind="nearby", text="heart failure"),
    ]

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(session_factory, pid, user, terms, stub.open, memory_cache())

    assert _states(counts) == [("counted", 7, False)] * 2
    assert stub.calls == [('"Heart Failure"[mh]', 0), ('"heart failure"[tiab:~0]', 0)]


async def test_a_phrase_outside_the_index_is_skipped(session_factory: Factory) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=(_FIXTURES / "esearch_skipped.json").read_bytes())

    @asynccontextmanager
    async def opener() -> AsyncIterator[PubMedClient]:
        yield PubMedClient(email="dev@prumo.test", transport=httpx.MockTransport(handler))

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(
            session_factory, pid, user, _words("zqxv flurbonic"), opener, memory_cache()
        )

    assert _states(counts) == [("counted", 154074, True)]


async def test_a_term_counted_today_costs_nothing(session_factory: Factory) -> None:
    redis, stub = MemoryRedis(), PubMedStub()
    today = [date(2026, 3, 1)]
    cache = DayCache(redis, today=lambda: today[0])  # type: ignore[arg-type]

    async with _reviewer(session_factory) as (pid, user):
        terms = _words("sepsis")
        first = await _count(session_factory, pid, user, terms, stub.open, cache)
        again = await _count(session_factory, pid, user, terms, stub.open, cache)
        assert len(stub.calls) == 1
        today[0] = date(2026, 3, 2)
        await _count(session_factory, pid, user, terms, stub.open, cache)

    assert first == again
    assert len(stub.calls) == 2
    assert redis.lifetimes == {86_400}
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount - 2


@pytest.mark.parametrize(
    "kept",
    [b"not json", b'{"status": "counted"}', b"[7]", b"\xff\xfe"],
    ids=["not-json", "fields-missing", "not-an-object", "not-utf8"],
)
async def test_an_unreadable_cached_value_is_counted_again(
    session_factory: Factory, kept: bytes
) -> None:
    redis, stub = MemoryRedis(), PubMedStub()
    cache = DayCache(redis, today=lambda: date(2026, 3, 1))  # type: ignore[arg-type]
    digest = hashlib.sha256(b'"sepsis"[tiab]').hexdigest()
    redis.values[f"search:term:2026-03-01:{digest}"] = kept

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(session_factory, pid, user, _words("sepsis"), stub.open, cache)
        again = await _count(session_factory, pid, user, _words("sepsis"), stub.open, cache)

    assert _states(counts) == _states(again) == [("counted", 7, False)]
    # The new answer replaced the unreadable one.
    assert len(stub.calls) == 1


async def test_the_cache_key_holds_no_term(session_factory: Factory) -> None:
    redis = MemoryRedis()
    cache = DayCache(redis, today=lambda: date(2026, 3, 1))  # type: ignore[arg-type]

    async with _reviewer(session_factory) as (pid, user):
        await _count(session_factory, pid, user, _words("sepsis"), PubMedStub().open, cache)

    digest = hashlib.sha256(b'"sepsis"[tiab]').hexdigest()
    assert list(redis.values) == [f"search:term:2026-03-01:{digest}"]


async def test_without_redis_it_still_counts(session_factory: Factory) -> None:
    class Down:
        async def get(self, *_args: object) -> None:
            raise RedisError("down")

        async def set(self, *_args: object, **_kwargs: object) -> None:
            raise RedisError("down")

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(
            session_factory,
            pid,
            user,
            _words("sepsis"),
            PubMedStub().open,
            DayCache(Down()),  # type: ignore[arg-type]
        )

    assert _states(counts) == [("counted", 7, False)]


async def test_when_pubmed_stops_the_rest_is_not_asked(session_factory: Factory) -> None:
    stub = PubMedStub(lambda query: PubMedFetchError("down") if "two" in query else found(count=7))

    async with _reviewer(session_factory) as (pid, user):
        cache = memory_cache()
        terms = _words("one", "two", "three", "four")
        counts = await _count(session_factory, pid, user, terms, stub.open, cache)
        assert len(stub.calls) == 2
        # What failed was not cached; what was counted is answered after the failure.
        again = await _count(session_factory, pid, user, _words("two", "one"), stub.open, cache)

    assert _states(counts) == [
        ("counted", 7, False),
        ("failed", None, False),
        ("not_counted", None, False),
        ("not_counted", None, False),
    ]
    assert [item.status for item in again] == ["failed", "counted"]
    assert len(stub.calls) == 3


async def test_the_time_ends_in_the_middle_of_a_batch(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(term_counts, "_ASKING_S", 0.2)

    class Hanging(PubMedStub):
        async def esearch(self, query: str, *, limit: int) -> Any:
            answered = await super().esearch(query, limit=limit)
            if "two" in query:
                await asyncio.sleep(30)
            return answered

    stub = Hanging()
    async with _reviewer(session_factory) as (pid, user):
        terms = _words("one", "two", "three")
        counts = await _count(session_factory, pid, user, terms, stub.open, memory_cache())

    assert [item.status for item in counts] == ["counted", "not_counted", "not_counted"]
    assert len(stub.calls) == 2


@pytest.mark.parametrize(("role", "error"), [(None, NotFoundError), ("viewer", AuthorizationError)])
async def test_who_may_count_terms(
    session_factory: Factory, role: str | None, error: type[Exception]
) -> None:
    stub = PubMedStub()

    async with throwaway_project(session_factory) as pid:
        user = uuid4() if role is None else await committed_member(session_factory, pid, role)
        with pytest.raises(error):
            await _count(session_factory, pid, user, _words("sepsis"), stub.open, memory_cache())

    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_no_transaction_is_open_while_pubmed_answers(session_factory: Factory) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []

    async with _reviewer(session_factory) as (pid, user), session_factory() as caller:
        stub = PubMedStub(during=lambda: seen.append((caller.in_transaction(), pool.checkedout())))
        await term_counts.count_terms(
            caller,
            project_id=pid,
            user_id=user,
            terms=_words("one", "two"),
            open_client=stub.open,
            cache=memory_cache(),
        )

    assert seen == [(False, 0)] * 2


# =================== the route ===================


@asynccontextmanager
async def _route(
    factory: Factory, stub: PubMedStub
) -> AsyncIterator[tuple[httpx.AsyncClient, str, UUID]]:
    cache = memory_cache()
    async with member_client(factory) as (client, pid, user):
        app.dependency_overrides[pubmed_opener] = lambda: stub.open
        app.dependency_overrides[day_cache] = lambda: cache
        try:
            yield client, _URL.format(pid), user
        finally:
            app.dependency_overrides.clear()


def _body(*texts: str) -> dict[str, Any]:
    return {"terms": [{"kind": "word", "text": text} for text in texts]}


async def test_the_quota_ends_in_the_middle_of_a_batch(session_factory: Factory) -> None:
    stub = PubMedStub()

    async with _route(session_factory, stub) as (client, url, user):
        for _ in range(TERM_COUNTS.amount - 2):
            spend(TERM_COUNTS, "term", user)
        response = await client.post(url, json=_body("a1", "b2", "c3", "d4", "e5"))

    assert response.status_code == 200, response.text
    counted = {"status": "counted", "count": 7, "skipped": False}
    not_counted = {"status": "not_counted", "count": None, "skipped": False}
    assert response.json()["data"]["counts"] == [counted] * 2 + [not_counted] * 3
    assert len(stub.calls) == 2


@pytest.mark.parametrize("terms", [0, 6], ids=["none", "six"])
async def test_six_terms_are_refused(session_factory: Factory, terms: int) -> None:
    stub = PubMedStub()

    async with _route(session_factory, stub) as (client, url, _user):
        response = await client.post(url, json=_body(*(f"t{n}" for n in range(terms))))

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert stub.calls == []
