"""The E-utilities client and its throttle gate, over ``httpx.MockTransport``.

The ``esearch_*.json`` and ``rate_limited.json`` fixtures copy what PubMed answered on
2026-12-24. No recording exists of a full id list, the reading of ``esearch_ok``, the
count of ``esearch_short_wildcard``, the status and headers of a 429, a timeout, or
``efetch`` by POST: those parts are written by hand. ``rate_limited.json`` is the body
NCBI's own page shows.
"""

import asyncio
import json
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from redis.exceptions import ConnectionError as RedisConnectionError

from app.core.config import Settings
from app.services.pubmed_client import (
    EFETCH_BATCH_SIZE,
    EFETCH_URL,
    ESEARCH_URL,
    MIN_REQUEST_INTERVAL_S,
    PubMedClient,
    PubMedFetchError,
    RedisIntervalGate,
)

_FIXTURES = Path(__file__).parents[1] / "fixtures/pubmed"
_FIXTURE_BYTES = (_FIXTURES / "efetch_batch.xml").read_bytes()
_PMIDS = ["42908551", "42875467", "42706533", "49999999"]


def _client(handler, **kwargs) -> PubMedClient:  # type: ignore[no-untyped-def]
    return PubMedClient(email="dev@prumo.test", transport=httpx.MockTransport(handler), **kwargs)


async def test_efetch_sends_etiquette_and_ids() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=_FIXTURE_BYTES)

    result = await _client(handler).efetch(_PMIDS)

    assert len(seen) == 1
    request = seen[0]
    assert request.method == "POST"
    assert str(request.url) == EFETCH_URL  # no query string: nothing sent is in the URL
    assert _form(request) == {
        "db": "pubmed",
        "retmode": "xml",
        "tool": "prumo",
        "email": "dev@prumo.test",
        "id": "42908551,42875467,42706533,49999999",
    }
    assert set(result) == {"42908551", "42875467", "42706533"}
    assert all(isinstance(v, ET.Element) and v.tag == "PubmedArticle" for v in result.values())


def _form(request: httpx.Request) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(request.content.decode()).items()}


async def test_efetch_spaces_requests_at_most_three_per_second() -> None:
    now = [100.0]
    stamps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        now[0] += seconds

    def handler(_request: httpx.Request) -> httpx.Response:
        stamps.append(now[0])
        return httpx.Response(200, content=_FIXTURE_BYTES)

    client = _client(handler, sleep=fake_sleep, clock=lambda: now[0])
    for _ in range(3):
        await client.efetch(["42908551"])

    assert len(stamps) == 3
    for earlier, later in zip(stamps, stamps[1:], strict=False):
        assert later - earlier >= MIN_REQUEST_INTERVAL_S


async def test_efetch_refuses_more_than_one_batch() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, content=_FIXTURE_BYTES)

    ids = [str(i) for i in range(EFETCH_BATCH_SIZE + 1)]
    assert len(ids) == 201
    with pytest.raises(ValueError, match="batch"):
        await _client(handler).efetch(ids)
    assert calls == []


async def test_efetch_empty_sends_nothing() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, content=_FIXTURE_BYTES)

    assert await _client(handler).efetch([]) == {}
    assert calls == []


@pytest.mark.parametrize("failure", ["status_500", "connect_error", "not_xml"])
async def test_efetch_failures_raise_fetch_error(failure: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if failure == "status_500":
            return httpx.Response(500, content=b"boom")
        if failure == "connect_error":
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(200, content=b"<PubmedArticleSet><oops")

    _, sleep = _recording_sleep()
    with pytest.raises(PubMedFetchError):
        await _client(handler, sleep=sleep).efetch(["42908551"])


@pytest.mark.parametrize(
    "body",
    [
        b"<eFetchResult><ERROR>zz-marker</ERROR></eFetchResult>",
        b"<html><body>zz-marker</body></html>",
    ],
    ids=["error", "html"],
)
async def test_efetch_refuses_an_answer_that_is_not_a_set_of_articles(body: bytes) -> None:
    handler, calls = _scripted(httpx.Response(200, content=body))

    with pytest.raises(PubMedFetchError) as raised:
        await _client(handler).efetch(["42908551"])

    assert "zz-marker" not in f"{raised.value} {raised.value!r}"
    assert len(calls) == 1


@pytest.mark.parametrize(
    "body",
    [
        b"<PubmedArticleSet></PubmedArticleSet>",
        b"<PubmedArticleSet><PubmedBookArticle/></PubmedArticleSet>",
        b"<PubmedBookArticleSet><PubmedBookArticle/></PubmedBookArticleSet>",
    ],
    ids=["empty", "book", "book-set"],
)
async def test_a_set_without_articles_is_an_answer(body: bytes) -> None:
    handler, _ = _scripted(httpx.Response(200, content=body))

    assert await _client(handler).efetch(["42908551"]) == {}


@pytest.mark.parametrize("email", ["", "  ", None], ids=["empty", "blank", "none"])
def test_client_requires_an_email(email: str | None) -> None:
    with pytest.raises(ValueError, match="email"):
        PubMedClient(email=email)  # type: ignore[arg-type]


def test_ncbi_email_is_optional() -> None:
    assert Settings.model_fields["NCBI_EMAIL"].default is None


# ---------------------------------------------------------------------------
# Retry with backoff
# ---------------------------------------------------------------------------


def _scripted(*answers: object):  # type: ignore[no-untyped-def]
    """A handler answering each request with the next scripted answer.

    An ``int`` is a bare status, an ``httpx.Response`` is returned as is, an
    exception class is raised; the list repeats its last entry when exhausted.
    """
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        answer = answers[min(len(calls), len(answers)) - 1]
        if isinstance(answer, type) and issubclass(answer, Exception):
            raise answer("boom", request=request)  # type: ignore[call-arg]
        if isinstance(answer, httpx.Response):
            return answer
        return httpx.Response(answer, content=_FIXTURE_BYTES)  # type: ignore[arg-type]

    return handler, calls


def _recording_sleep() -> tuple[list[float], Any]:
    sleeps: list[float] = []

    async def sleep(seconds: float) -> None:
        sleeps.append(seconds)

    return sleeps, sleep


def _backoffs(sleeps: list[float]) -> list[float]:
    """Sleeps longer than one throttle interval: the retry backoffs."""
    return [s for s in sleeps if s > MIN_REQUEST_INTERVAL_S]


@pytest.mark.parametrize(
    "transient",
    [429, 500, 502, 503, httpx.ReadTimeout, httpx.ConnectError],
    ids=["429", "500", "502", "503", "timeout", "connect"],
)
async def test_efetch_retries_transient_failures_then_succeeds(transient: object) -> None:
    handler, calls = _scripted(transient, transient, 200)
    sleeps, sleep = _recording_sleep()

    result = await _client(handler, sleep=sleep, clock=lambda: 0.0).efetch(_PMIDS)

    assert len(calls) == 3
    assert set(result) == {"42908551", "42875467", "42706533"}
    assert _backoffs(sleeps) == [1.0, 2.0]


async def test_efetch_gives_up_after_four_attempts() -> None:
    handler, calls = _scripted(503)
    sleeps, sleep = _recording_sleep()

    with pytest.raises(PubMedFetchError, match="503"):
        await _client(handler, sleep=sleep, clock=lambda: 0.0).efetch(_PMIDS)

    assert len(calls) == 4
    assert _backoffs(sleeps) == [1.0, 2.0, 4.0]


@pytest.mark.parametrize(
    ("retry_after", "expected"),
    [("7", 7.0), ("120", 30.0), ("Wed, 21 Oct 2026 07:28:00 GMT", 1.0)],
    ids=["seconds", "capped", "http-date-ignored"],
)
async def test_efetch_honours_retry_after_seconds(retry_after: str, expected: float) -> None:
    handler, calls = _scripted(httpx.Response(429, headers={"Retry-After": retry_after}), 200)
    sleeps, sleep = _recording_sleep()

    await _client(handler, sleep=sleep, clock=lambda: 0.0).efetch(_PMIDS)

    assert len(calls) == 2
    assert _backoffs(sleeps) == [expected]


@pytest.mark.parametrize("failure", [400, 404, "not_xml"], ids=["400", "404", "not-xml"])
async def test_efetch_does_not_retry_permanent_failures(failure: object) -> None:
    answer = (
        httpx.Response(200, content=b"<PubmedArticleSet><oops") if failure == "not_xml" else failure
    )
    handler, calls = _scripted(answer)
    sleeps, sleep = _recording_sleep()

    with pytest.raises(PubMedFetchError):
        await _client(handler, sleep=sleep, clock=lambda: 0.0).efetch(_PMIDS)

    assert len(calls) == 1
    assert _backoffs(sleeps) == []


# ---------------------------------------------------------------------------
# ESearch
# ---------------------------------------------------------------------------


def _answer(name: str, status: int = 200) -> httpx.Response:
    return httpx.Response(status, content=(_FIXTURES / f"{name}.json").read_bytes())


async def test_esearch_posts_the_query() -> None:
    handler, calls = _scripted(_answer("esearch_ok"))
    query = '"heart failure"[mh] AND "machine learning"[mh]'

    await _client(handler).esearch(query, limit=25)

    [request] = calls
    assert request.method == "POST"
    assert str(request.url) == ESEARCH_URL
    assert _form(request) == {
        "db": "pubmed",
        "retmode": "json",
        "term": query,
        "retmax": "25",
        "tool": "prumo",
        "email": "dev@prumo.test",
    }


async def test_esearch_sends_the_page_and_the_order() -> None:
    handler, calls = _scripted(_answer("esearch_ok"))

    await _client(handler).esearch("asthma", limit=10, start=30, sort="relevance")

    [request] = calls
    assert str(request.url) == ESEARCH_URL
    assert _form(request) == {
        "db": "pubmed",
        "retmode": "json",
        "term": "asthma",
        "retmax": "10",
        "retstart": "30",
        "sort": "relevance",
        "tool": "prumo",
        "email": "dev@prumo.test",
    }


async def test_the_first_page_by_relevance_sends_no_start() -> None:
    handler, calls = _scripted(_answer("esearch_ok"))

    await _client(handler).esearch("asthma", limit=10, start=0, sort="relevance")

    [request] = calls
    assert "retstart" not in _form(request)
    assert _form(request)["sort"] == "relevance"


@pytest.mark.parametrize(
    ("fixture", "count", "ids", "reading"),
    [
        (
            "esearch_ok",
            3267,
            ("41000001", "41000002", "41000003"),
            '"heart failure"[MeSH Terms] AND "machine learning"[MeSH Terms]',
        ),
        ("esearch_skipped", 154074, (), '"asthma"[MeSH Terms]'),
        (
            "esearch_short_wildcard",
            1,
            (),
            '"hea"[Title/Abstract] OR "heart fail*"[Title/Abstract] '
            'OR "heart attack"[Title/Abstract:~2]',
        ),
    ],
    ids=["ok", "skipped", "short-wildcard"],
)
async def test_esearch_reads_count_ids_and_reading(
    fixture: str, count: int, ids: tuple[str, ...], reading: str
) -> None:
    handler, _ = _scripted(_answer(fixture))

    found = await _client(handler).esearch("asthma", limit=10)

    assert (found.count, found.ids, found.reading) == (count, ids, reading)
    if fixture != "esearch_skipped":
        assert found.skipped == ()


@pytest.mark.parametrize(
    ("fixture", "count", "skipped"),
    [
        (
            "esearch_skipped",
            154074,
            ('"zqxv flurbonic cardiopathy"[tiab]', '"Heart Failurez"[mh]'),
        ),
        ("esearch_nothing", 0, ("zzqqxxnotaword", '"purple zebra telemetry syndrome"')),
    ],
    ids=["skipped", "nothing"],
)
async def test_esearch_lists_what_was_skipped(
    fixture: str, count: int, skipped: tuple[str, ...]
) -> None:
    handler, _ = _scripted(_answer(fixture))

    found = await _client(handler).esearch("asthma", limit=10)

    assert (found.count, found.skipped) == (count, skipped)


async def test_esearch_lists_each_skipped_part_once_in_every_list() -> None:
    body = {
        "count": "0",
        "idlist": [],
        "querytranslation": "",
        "errorlist": {"phrasesnotfound": ["b", "a"], "fieldsnotfound": ["c"]},
        "warninglist": {"quotedphrasesnotfound": ["a", "d"], "phrasesignored": ["e", "b"]},
    }
    handler, _ = _scripted(httpx.Response(200, json={"esearchresult": body}))

    found = await _client(handler).esearch("a", limit=10)

    assert found.skipped == ("b", "a", "c", "d", "e")


async def test_esearch_error_body_fails_without_its_text() -> None:
    handler, calls = _scripted(_answer("esearch_error"))

    with pytest.raises(PubMedFetchError) as raised:
        await _client(handler).esearch("asthma", limit=10)

    said = f"{raised.value} {raised.value!r}"
    assert "retstart" not in said
    assert "Search Backend" not in said
    assert len(calls) == 1  # not retried


@pytest.mark.parametrize("status", [200, 429])
async def test_esearch_retries_the_rate_limit_body(status: int) -> None:
    handler, calls = _scripted(_answer("rate_limited", status), _answer("esearch_ok"))
    sleeps, sleep = _recording_sleep()

    found = await _client(handler, sleep=sleep, clock=lambda: 0.0).esearch("asthma", limit=10)

    assert len(calls) == 2
    assert found.count == 3267
    assert _backoffs(sleeps) == [1.0]


async def test_esearch_gives_up_after_max_attempts() -> None:
    handler, calls = _scripted(httpx.ReadTimeout)
    sleeps, sleep = _recording_sleep()
    client = _client(handler, sleep=sleep, clock=lambda: 0.0, max_attempts=2)

    with pytest.raises(PubMedFetchError, match="ReadTimeout"):
        await client.esearch("asthma", limit=10)

    assert len(calls) == 2
    assert _backoffs(sleeps) == [1.0]


@pytest.mark.parametrize(
    "body",
    [
        b"<html>Service unavailable</html>",
        b"{}",
        b'{"esearchresult":{"count":"many","idlist":[],"querytranslation":""}}',
        b'{"esearchresult":{"count":"1","idlist":"41000001","querytranslation":""}}',
    ],
    ids=["html", "empty", "count", "ids"],
)
async def test_esearch_refuses_a_malformed_answer(body: bytes) -> None:
    handler, calls = _scripted(httpx.Response(200, content=body))

    with pytest.raises(PubMedFetchError, match="malformed"):
        await _client(handler).esearch("asthma", limit=10)

    assert len(calls) == 1


@pytest.mark.parametrize(
    "wrong",
    [
        {"querytranslation": None},
        {"querytranslation": ["asthma"]},
        {"idlist": [41000001]},
        {"idlist": ["41000001", None]},
        {"count": "-1"},
        {"errorlist": {"phrasesnotfound": "asthma"}},
        {"errorlist": {"fieldsnotfound": [1]}},
        {"warninglist": {"quotedphrasesnotfound": {"a": 1}}},
        {"warninglist": {"phrasesignored": [["a"]]}},
        {"warninglist": {"phrasesignored": None}},
    ],
    ids=lambda wrong: json.dumps(wrong),
)
async def test_esearch_refuses_a_part_of_the_wrong_type(wrong: dict[str, Any]) -> None:
    body = {"count": "1", "idlist": ["41000001"], "querytranslation": "asthma", **wrong}
    handler, _ = _scripted(httpx.Response(200, json={"esearchresult": body}))

    with pytest.raises(PubMedFetchError, match="malformed"):
        await _client(handler).esearch("asthma", limit=10)


async def test_a_query_that_cannot_be_encoded_is_a_fetch_error() -> None:
    handler, calls = _scripted(_answer("esearch_ok"))

    with pytest.raises(PubMedFetchError) as raised:
        await _client(handler).esearch("asthma \ud800", limit=10)

    # An encoding error would carry the whole query.
    assert (raised.value.__cause__, raised.value.__context__) == (None, None)
    assert "asthma" not in str(raised.value)
    assert calls == []


async def test_a_rate_limit_that_lasts_is_not_said_to_be_http_200() -> None:
    handler, calls = _scripted(_answer("rate_limited"))
    _, sleep = _recording_sleep()

    with pytest.raises(PubMedFetchError) as raised:
        await _client(handler, sleep=sleep, max_attempts=2).esearch("asthma", limit=10)

    assert str(raised.value) == "esearch was refused: too many requests"
    assert len(calls) == 2


async def test_the_deadline_ends_a_request_and_its_waits() -> None:
    async def hangs(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30)
        raise AssertionError("not ended")

    started = time.monotonic()
    with pytest.raises(PubMedFetchError, match="esearch did not answer in time"):
        await _client(hangs, deadline_s=0.05).esearch("asthma", limit=10)
    # The server's own wait counts too.
    handler, _ = _scripted(httpx.Response(429, headers={"Retry-After": "30"}))
    with pytest.raises(PubMedFetchError, match="esearch did not answer in time"):
        await _client(handler, deadline_s=0.05).esearch("asthma", limit=10)

    assert time.monotonic() - started < 5


async def test_redirects_are_not_followed() -> None:
    handler, calls = _scripted(
        httpx.Response(302, headers={"Location": "https://elsewhere.test/"}),
        _answer("esearch_ok"),
    )

    with pytest.raises(PubMedFetchError, match="302"):
        await _client(handler).esearch("asthma", limit=10)

    assert len(calls) == 1


# ---------------------------------------------------------------------------
# Shared throttle gate
# ---------------------------------------------------------------------------


class _FakeLock:
    """A lock that is free, busy, or behind a Redis that does not answer."""

    def __init__(self, owner: "_FakeRedis") -> None:
        self._owner = owner

    async def acquire(self) -> bool:
        if self._owner.down:
            raise RedisConnectionError("refused")
        return self._owner.grant

    async def release(self) -> None:
        self._owner.releases += 1


class _FakeRedis:
    def __init__(self, *, grant: bool = True, down: bool = False) -> None:
        self.grant = grant
        self.down = down
        self.releases = 0
        self.lock_calls: list[dict[str, Any]] = []

    def lock(self, name: str, **kwargs: Any) -> _FakeLock:
        self.lock_calls.append({"name": name, **kwargs})
        return _FakeLock(self)


async def test_redis_gate_sets_the_lock_and_never_releases_it() -> None:
    redis = _FakeRedis()
    handler, calls = _scripted(200)
    client = _client(handler, gate=RedisIntervalGate(redis))  # type: ignore[arg-type]

    await client.efetch(["42908551"])
    await client.efetch(["42908551"])

    assert len(calls) == 2
    [call, _] = redis.lock_calls
    assert call["name"] == "pubmed:efetch"
    assert call["timeout"] == 0.34  # the lock lives one interval: its expiry frees it
    assert call["blocking_timeout"] > 0
    assert redis.releases == 0


async def _assert_gate_refusal(redis: _FakeRedis) -> None:
    sleeps, sleep = _recording_sleep()
    handler, calls = _scripted(200)
    gate = RedisIntervalGate(redis)  # type: ignore[arg-type]

    with pytest.raises(PubMedFetchError, match="gate"):
        await _client(handler, gate=gate, sleep=sleep).efetch(["1"])

    assert calls == []
    assert len(redis.lock_calls) == 4
    assert sleeps == [1.0, 2.0, 4.0]


async def test_busy_redis_gate_is_retried_then_fails_the_fetch() -> None:
    await _assert_gate_refusal(_FakeRedis(grant=False))


async def test_an_unreachable_redis_counts_as_a_busy_gate() -> None:
    await _assert_gate_refusal(_FakeRedis(down=True))
