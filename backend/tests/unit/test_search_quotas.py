"""The search quotas are the person's, whatever token carries the request."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from math import ceil
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import Request
from httpx import ASGITransport, AsyncClient

from app.api.deps.pubmed import pubmed_opener
from app.core.deps import get_db
from app.core.error_handler import RateLimitError
from app.core.security import TokenPayload, get_current_user
from app.main import app
from app.services.pubmed_client import PubMedSearch
from app.services.search import preview
from app.services.search.quotas import (
    CHECKS,
    RECORDS,
    REGISTER_CHECKS,
    REGISTER_WORDS,
    RUNS,
    SUGGESTIONS,
    SUGGESTIONS_HOURLY,
    spend,
)


async def _allow(*_args: object) -> None:
    return None


class _Client:
    async def esearch(self, *_args: object, **_kwargs: object) -> PubMedSearch:
        return PubMedSearch(count=1, ids=(), reading="x", skipped=())


@asynccontextmanager
async def _open() -> AsyncIterator[_Client]:
    yield _Client()


@pytest.fixture
def signed_in(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[None]:
    """The person is named by a header; the role gate, a database read, is passed."""

    async def user(request: Request) -> TokenPayload:
        return TokenPayload(sub=request.headers["x-person"])

    async def db() -> AsyncIterator[SimpleNamespace]:
        yield SimpleNamespace(bind=None)

    monkeypatch.setattr(preview, "ensure_can_search", _allow)
    app.dependency_overrides[get_current_user] = user
    app.dependency_overrides[get_db] = db
    app.dependency_overrides[pubmed_opener] = lambda: _open
    yield
    app.dependency_overrides.clear()


@pytest.mark.usefixtures("signed_in")
async def test_two_tokens_of_one_person_share_the_quota() -> None:
    url = f"/api/v1/projects/{uuid4()}/searches/pubmed/check"
    person, other = str(uuid4()), str(uuid4())
    tokens = [uuid4().hex, uuid4().hex]

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

        async def check(who: str, token: str):  # type: ignore[no-untyped-def]
            headers = {"x-person": who, "Authorization": f"Bearer {token}"}
            return await client.post(url, json={"query_text": "asthma"}, headers=headers)

        for number in range(CHECKS.amount):
            assert (await check(person, tokens[number % 2])).status_code == 200
        refused = await check(person, tokens[0])
        others = await check(other, uuid4().hex)

    assert CHECKS.amount == 30
    assert refused.status_code == 429
    error = refused.json()["error"]
    assert (error["code"], error["message"]) == (
        "RATE_LIMIT_EXCEEDED",
        "Too many PubMed checks. Try again in a minute.",
    )
    assert error["details"]["retry_after"] >= 1
    assert others.status_code == 200


def test_searches_have_a_quota_of_their_own() -> None:
    person = uuid4()
    for _ in range(RUNS.amount):
        spend(RUNS, "run", person)

    with pytest.raises(RateLimitError) as refused:
        spend(RUNS, "run", person)

    assert RUNS.amount == 5
    assert refused.value.message == "Too many searches. Try again in a minute."
    assert refused.value.details is not None
    assert refused.value.details["retry_after"] >= 1
    spend(CHECKS, "check", person)
    spend(RUNS, "run", uuid4())


def test_record_lists_have_a_quota_of_their_own() -> None:
    person = uuid4()
    for _ in range(RECORDS.amount):
        spend(RECORDS, "records", person)

    with pytest.raises(RateLimitError) as refused:
        spend(RECORDS, "records", person)

    assert (RECORDS.amount, RECORDS.get_expiry()) == (20, 60)
    assert refused.value.message == "Too many record lists. Try again in a minute."
    spend(CHECKS, "check", person)
    spend(RUNS, "run", person)


def test_register_checks_have_a_quota_of_their_own() -> None:
    person = uuid4()
    for _ in range(REGISTER_CHECKS.amount):
        spend(REGISTER_CHECKS, "register_check", person)

    with pytest.raises(RateLimitError) as refused:
        spend(REGISTER_CHECKS, "register_check", person)

    assert REGISTER_CHECKS.amount == 10
    assert refused.value.message == ("Too many ClinicalTrials.gov checks. Try again in a minute.")
    spend(CHECKS, "check", person)
    spend(RUNS, "run", person)


def test_register_word_counts_have_a_quota_of_their_own() -> None:
    person = uuid4()
    for _ in range(REGISTER_WORDS.amount):
        spend(REGISTER_WORDS, "register_words", person)

    with pytest.raises(RateLimitError) as refused:
        spend(REGISTER_WORDS, "register_words", person)

    assert REGISTER_WORDS.amount == 30
    assert refused.value.message == (
        "Too many ClinicalTrials.gov word counts. Try again in a minute."
    )
    spend(REGISTER_CHECKS, "register_check", person)


def test_term_suggestions_have_a_quota_of_their_own() -> None:
    person = uuid4()
    for _ in range(SUGGESTIONS.amount):
        spend(SUGGESTIONS, "suggest", person)

    with pytest.raises(RateLimitError) as refused:
        spend(SUGGESTIONS, "suggest", person)

    assert SUGGESTIONS.amount == 5
    assert refused.value.message == "Too many term suggestions. Try again in a minute."
    spend(RUNS, "run", person)


def test_term_suggestions_have_an_hourly_quota_that_tells_the_wait() -> None:
    person = uuid4()
    for _ in range(SUGGESTIONS_HOURLY.amount):
        spend(SUGGESTIONS_HOURLY, "suggest", person)

    with pytest.raises(RateLimitError) as refused:
        spend(SUGGESTIONS_HOURLY, "suggest", person)

    assert (SUGGESTIONS_HOURLY.amount, SUGGESTIONS_HOURLY.get_expiry()) == (30, 3600)
    assert refused.value.details is not None
    minutes = ceil(refused.value.details["retry_after"] / 60)
    wait = "a minute" if minutes == 1 else f"{minutes} minutes"
    assert refused.value.message == f"Too many term suggestions. Try again in {wait}."
    spend(SUGGESTIONS, "suggest", person)
