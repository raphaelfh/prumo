"""
PubMed E-utilities client: ``esearch`` and ``efetch``.

Both send a POST form, so a query and the contact address are never in a URL.
Parses with stdlib ``xml.etree.ElementTree``: the bundled expat refuses
entity-expansion bombs and ElementTree never fetches external DTDs.

Every request passes through a :class:`RequestGate` that spaces request starts
to keep NCBI's 3 requests/s. The default gate spaces one client's requests; the
worker passes :class:`RedisIntervalGate`, one lock for every task and worker, so
the whole deployment stays under the limit from its one IP.
"""

from __future__ import annotations

import asyncio
import time
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError

ESEARCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
EFETCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
EFETCH_BATCH_SIZE = 200
MAX_SEARCH_RECORDS = 9_999  # what PubMed's ESearch can list
# NCBI allows 3 requests per second without an API key.
MIN_REQUEST_INTERVAL_S = 0.34
# Attempts per request; the waits between them double from the first.
MAX_ATTEMPTS = 4
FIRST_BACKOFF_S = 1.0
MAX_RETRY_AFTER_S = 30.0
GATE_LOCK_KEY = "pubmed:efetch"

Sleep = Callable[[float], Awaitable[None]]
Clock = Callable[[], float]


class PubMedFetchError(Exception):
    """A PubMed request failed (transport, HTTP status, or an answer it cannot read).

    Its text is logged: fixed words, a status or an exception's type, never what was sent or
    answered.
    """


class GateBusyError(Exception):
    """The shared throttle gate was not passed within its blocking wait."""


@dataclass(frozen=True)
class PubMedSearch:
    count: int
    ids: tuple[str, ...]
    reading: str  # PubMed's ``querytranslation``
    skipped: tuple[str, ...]  # distinct, in PubMed's order


class RequestGate(Protocol):
    async def wait(self) -> None:
        """Return when a request may start."""
        ...


class IntervalGate:
    """In-process spacing: one client's requests start at least one interval apart."""

    def __init__(self, *, sleep: Sleep, clock: Clock) -> None:
        self._sleep = sleep
        self._clock = clock
        self._last_start: float | None = None

    async def wait(self) -> None:
        if self._last_start is not None:
            remaining = MIN_REQUEST_INTERVAL_S - (self._clock() - self._last_start)
            if remaining > 0:
                await self._sleep(remaining)
        self._last_start = self._clock()


class RedisIntervalGate:
    """One Redis lock for every request of the deployment to one service.

    A request starts by setting the lock, which lives one interval and is never
    released: two requests anywhere start at least that far apart, however long
    they take, and a crashed process holds nothing. The defaults are PubMed's.
    """

    def __init__(
        self,
        redis: Redis,
        *,
        blocking_timeout_s: float = 60.0,
        key: str = GATE_LOCK_KEY,
        interval_s: float = MIN_REQUEST_INTERVAL_S,
    ) -> None:
        self._redis = redis
        self._blocking_timeout_s = blocking_timeout_s
        self._key = key
        self._interval_s = interval_s

    async def wait(self) -> None:
        lock = self._redis.lock(
            self._key, timeout=self._interval_s, blocking_timeout=self._blocking_timeout_s
        )
        try:
            acquired = await lock.acquire()
        except RedisError as exc:
            raise GateBusyError(self._key) from exc
        if not acquired:
            raise GateBusyError(self._key)


def _retry_after_s(response: httpx.Response) -> float | None:
    """The ``Retry-After`` header in its seconds form, capped; None otherwise."""
    value = (response.headers.get("Retry-After") or "").strip()
    if not value.isdigit():
        return None
    return min(float(value), MAX_RETRY_AFTER_S)


class PubMedClient:
    def __init__(
        self,
        *,
        email: str,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Sleep = asyncio.sleep,
        clock: Clock = time.monotonic,
        gate: RequestGate | None = None,
        timeout_s: float = 30.0,
        max_attempts: int = MAX_ATTEMPTS,
        deadline_s: float | None = None,
    ) -> None:
        if not email or not email.strip():
            raise ValueError("PubMed E-utilities require a contact email (NCBI etiquette)")
        self._email = email.strip()
        self._transport = transport
        self._sleep = sleep
        self._gate = gate or IntervalGate(sleep=sleep, clock=clock)
        self._timeout_s = timeout_s
        self._max_attempts = max_attempts
        self._deadline_s = deadline_s

    async def esearch(
        self,
        query: str,
        *,
        limit: int,
        start: int = 0,
        sort: Literal["relevance"] | None = None,
    ) -> PubMedSearch:
        """Run ``query`` on PubMed; ``ids`` holds at most ``limit`` of the ``count`` records.

        ``start`` skips that many records of the chosen order.
        """
        # Looked for, not caught: an encoding error holds the whole query.
        if any("\ud800" <= char <= "\udfff" for char in query):
            raise PubMedFetchError("esearch cannot send a query with a lone surrogate")
        form = {"db": "pubmed", "retmode": "json", "term": query, "retmax": str(limit)}
        if start:
            form["retstart"] = str(start)
        if sort:
            # PubMed ignores a value it does not know and answers newest first.
            form["sort"] = sort
        response = await self._post(ESEARCH_URL, form)
        return _parse_search(response)

    async def efetch(self, pmids: Sequence[str]) -> dict[str, ET.Element]:
        """Fetch one batch; returns ``{pmid: <PubmedArticle>}`` (absent PMIDs are missing)."""
        if not pmids:
            return {}
        if len(pmids) > EFETCH_BATCH_SIZE:
            raise ValueError(f"efetch batch is limited to {EFETCH_BATCH_SIZE} ids")
        response = await self._post(
            EFETCH_URL, {"db": "pubmed", "retmode": "xml", "id": ",".join(pmids)}
        )
        return _parse(response.content)

    async def _post(self, url: str, data: dict[str, str]) -> httpx.Response:
        """One gated POST, answered 200, within ``deadline_s`` with every wait and retry."""
        name = url.rsplit("/", 1)[-1].removesuffix(".fcgi")
        try:
            async with asyncio.timeout(self._deadline_s):
                return await self._attempts(name, url, data)
        except TimeoutError:
            raise PubMedFetchError(f"{name} did not answer in time") from None

    async def _attempts(self, name: str, url: str, data: dict[str, str]) -> httpx.Response:
        """The attempts of one POST.

        429, 5xx, timeouts, connection errors, a busy gate and a body with a
        top-level ``error`` (NCBI's rate limit) are retried (``max_attempts`` in
        total, backoff 1 s, 2 s, 4 s or the server's ``Retry-After``); any other
        status is not. Redirects are not followed.
        """
        form = {**data, "tool": "prumo", "email": self._email}
        backoff = FIRST_BACKOFF_S
        for attempt in range(1, self._max_attempts + 1):
            wait = backoff
            try:
                await self._gate.wait()
                async with httpx.AsyncClient(
                    transport=self._transport,
                    timeout=self._timeout_s,
                    follow_redirects=False,
                ) as client:
                    response = await client.post(url, data=form)
            except GateBusyError as exc:
                error = PubMedFetchError(f"{name} throttle gate busy")
                error.__cause__ = exc
            except (httpx.TimeoutException, httpx.NetworkError) as exc:
                error = PubMedFetchError(f"{name} request failed: {type(exc).__name__}")
                error.__cause__ = exc
            except httpx.HTTPError as exc:
                raise PubMedFetchError(f"{name} request failed: {type(exc).__name__}") from exc
            else:
                refused = _has_error_body(response)
                if response.status_code == 200 and not refused:
                    return response
                error = PubMedFetchError(
                    f"{name} was refused: too many requests"
                    if response.status_code == 200
                    else f"{name} returned HTTP {response.status_code}"
                )
                if not refused and response.status_code != 429 and response.status_code < 500:
                    raise error
                wait = _retry_after_s(response) or backoff
            if attempt == self._max_attempts:
                raise error
            await self._sleep(wait)
            backoff *= 2
        raise AssertionError("unreachable")  # pragma: no cover


def _has_error_body(response: httpx.Response) -> bool:
    """A JSON object with a top-level ``error``."""
    try:
        body = response.json()
    except ValueError:
        return False
    return isinstance(body, dict) and "error" in body


def _strings(value: object) -> list[str]:
    """``value`` when it is a list of strings; ``TypeError`` otherwise."""
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise TypeError("not a list of strings")
    return value


def _parse_search(response: httpx.Response) -> PubMedSearch:
    """Read an ``esearch`` JSON answer. No error here carries any of its text."""
    malformed = "esearch returned a malformed answer"
    try:
        result = response.json()["esearchresult"]
        if "ERROR" in result:
            raise PubMedFetchError("esearch returned an error")
        count, ids = int(result["count"]), _strings(result["idlist"])
        reading = result["querytranslation"]
        errors, warnings = result.get("errorlist", {}), result.get("warninglist", {})
        skipped = [
            *_strings(errors.get("phrasesnotfound", [])),
            *_strings(errors.get("fieldsnotfound", [])),
            *_strings(warnings.get("quotedphrasesnotfound", [])),
            *_strings(warnings.get("phrasesignored", [])),
        ]
        if count < 0 or not isinstance(reading, str):
            raise PubMedFetchError(malformed)
        return PubMedSearch(
            count=count,
            ids=tuple(ids),
            reading=reading,
            skipped=tuple(dict.fromkeys(skipped)),
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        raise PubMedFetchError(malformed) from None


def _parse(content: bytes) -> dict[str, ET.Element]:
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise PubMedFetchError("efetch returned unparseable XML") from exc
    # An error comes as XML too, with status 200. Fixed words: the root's name is the answer's.
    if root.tag not in ("PubmedArticleSet", "PubmedBookArticleSet"):
        raise PubMedFetchError("efetch did not return a set of articles")
    records: dict[str, ET.Element] = {}
    for article in root.findall("PubmedArticle"):
        pmid = (article.findtext("MedlineCitation/PMID") or "").strip()
        if pmid:
            records[pmid] = article
    return records
