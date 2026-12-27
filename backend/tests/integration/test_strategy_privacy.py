"""What counting terms, testing known articles and reading records leave behind: nothing that was typed.

The app's own logging set-up, at INFO and at DEBUG, with the tracing set-up and an
in-memory exporter; the routes, the real PubMed client and the real ``DayCache``.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import logfire
import pytest
from redis.exceptions import RedisError
from structlog.testing import capture_logs

from app.api.deps.pubmed import day_cache, pubmed_opener
from app.main import app
from app.services.pubmed_client import PubMedClient
from app.services.search.day_cache import DayCache
from app.services.search.quotas import TERM_COUNTS
from tests.integration.helpers.protocol_search import set_text
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import member_client, units_left
from tests.integration.helpers.search_strategy import blocks, text_mode
from tests.integration.helpers.search_terms import saved_strategy
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_FIXTURES = Path(__file__).parents[1] / "fixtures/pubmed"
_TERM = "zzmarkerterm"
_HEADING = "Zzmarkerheading"
_NAME = "zzmarkerconcept"
_DOI = "10.1000/zzmarkerdoi"
_MARKERS = (_TERM, _HEADING, _NAME, _DOI)
_TERMS = [
    {"kind": "word", "text": _TERM},
    {"kind": "mesh", "heading": _HEADING, "descriptor": "D000001"},
]


class _FailingRedis:
    """Raises on both commands, with what it was given in the error's text."""

    def __init__(self) -> None:
        self.keys: list[str] = []

    async def get(self, key: str) -> None:
        self.keys.append(key)
        raise RedisError(f"GET {key} {_TERM} {_DOI}")

    async def set(self, key: str, value: str, **_kwargs: object) -> None:
        self.keys.append(key)
        raise RedisError(f"SET {key} {value} {_TERM} {_DOI}")


async def _no_sleep(_seconds: float) -> None:
    return None


def _pubmed(case: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if case == "timeout":
            raise httpx.ReadTimeout(f"timed out: {request.content!r}", request=request)
        if case == "failure":
            return httpx.Response(500, content=request.content)
        answer = json.loads((_FIXTURES / "esearch_ok.json").read_bytes())
        # A DOI resolves to one record, so it is cached; an ``[uid]`` answer counts its ids.
        ids = answer["esearchresult"]["idlist"][: 1 if b"aid" in request.content else None]
        answer["esearchresult"] |= {"idlist": ids, "count": str(len(ids))}
        return httpx.Response(200, json=answer)

    @asynccontextmanager
    async def opener() -> AsyncIterator[PubMedClient]:
        yield PubMedClient(
            email="dev@prumo.test",
            transport=httpx.MockTransport(handler),
            sleep=_no_sleep,
            max_attempts=2,
        )

    app.dependency_overrides[pubmed_opener] = lambda: opener


@pytest.mark.usefixtures("logging_set_up")
@pytest.mark.parametrize("route", ["term-counts", "known-articles"])
async def test_no_term_and_no_known_article_is_in_a_log_a_span_or_an_error(
    session_factory: Factory, caplog: pytest.LogCaptureFixture, route: str
) -> None:
    exporter = span_exporter()
    redis = _FailingRedis()
    app.dependency_overrides[day_cache] = lambda: DayCache(redis)  # type: ignore[arg-type]
    statuses: list[int] = []
    errors: list[str] = []
    document = blocks(
        concepts=[{"id": "c1", "name": _NAME, "terms": _TERMS}],
        known_articles=[{"kind": "doi", "value": _DOI}, {"kind": "pmid", "value": "1"}],
    )

    try:
        async with member_client(session_factory) as (client, pid, user):
            version = await saved_strategy(session_factory, pid, user, document)
            url = f"/api/v1/projects/{pid}/search-strategy/{route}"
            body = {"terms": _TERMS} if route == "term-counts" else {"strategy_version": version}
            with capture_logs() as logs:
                for case in ("success", "failure", "timeout", "quota"):
                    _pubmed(case)
                    if case == "quota":
                        units_left(TERM_COUNTS, "term", user)  # spends them all
                    with logfire.span("probe"):
                        response = await client.post(url, json=body)
                    statuses.append(response.status_code)
                    if response.status_code != 200:
                        errors.append(response.text)
    finally:
        app.dependency_overrides.clear()

    if route == "term-counts":
        assert statuses == [200, 200, 200, 200]
    else:
        assert statuses == [200, 502, 502, 429]
        assert len(errors) == 3
    assert redis.keys
    # A logger cached by an earlier test writes past ``capture_logs``, to the stdlib records.
    assert "search_day_cache_unavailable" in caplog.text + repr(logs)
    for marker in _MARKERS:
        assert marker not in repr(redis.keys) + repr(errors)
        assert_sent_nowhere(marker, exporter, logs, caplog)


@pytest.mark.usefixtures("logging_set_up")
async def test_a_save_to_the_protocol_leaks_no_text(
    session_factory: Factory, caplog: pytest.LogCaptureFixture
) -> None:
    exporter = span_exporter()
    query, typed = "zzmarkerquery", "zzmarkertyped"
    answers: list[tuple[int, str]] = []

    try:
        async with member_client(session_factory, "manager") as (client, pid, user):
            version = await saved_strategy(session_factory, pid, user, text_mode(query))
            body = {"base_version": 1, "fields": {}, "strategy_version": version}
            with capture_logs() as logs:
                for case in ("saved", "typed", "clash", "refused"):
                    if case == "typed":
                        async with session_factory() as session:
                            await set_text(session, pid, typed)
                            await session.commit()
                    changes: dict[str, object] = {}
                    if case == "clash":
                        changes = {"placement": "replace"}
                    elif case == "refused":
                        changes = {"fields": {"search_strategy": typed}}
                    with logfire.span("probe"):
                        response = await client.post(
                            f"/api/v1/projects/{pid}/protocol/search", json=body | changes
                        )
                    code = "" if response.is_success else response.json()["error"]["code"]
                    answers.append((response.status_code, code))
                    if not response.is_success:
                        message = response.json()["error"]["message"]
                        assert query not in message and typed not in message
    finally:
        app.dependency_overrides.clear()

    assert answers == [
        (200, ""),
        (409, "STRATEGY_TEXT_TYPED"),
        (409, "FIELD_CLASH"),
        (422, "VALIDATION_ERROR"),
    ]
    for marker in (query, typed):
        assert_sent_nowhere(marker, exporter, logs, caplog)


@pytest.mark.usefixtures("logging_set_up")
async def test_concept_counts_leak_no_text(
    session_factory: Factory, caplog: pytest.LogCaptureFixture
) -> None:
    exporter = span_exporter()
    redis = _FailingRedis()
    app.dependency_overrides[day_cache] = lambda: DayCache(redis)  # type: ignore[arg-type]
    statuses: list[int] = []
    errors: list[str] = []
    asked_id = "zzmarkerid"
    concepts = [
        {"id": "c1", "name": _NAME, "terms": _TERMS},
        {"id": "c2", "name": _NAME, "terms": _TERMS[:1]},
        {"id": "c3", "name": _NAME, "terms": _TERMS[1:]},
    ]

    try:
        async with member_client(session_factory) as (client, pid, user):
            version = await saved_strategy(session_factory, pid, user, blocks(concepts=concepts))
            url = f"/api/v1/projects/{pid}/search-strategy/concept-counts"
            with capture_logs() as logs:
                for case in ("success", "failure", "timeout", "unknown", "quota"):
                    _pubmed(case)
                    if case == "quota":
                        units_left(TERM_COUNTS, "term", user)  # spends them all
                    concept_id = asked_id if case == "unknown" else "c1"
                    with logfire.span("probe"):
                        response = await client.post(
                            url, json={"strategy_version": version, "concept_id": concept_id}
                        )
                    statuses.append(response.status_code)
                    if response.status_code != 200:
                        errors.append(response.text)
    finally:
        app.dependency_overrides.clear()

    assert statuses == [200, 200, 200, 422, 429]
    assert redis.keys
    assert "search_day_cache_unavailable" in caplog.text + repr(logs)
    for marker in (_TERM, _HEADING, _NAME, asked_id):
        assert marker not in repr(redis.keys) + repr(errors)
        assert_sent_nowhere(marker, exporter, logs, caplog)


_QUERY, _TITLE, _ABSTRACT, _REFUSAL = (
    f"zzmarker{of}" for of in ("query", "title", "abstract", "refusal")
)
#: One record that can be read, and one that cannot: it has no ``Article``.
_TWO_RECORDS = f"""<PubmedArticleSet>
<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Journal><Title>J</Title></Journal>
<ArticleTitle>{_TITLE}</ArticleTitle><Abstract><AbstractText>{_ABSTRACT}</AbstractText></Abstract>
</Article></MedlineCitation></PubmedArticle>
<PubmedArticle><MedlineCitation><PMID>2</PMID><Note>{_TITLE} {_ABSTRACT}</Note></MedlineCitation>
</PubmedArticle></PubmedArticleSet>"""


def _pubmed_records(case: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if case == "timeout":
            raise httpx.ReadTimeout(f"timed out: {request.content!r}", request=request)
        if request.url.path.endswith("efetch.fcgi"):
            refusal = f"<eFetchResult><ERROR>{_REFUSAL}</ERROR></eFetchResult>"
            return httpx.Response(200, text=refusal if case == "refusal" else _TWO_RECORDS)
        answer = json.loads((_FIXTURES / "esearch_ok.json").read_bytes())
        count = "10000" if case == "too large" else "2"
        answer["esearchresult"] |= {"idlist": ["1", "2"], "count": count}
        return httpx.Response(200, json=answer)

    @asynccontextmanager
    async def opener() -> AsyncIterator[PubMedClient]:
        yield PubMedClient(
            email="dev@prumo.test",
            transport=httpx.MockTransport(handler),
            sleep=_no_sleep,
            max_attempts=2,
        )

    app.dependency_overrides[pubmed_opener] = lambda: opener


@pytest.mark.usefixtures("logging_set_up")
async def test_records_leak_no_query_title_or_abstract(
    session_factory: Factory, caplog: pytest.LogCaptureFixture
) -> None:
    exporter = span_exporter()
    redis = _FailingRedis()
    app.dependency_overrides[day_cache] = lambda: DayCache(redis)  # type: ignore[arg-type]
    answers: list[tuple[int, str]] = []
    errors: list[str] = []

    try:
        async with member_client(session_factory) as (client, pid, _user):
            url = f"/api/v1/projects/{pid}/searches/pubmed/records"
            with capture_logs() as logs:
                for case in ("best", "random", "timeout", "refusal", "too large"):
                    _pubmed_records(case)
                    body = {
                        "query_text": _QUERY,
                        "order": "random" if case in ("random", "too large") else "best",
                        "page": 0,
                    }
                    with logfire.span("probe"):
                        response = await client.post(url, json=body)
                    if response.is_success:
                        data = response.json()["data"]
                        (record,) = data["records"]
                        assert (record["title"], record["abstract"]) == (_TITLE, _ABSTRACT)
                        assert data["not_shown"] == 1
                        answers.append((response.status_code, ""))
                    else:
                        answers.append((response.status_code, response.json()["error"]["code"]))
                        errors.append(response.text)
    finally:
        app.dependency_overrides.clear()

    assert answers == [
        (200, ""),
        (200, ""),
        (502, "EXTERNAL_SERVICE_ERROR"),
        (502, "EXTERNAL_SERVICE_ERROR"),
        (422, "RANDOM_TOO_LARGE"),
    ]
    logged = caplog.text + repr(logs)
    assert "pubmed_record_unreadable" in logged
    assert "search_day_cache_unavailable" in logged
    for marker in (_QUERY, _TITLE, _ABSTRACT, _REFUSAL):
        assert marker not in repr(redis.keys) + repr(errors)
        assert_sent_nowhere(marker, exporter, logs, caplog)
