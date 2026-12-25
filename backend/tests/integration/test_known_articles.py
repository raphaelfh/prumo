"""``check_known_articles``: which of the expected articles the saved query finds.

No test reaches NCBI. The role and the strategy are read in a session of their own, so
every project here is committed.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

import pytest

from app.core.error_handler import (
    AuthorizationError,
    ExternalServiceError,
    NotFoundError,
    RateLimitError,
    ValidationError,
)
from app.schemas.search_strategy import KnownArticleRead, KnownArticlesRead
from app.services.pubmed_client import PubMedFetchError, PubMedSearch
from app.services.search import known_articles
from app.services.search.day_cache import DayCache
from app.services.search.quotas import TERM_COUNTS, spend
from app.services.search.strategy import StrategyChangedError
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_strategy import blocks, text_mode
from tests.integration.helpers.search_terms import (
    PubMedStub,
    found,
    memory_cache,
    saved_strategy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project


def _pmids(*values: str) -> list[dict[str, str]]:
    return [{"kind": "pmid", "value": value} for value in values]


def _doi(value: str) -> dict[str, str]:
    return {"kind": "doi", "value": value}


def _asked_ids(query: str) -> list[str]:
    return re.findall(r"([0-9]+)\[uid\]", query)


def _all_but(missing: dict[str, set[str]]) -> Callable[[str], PubMedSearch]:
    """Every asked id is found, but those of ``missing[word]`` when the text holds ``word``."""

    def answer(query: str) -> PubMedSearch:
        ids = _asked_ids(query)
        for word, lost in missing.items():
            if word in query:
                ids = [pmid for pmid in ids if pmid not in lost]
        return found(*ids)

    return answer


def _two_concepts(**fields: Any) -> dict[str, Any]:
    concepts = [
        {"id": key, "name": key, "terms": [{"kind": "word", "text": term}]}
        for key, term in (("c1", "sepsis"), ("c2", "lactate"))
    ]
    empty = {"id": "c3", "name": "empty", "terms": []}
    return blocks(concepts=[*concepts, empty], **fields)


@asynccontextmanager
async def _project(factory: Factory, raw: dict[str, Any]) -> AsyncIterator[tuple[UUID, UUID, int]]:
    async with throwaway_project(factory) as pid:
        user = await committed_member(factory, pid)
        yield pid, user, await saved_strategy(factory, pid, user, raw)


async def _check(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    version: int,
    stub: PubMedStub,
    cache: DayCache | None = None,
) -> KnownArticlesRead:
    async with factory() as session:
        return await known_articles.check_known_articles(
            session,
            project_id=project_id,
            user_id=user_id,
            version=version,
            open_client=stub.open,
            cache=cache or memory_cache(),
        )


def _states(read: KnownArticlesRead) -> list[tuple[str, str | None, list[str], bool]]:
    return [(a.status, a.pmid, a.missed_by, a.missed_by_limits) for a in read.articles]


@pytest.mark.parametrize(("role", "error"), [(None, NotFoundError), ("viewer", AuthorizationError)])
@pytest.mark.parametrize("right_version", [True, False], ids=["right", "wrong"])
async def test_who_may_test_known_articles(
    session_factory: Factory, role: str | None, error: type[Exception], right_version: bool
) -> None:
    stub = PubMedStub()

    async with _project(session_factory, blocks("sepsis", known_articles=_pmids("1"))) as (
        pid,
        _owner,
        version,
    ):
        user = uuid4() if role is None else await committed_member(session_factory, pid, role)
        with pytest.raises(error):
            await _check(
                session_factory, pid, user, version if right_version else version + 1, stub
            )

    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_no_transaction_is_open_while_pubmed_answers(session_factory: Factory) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []
    raw = _two_concepts(known_articles=[*_pmids("1"), _doi("10.1000/x")])

    def answer(query: str) -> PubMedSearch:
        if "[aid]" in query:
            return found("2")
        return _all_but({"sepsis": {"2"}})(query)

    async with (
        _project(session_factory, raw) as (pid, user, version),
        session_factory() as caller,
    ):
        stub = PubMedStub(
            answer, during=lambda: seen.append((caller.in_transaction(), pool.checkedout()))
        )
        await known_articles.check_known_articles(
            caller,
            project_id=pid,
            user_id=user,
            version=version,
            open_client=stub.open,
            cache=memory_cache(),
        )

    # The DOI, which exist, the query, and one per concept with terms.
    assert seen == [(False, 0)] * 5
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount - 5


async def test_the_whole_query_stands_in_its_own_brackets(session_factory: Factory) -> None:
    pasted = text_mode("heart failure OR sepsis") | {"known_articles": _pmids("1", "2")}
    humans = blocks(
        "sepsis", known_articles=_pmids("1", "2"), limits={"humans": {"reason": "people"}}
    )
    sent: list[list[tuple[str, int]]] = []

    for raw in (pasted, humans):
        stub = PubMedStub(_all_but({"NOT": {"2"}}))
        async with _project(session_factory, raw) as (pid, user, version):
            await _check(session_factory, pid, user, version, stub)
        sent.append(stub.calls)

    assert sent[0] == [
        ("(1[uid] OR 2[uid])", 2),
        ("(heart failure OR sepsis) AND (1[uid] OR 2[uid])", 2),
    ]
    assert sent[1][1:] == [
        ('((("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])) AND (1[uid] OR 2[uid])', 2),
        ('("sepsis"[tiab]) AND (2[uid])', 1),
    ]


async def test_found_missed_by_one_concept_and_not_in_pubmed(session_factory: Factory) -> None:
    stub = PubMedStub(
        lambda query: (
            found(*[p for p in _asked_ids(query) if p != "3"])
            if query.startswith("(1[uid]")
            else _all_but({"lactate": {"2"}})(query)
        )
    )
    raw = _two_concepts(known_articles=_pmids("1", "2", "3"))

    async with _project(session_factory, raw) as (pid, user, version):
        read = await _check(session_factory, pid, user, version, stub)

    assert _states(read) == [
        ("found", "1", [], False),
        ("missed", "2", ["c2"], False),
        ("not_in_pubmed", "3", [], False),
    ]
    assert read.articles[0] == KnownArticleRead(
        kind="pmid", value="1", pmid="1", status="found", missed_by=[], missed_by_limits=False
    )
    assert read.checked_at.tzinfo is not None
    assert "3[uid]" not in "".join(stub.queries[1:])


async def test_missed_by_the_limits(session_factory: Factory) -> None:
    stub = PubMedStub(_all_but({"[la]": {"1"}}))
    limits = {"languages": {"languages": ["english"], "reason": "r"}}
    raw = _two_concepts(known_articles=_pmids("1"), limits=limits)

    async with _project(session_factory, raw) as (pid, user, version):
        read = await _check(session_factory, pid, user, version, stub)

    assert _states(read) == [("missed", "1", [], True)]
    assert len(stub.calls) == 4


async def test_only_a_resolved_doi_is_cached(session_factory: Factory) -> None:
    answers = {
        '"10.1000/x"[aid]': found("5"),
        '"10.1000/none"[aid]': found(),
        '"10.1000/two"[aid]': found("8", "9"),
    }
    stub = PubMedStub(lambda query: answers.get(query) or found(*_asked_ids(query)))
    raw = blocks(
        "sepsis",
        known_articles=[_doi("10.1000/x"), _doi("10.1000/none"), _doi("10.1000/two")],
    )
    cache = memory_cache()

    async with _project(session_factory, raw) as (pid, user, version):
        read = await _check(session_factory, pid, user, version, stub, cache)
        again = await _check(session_factory, pid, user, version, stub, cache)

    assert _states(read) == [
        ("found", "5", [], False),
        ("not_in_pubmed", None, [], False),
        ("not_in_pubmed", None, [], False),
    ]
    assert again.articles == read.articles
    # No record and several records are asked again; the resolved one is not.
    assert [query for query in stub.queries if "[aid]" in query] == [
        *answers,
        '"10.1000/none"[aid]',
        '"10.1000/two"[aid]',
    ]
    assert stub.calls[0] == ('"10.1000/x"[aid]', 2)


@pytest.mark.parametrize("raw", [blocks(), blocks("sepsis")], ids=["no-terms", "no-articles"])
async def test_an_empty_strategy_tests_nothing(
    session_factory: Factory, raw: dict[str, Any]
) -> None:
    if not raw["concepts"][0]["terms"]:
        raw = raw | {"known_articles": [*_pmids("1"), _doi("10.1000/x")]}
    stub = PubMedStub()

    async with _project(session_factory, raw) as (pid, user, version):
        read = await _check(session_factory, pid, user, version, stub)

    assert [(a.status, a.pmid) for a in read.articles] == (
        [("not_tested", "1"), ("not_tested", None)] if raw["known_articles"] else []
    )
    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_text_mode_has_no_concepts(session_factory: Factory) -> None:
    stub = PubMedStub(_all_but({"asthma": {"2"}}))
    raw = text_mode("asthma") | {"known_articles": _pmids("1", "2")}

    async with _project(session_factory, raw) as (pid, user, version):
        read = await _check(session_factory, pid, user, version, stub)

    assert _states(read) == [("found", "1", [], False), ("missed", "2", [], False)]
    assert len(stub.calls) == 2


@pytest.mark.parametrize(
    "query", ['asthma OR "wheeze', "(asthma OR wheeze", "asthma) OR (wheeze", "asthma[tiab"]
)
async def test_an_unclosed_query_is_refused(session_factory: Factory, query: str) -> None:
    stub = PubMedStub()
    raw = text_mode(query) | {"known_articles": _pmids("1")}

    async with _project(session_factory, raw) as (pid, user, version):
        with pytest.raises(ValidationError, match="not closed") as refused:
            await _check(session_factory, pid, user, version, stub)

    assert "asthma" not in f"{refused.value.message}{refused.value.details}"
    assert stub.calls == []
    assert units_left(TERM_COUNTS, "term", user) == TERM_COUNTS.amount


async def test_a_changed_strategy_is_refused(session_factory: Factory) -> None:
    stub = PubMedStub()

    async with _project(session_factory, blocks("sepsis", known_articles=_pmids("1"))) as (
        pid,
        user,
        version,
    ):
        with pytest.raises(StrategyChangedError) as refused:
            await _check(session_factory, pid, user, version + 1, stub)

    assert (refused.value.status_code, refused.value.code) == (409, "STRATEGY_CHANGED")
    assert stub.calls == []


async def test_pubmed_is_down(session_factory: Factory) -> None:
    stub = PubMedStub(lambda query: PubMedFetchError("down") if "sepsis" in query else found("1"))

    async with _project(session_factory, blocks("sepsis", known_articles=_pmids("1"))) as (
        pid,
        user,
        version,
    ):
        with pytest.raises(ExternalServiceError) as down:
            await _check(session_factory, pid, user, version, stub)

    assert (down.value.status_code, down.value.message) == (502, "PubMed: did not answer.")
    assert len(stub.calls) == 2


@pytest.mark.parametrize("short_call", [0, 1, 2], ids=["which-exist", "the-query", "one-concept"])
async def test_an_answer_without_all_the_ids_it_counts_is_no_miss(
    session_factory: Factory, short_call: int
) -> None:
    """``count`` above the ids returned: an id may be left out though the query finds it."""
    answered = _all_but({"sepsis": {"2"}})

    def answer(query: str) -> PubMedSearch:
        read = answered(query)
        if len(stub.calls) - 1 != short_call:
            return read
        return found(*read.ids, count=len(read.ids) + 1)

    stub = PubMedStub(answer)
    raw = _two_concepts(known_articles=_pmids("1", "2"))

    async with _project(session_factory, raw) as (pid, user, version):
        with pytest.raises(ExternalServiceError) as down:
            await _check(session_factory, pid, user, version, stub)

    assert (down.value.status_code, down.value.message) == (502, "PubMed: did not answer.")
    assert len(stub.calls) == short_call + 1


async def test_pubmed_takes_too_long(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(known_articles, "_DEADLINE_S", 0.1)

    class Hanging(PubMedStub):
        async def esearch(self, *_args: object, **_kwargs: object) -> PubMedSearch:
            await asyncio.sleep(30)
            raise AssertionError("not cancelled")

    async with _project(session_factory, blocks("sepsis", known_articles=_pmids("1"))) as (
        pid,
        user,
        version,
    ):
        with pytest.raises(ExternalServiceError, match="did not answer"):
            await _check(session_factory, pid, user, version, Hanging())


async def test_the_quota_is_over(session_factory: Factory) -> None:
    stub = PubMedStub(lambda query: found(*_asked_ids(query)))

    async with _project(session_factory, blocks("sepsis", known_articles=_pmids("1"))) as (
        pid,
        user,
        version,
    ):
        for _ in range(TERM_COUNTS.amount - 1):
            spend(TERM_COUNTS, "term", user)
        with pytest.raises(RateLimitError, match="PubMed term counts") as over:
            await _check(session_factory, pid, user, version, stub)

    assert over.value.status_code == 429
    assert len(stub.calls) == 1
