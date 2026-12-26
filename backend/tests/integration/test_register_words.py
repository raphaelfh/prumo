"""``count_words`` and its route. No test reaches ClinicalTrials.gov.

The role is read in a session of its own, so every project here is committed.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import logfire
import pytest
from structlog.testing import capture_logs

from app.api.deps.clinicaltrials import clinicaltrials_opener
from app.api.deps.pubmed import day_cache
from app.core.error_handler import AuthorizationError, NotFoundError
from app.main import app
from app.schemas.register_search import RegisterWordCount
from app.services.search import register_words
from app.services.search.day_cache import DayCache
from app.services.search.quotas import REGISTER_WORDS, spend
from app.services.search.register_run import OpenRegister
from tests.integration.helpers.register_search import RegisterStub
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, member_client, units_left
from tests.integration.helpers.search_terms import MemoryRedis, memory_cache
from tests.integration.helpers.shared_fixtures import throwaway_project
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_URL = "/api/v1/projects/{}/searches/clinicaltrials/words"
_FIXTURES = Path(__file__).parents[1] / "fixtures/ctgov"
_MARKER = "zz-marker-word"


def _asked(register: RegisterStub) -> list[str]:
    return [request.url.params["query.term"] for request in register.pages]


def _states(counts: list[RegisterWordCount]) -> list[tuple[str, int | None]]:
    return [(item.status, item.count) for item in counts]


@asynccontextmanager
async def _reviewer(factory: Factory) -> AsyncIterator[tuple[UUID, UUID]]:
    async with throwaway_project(factory) as pid:
        yield pid, await committed_member(factory, pid)


async def _count(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    words: Sequence[str],
    opener: OpenRegister,
    cache: DayCache,
) -> list[RegisterWordCount]:
    async with factory() as session:
        return await register_words.count_words(
            session,
            project_id=project_id,
            user_id=user_id,
            words=words,
            open_client=opener,
            cache=cache,
        )


def _recorded(register: RegisterStub) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        heart = request.url.params["query.term"] == '"heart attack"'
        name = "phrase_heart.json" if heart else "unknown.json"
        return httpx.Response(200, content=(_FIXTURES / name).read_bytes())

    register.broken = answer


async def test_each_word_is_counted_alone(session_factory: Factory) -> None:
    register = RegisterStub()
    _recorded(register)
    words = ["heart attack", "zzqxvbnm"]

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(session_factory, pid, user, words, register.open, memory_cache())

    assert _states(counts) == [("counted", 13014), ("counted", 0)]
    assert _asked(register) == ['"heart attack"', '"zzqxvbnm"']


async def test_a_word_counted_today_costs_nothing(session_factory: Factory) -> None:
    redis, register = MemoryRedis(), RegisterStub()
    today = [date(2026, 3, 1)]
    cache = DayCache(redis, today=lambda: today[0])  # type: ignore[arg-type]

    async with _reviewer(session_factory) as (pid, user):
        first = await _count(session_factory, pid, user, ["sepsis"], register.open, cache)
        again = await _count(session_factory, pid, user, ["sepsis"], register.open, cache)
        assert len(register.requests) == 1
        today[0] = date(2026, 3, 2)
        await _count(session_factory, pid, user, ["sepsis"], register.open, cache)

    assert first == again
    assert len(register.requests) == 2
    assert redis.lifetimes == {86_400}
    assert units_left(REGISTER_WORDS, "register_words", user) == REGISTER_WORDS.amount - 2


async def test_a_pubmed_count_is_not_taken_for_a_register_count(session_factory: Factory) -> None:
    redis, register = MemoryRedis(), RegisterStub()
    cache = DayCache(redis, today=lambda: date(2026, 3, 1))  # type: ignore[arg-type]
    kept = '{"status": "counted", "count": 99, "skipped": false}'
    await cache.put("term", '"sepsis"', kept)

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(session_factory, pid, user, ["sepsis"], register.open, cache)

    assert _states(counts) == [("counted", 3)]
    assert [key.split(":")[1] for key in redis.values] == ["term", "ctgov"]


async def test_an_unreadable_cached_value_is_counted_again(session_factory: Factory) -> None:
    register, cache = RegisterStub(), memory_cache()
    await cache.put("ctgov", '"sepsis"', "not json")

    async with _reviewer(session_factory) as (pid, user):
        counts = await _count(session_factory, pid, user, ["sepsis"], register.open, cache)

    assert _states(counts) == [("counted", 3)]


async def test_a_spent_quota_leaves_the_rest_not_counted(session_factory: Factory) -> None:
    register, cache = RegisterStub(), memory_cache()

    async with _reviewer(session_factory) as (pid, user):
        await _count(session_factory, pid, user, ["kept"], register.open, cache)
        for _ in range(REGISTER_WORDS.amount - 2):
            spend(REGISTER_WORDS, "register_words", user)
        words = ["one", "two", "three", "kept"]
        counts = await _count(session_factory, pid, user, words, register.open, cache)

    # What was counted today is answered after the quota ended.
    assert _states(counts) == [
        ("counted", 3),
        ("not_counted", None),
        ("not_counted", None),
        ("counted", 3),
    ]
    assert _asked(register) == ['"kept"', '"one"']


async def test_after_a_failure_nothing_more_is_asked(session_factory: Factory) -> None:
    register, cache = RegisterStub(), memory_cache()

    def answer(request: httpx.Request) -> httpx.Response:
        if "two" in request.url.params["query.term"]:
            return httpx.Response(400)
        return httpx.Response(200, json={"totalCount": 7, "studies": []})

    register.broken = answer
    async with _reviewer(session_factory) as (pid, user):
        words = ["one", "two", "three"]
        counts = await _count(session_factory, pid, user, words, register.open, cache)
        assert len(register.requests) == 2
        # What failed was not cached.
        again = await _count(session_factory, pid, user, ["two"], register.open, cache)

    assert _states(counts) == [("counted", 7), ("failed", None), ("not_counted", None)]
    assert _states(again) == [("failed", None)]
    assert len(register.requests) == 3


async def test_the_deadline_of_a_batch_holds(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert register_words._ASKING_S == 25
    monkeypatch.setattr(register_words, "_ASKING_S", 0.2)
    register = RegisterStub()

    async def answer(request: httpx.Request) -> httpx.Response:
        if "two" in request.url.params["query.term"]:
            await asyncio.sleep(30)
        return await register.answer(request)

    @asynccontextmanager
    async def opener() -> AsyncIterator[object]:
        client = register.client()
        client._transport = httpx.MockTransport(answer)
        yield client

    async with _reviewer(session_factory) as (pid, user):
        words = ["one", "two", "three"]
        counts = await _count(session_factory, pid, user, words, opener, memory_cache())  # type: ignore[arg-type]

    assert _states(counts) == [("counted", 3), ("not_counted", None), ("not_counted", None)]
    assert _asked(register) == ['"one"']


async def test_no_transaction_is_open_while_the_register_answers(
    session_factory: Factory,
) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []
    register = RegisterStub()

    async with _reviewer(session_factory) as (pid, user), session_factory() as caller:
        register.during = lambda: seen.append((caller.in_transaction(), pool.checkedout()))
        await register_words.count_words(
            caller,
            project_id=pid,
            user_id=user,
            words=["one"],
            open_client=register.open,
            cache=memory_cache(),
        )

    assert seen == [(False, 0)]


# =================== the route ===================


@asynccontextmanager
async def _route(
    factory: Factory, register: RegisterStub, role: str | None = "reviewer"
) -> AsyncIterator[tuple[httpx.AsyncClient, str, UUID]]:
    cache = memory_cache()
    async with member_client(factory, role) as (client, pid, user):
        app.dependency_overrides[clinicaltrials_opener] = lambda: register.open
        app.dependency_overrides[day_cache] = lambda: cache
        try:
            yield client, _URL.format(pid), user
        finally:
            app.dependency_overrides.clear()


async def test_the_counts_come_in_the_order_asked(session_factory: Factory) -> None:
    register = RegisterStub()
    _recorded(register)

    async with _route(session_factory, register) as (client, url, _user):
        response = await client.post(url, json={"words": ["zzqxvbnm", "heart attack"]})

    assert response.status_code == 200, response.text
    assert response.json()["data"]["counts"] == [
        {"status": "counted", "count": 0},
        {"status": "counted", "count": 13014},
    ]


@pytest.mark.parametrize("words", [0, 6], ids=["none", "six"])
async def test_six_words_are_refused(session_factory: Factory, words: int) -> None:
    register = RegisterStub()

    async with _route(session_factory, register) as (client, url, user):
        response = await client.post(url, json={"words": [f"w{n}" for n in range(words)]})

    assert (response.status_code, response.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert register.requests == []
    assert units_left(REGISTER_WORDS, "register_words", user) == REGISTER_WORDS.amount


@pytest.mark.parametrize(
    ("word", "code"),
    [
        ("readmi*", "VALIDATION_ERROR"),
        ('a "b"', "VALIDATION_ERROR"),
        ("a\\b", "VALIDATION_ERROR"),
        # Curly quotation marks are refused where the expression is printed.
        ("a “b”", "REGISTER_EXPRESSION_REFUSED"),
    ],
    ids=["star", "quote", "backslash", "curly-quote"],
)
async def test_a_star_is_refused(session_factory: Factory, word: str, code: str) -> None:
    register = RegisterStub()

    async with _route(session_factory, register) as (client, url, user):
        response = await client.post(url, json={"words": ["asthma", word]})

    assert (response.status_code, response.json()["error"]["code"]) == (422, code)
    assert register.requests == []
    assert units_left(REGISTER_WORDS, "register_words", user) == REGISTER_WORDS.amount


@pytest.mark.parametrize(
    ("role", "status", "error"),
    [("viewer", 403, AuthorizationError), (None, 404, NotFoundError)],
    ids=["viewer", "stranger"],
)
async def test_a_viewer_and_a_stranger_cost_nothing(
    session_factory: Factory, role: str | None, status: int, error: type[Exception]
) -> None:
    register = RegisterStub()

    async with _route(session_factory, register, role) as (client, url, user):
        response = await client.post(url, json={"words": ["sepsis"]})
    async with throwaway_project(session_factory) as pid:
        other = uuid4() if role is None else await committed_member(session_factory, pid, role)
        with pytest.raises(error):
            await _count(session_factory, pid, other, ["a “b”"], register.open, memory_cache())

    assert response.status_code == status, response.text
    assert register.requests == []
    assert units_left(REGISTER_WORDS, "register_words", user) == REGISTER_WORDS.amount


def _echo(status: int):  # type: ignore[no-untyped-def]
    return lambda request: httpx.Response(status, content=str(request.url).encode())


@pytest.mark.usefixtures("logging_set_up")
async def test_no_word_is_in_a_log_or_an_error(
    session_factory: Factory, caplog: pytest.LogCaptureFixture
) -> None:
    register, exporter = RegisterStub(), span_exporter()
    answers: list[httpx.Response] = []

    with capture_logs() as logs:
        async with _route(session_factory, register) as (client, url, _user):
            for broken, words in (
                (None, [_MARKER]),
                (_echo(400), [f"{_MARKER} a"]),
                (_echo(500), [f"{_MARKER} b"]),
                (_echo(200), [f"{_MARKER} c"]),
                (None, [f"{_MARKER}*"]),
                (None, [f"{_MARKER} “d”"]),
                (None, [_MARKER] * 6),
            ):
                register.broken = broken
                with logfire.span("probe"):
                    answers.append(await client.post(url, json={"words": words}))

    assert [a.status_code for a in answers] == [200, 200, 200, 200, 422, 422, 422]
    assert any(_MARKER in str(request.url) for request in register.pages)
    assert all(_MARKER not in a.text for a in answers)
    assert_sent_nowhere(_MARKER, exporter, logs, caplog)
    assert logs or caplog.records
