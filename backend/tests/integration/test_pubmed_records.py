"""``read_records`` and its route: ten records of a query, by relevance or at random.

No test reaches NCBI. The role is read in a session of its own, so every project here is
committed.
"""

from __future__ import annotations

import asyncio
import base64
import json
import zlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID
from xml.etree import ElementTree as ET

import httpx
import pytest

from app.api.deps.pubmed import day_cache, pubmed_opener
from app.core.config import settings
from app.main import app
from app.services.search import records
from app.services.search.day_cache import DayCache
from app.services.search.quotas import CHECKS, RECORDS, spend
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, member_client, units_left
from tests.integration.helpers.search_terms import MemoryRedis, RecordsStub, Step
from tests.integration.helpers.shared_fixtures import throwaway_project

_BATCH, _BOOK = "efetch_batch.xml", "efetch_book.xml"
_PLAIN, _FULL, _THIRD = "42706533", "42908551", "42875467"
_ARTICLE, _BOOK_ID = "41000001", "20301295"
_MANY = [str(30_000_001 + number) for number in range(25)]

#: 42908551 as the fixture holds it: four labelled parts and fourteen headings.
_FULL_RECORD = {
    "pmid": "42908551",
    "title": (
        "Development and validation of an interpretable machine learning model for "
        "predicting early acute kidney injury and altered consciousness in cardiac surgery "
        "patients admitted to the intensive care unit: a retrospective study."
    ),
    "journal": "Frontiers in endocrinology",
    "year": 2026,
    "abstract": (
        "BACKGROUND: Acute kidney injury (AKI) and altered consciousness are common and "
        "serious complications following cardiac surgery, both associated with increased "
        "morbidity and mortality in the intensive care unit (ICU). Early prediction of "
        "these complications is essential for timely intervention. We aimed to develop and "
        "validate an interpretable machine learning model for predicting early AKI and "
        "altered consciousness risk in this population.\n\nMETHODS: We retrospectively "
        "extracted data from the MIMIC-IV database. Adult patients who underwent cardiac "
        "surgery within 24\xa0h before ICU admission were included. The primary outcome was "
        "early AKI defined by KDIGO criteria within 48\xa0h after ICU admission. The secondary "
        "outcome was altered consciousness within 24\xa0h after ICU admission, defined as a "
        "Glasgow Coma Scale (GCS) score ≤12. A comprehensive set of candidate variables was "
        "screened using four feature selection methods (LassoCV, mRMR, mutual information, "
        "and F-test) with a voting strategy. Eight machine learning models were developed "
        "and compared. SHapley Additive exPlanations (SHAP) values were used to interpret "
        "the best-performing model. External validation was performed using data from "
        "cardiac surgery patients at Wuxi No.2 People's Hospital between 1 January 2020 and "
        "31 December 2025.\n\nRESULT: A total of 5,288 patients were included, with an AKI "
        "incidence of 76.2% (4,031/5,288) and an altered consciousness incidence of 22.8% "
        "(1,206/5,288). For the primary outcome of AKI, the XGBoost model achieved a "
        "training AUC of 0.787 (95% CI: 0.770-0.804) and an internal test AUC of 0.659 (95% "
        "CI: 0.629-0.688). For the secondary outcome of altered consciousness, the XGBoost "
        "model achieved an internal test AUC of 0.951 (95% CI: 0.936-0.963). Calibration "
        "curve and decision curve analysis confirmed good calibration and clinical utility "
        "for both models. SHAP analysis identified SpO2, age, APSIII score, creatinine, and "
        "white blood cell count as the top 5 most important predictors for AKI. External "
        "validation was performed in an independent cohort of 395 cardiac surgery ICU "
        "patients from Wuxi No.2 People's Hospital, in whom the incidence of AKI and "
        "altered consciousness was 28.1% and 67.3%, respectively. The models retained "
        "acceptable discrimination in this external cohort (AKI: AUC 0.764, 95% CI: "
        "0.711-0.818; altered consciousness: AUC 0.679, 95% CI: 0.615-0.737).\n\nCONCLUSION: "
        "We developed interpretable XGBoost-based prediction models for both early AKI and "
        "altered consciousness risk in cardiac surgery patients admitted to the ICU. The "
        "models exhibited excellent discrimination, calibration, and clinical utility, "
        "which may facilitate early identification of high-risk patients and guide "
        "personalized interventions."
    ),
    "mesh": [
        "Humans",
        "Acute Kidney Injury",
        "Cardiac Surgical Procedures",
        "Retrospective Studies",
        "Intensive Care Units",
        "Machine Learning",
        "Female",
        "Male",
        "Predictive Learning Models",
        "Aged",
        "Postoperative Complications",
        "Middle Aged",
        "Consciousness Disorders",
        "Prognosis",
    ],
    "doi": "10.3389/fendo.2026.1959304",
}


@dataclass
class _Api:
    client: httpx.AsyncClient
    project_id: UUID
    user: UUID
    redis: MemoryRedis

    async def read(
        self, order: str = "best", page: int = 0, query: str = "asthma"
    ) -> httpx.Response:
        return await self.post({"query_text": query, "order": order, "page": page})

    async def post(self, body: dict[str, Any]) -> httpx.Response:
        url = f"/api/v1/projects/{self.project_id}/searches/pubmed/records"
        return await self.client.post(url, json=body)


@asynccontextmanager
async def _route(
    factory: Factory, stub: RecordsStub | None, role: str | None = "reviewer"
) -> AsyncIterator[_Api]:
    """The route over ``stub`` and an empty cache; without a stub, the app's own opener."""
    redis = MemoryRedis()
    try:
        async with member_client(factory, role) as (client, pid, user):
            if stub is not None:
                app.dependency_overrides[pubmed_opener] = lambda: stub.open
            app.dependency_overrides[day_cache] = lambda: DayCache(redis)  # type: ignore[arg-type]
            yield _Api(client, pid, user, redis)
    finally:
        app.dependency_overrides.clear()


def _data(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _error(response: httpx.Response) -> tuple[int, str, str]:
    error = response.json()["error"]
    return response.status_code, error["code"], error["message"]


_NO_ANSWER = (502, "EXTERNAL_SERVICE_ERROR", "PubMed: did not answer.")


async def test_best_asks_one_page_by_relevance(session_factory: Factory) -> None:
    stub = RecordsStub(100, [str(number) for number in range(1, 101)], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read(page=3))

    assert stub.searches == [(10, 30, "relevance")]
    assert stub.fetched == [[str(number) for number in range(31, 41)]]
    assert data["count"] == 100


async def test_best_that_lists_no_record_it_counts_is_a_502(session_factory: Factory) -> None:
    stub = RecordsStub(11, _MANY[:10], _BATCH)

    async with _route(session_factory, stub) as api:
        response = await api.read(page=1)

    assert _error(response) == _NO_ANSWER
    assert stub.fetched == []


async def test_a_short_page_of_best_is_shown_as_it_is(session_factory: Factory) -> None:
    stub = RecordsStub(100, [_PLAIN, _FULL], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert [record["pmid"] for record in data["records"]] == [_PLAIN, _FULL]
    assert (data["count"], data["not_shown"]) == (100, 0)


async def test_a_record_that_best_lists_twice_is_shown_once(session_factory: Factory) -> None:
    stub = RecordsStub(3, [_FULL, _PLAIN, _FULL], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert stub.fetched == [[_FULL, _PLAIN]]
    assert [record["pmid"] for record in data["records"]] == [_FULL, _PLAIN]


async def test_records_keep_the_order_of_the_search(session_factory: Factory) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert [record["pmid"] for record in data["records"]] == [_PLAIN, _FULL, _THIRD]
    assert (data["count"], data["not_shown"]) == (3, 0)


async def test_a_record_has_its_seven_fields(session_factory: Factory) -> None:
    stub = RecordsStub(2, [_FULL, _PLAIN], _BATCH)

    async with _route(session_factory, stub) as api:
        full, plain = _data(await api.read())["records"]

    assert full == _FULL_RECORD
    assert plain["pmid"] == _PLAIN
    assert plain["abstract"] is None
    assert plain["mesh"] == []


async def test_a_book_is_counted_as_not_shown(session_factory: Factory) -> None:
    stub = RecordsStub(2, [_BOOK_ID, _ARTICLE], _BOOK)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert [record["pmid"] for record in data["records"]] == [_ARTICLE]
    assert (data["count"], data["not_shown"]) == (2, 1)


async def test_a_page_of_books_only_is_an_answer(session_factory: Factory) -> None:
    stub = RecordsStub(1, [_BOOK_ID], _BOOK)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert data == {"count": 1, "records": [], "not_shown": 1}


@pytest.mark.usefixtures("logging_set_up")
async def test_a_record_that_cannot_be_read_does_not_fail_the_page(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    normalize = records.normalize_pubmed_record

    def refusing(*, record: ET.Element) -> Any:
        if record.findtext("MedlineCitation/PMID") == _FULL:
            raise ValueError("SECRET")
        return normalize(record=record)

    monkeypatch.setattr(records, "normalize_pubmed_record", refusing)
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read())

    assert [record["pmid"] for record in data["records"]] == [_PLAIN, _THIRD]
    assert (data["count"], data["not_shown"]) == (3, 1)
    # Not ``capture_logs``: it keeps ``exc_info`` as a flag, and the text it adds is the leak.
    logged = caplog.text + repr([record.__dict__ for record in caplog.records])
    assert "pubmed_record_unreadable" in logged
    assert "ValueError" in logged
    assert "SECRET" not in logged


@pytest.mark.parametrize("order", ["best", "random"])
async def test_nothing_found_asks_for_no_record(session_factory: Factory, order: str) -> None:
    stub = RecordsStub(0, [], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read(order))

    assert data == {"count": 0, "records": [], "not_shown": 0}
    assert len(stub.searches) == 1
    assert stub.fetched == []


@pytest.mark.parametrize("order", ["best", "random"])
async def test_a_page_past_the_end_is_empty(session_factory: Factory, order: str) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        data = _data(await api.read(order, page=1))

    assert data == {"count": 3, "records": [], "not_shown": 0}
    assert stub.fetched == []


async def test_random_pages_never_repeat_a_record_and_are_the_same_again(
    session_factory: Factory,
) -> None:
    async def pages(query: str) -> list[list[str]]:
        stub = RecordsStub(25, _MANY, _BATCH)
        async with _route(session_factory, stub) as api:
            for page in range(3):
                assert _data(await api.read("random", page, query))["count"] == 25
        return stub.fetched

    first, again, other = await pages("asthma"), await pages("asthma"), await pages("sepsis")

    assert [len(page) for page in first] == [10, 10, 5]
    assert sorted(first[0] + first[1] + first[2]) == _MANY
    assert first[0] != _MANY[:10]
    assert again == first
    assert other != first


async def test_the_random_list_is_kept_one_hour(session_factory: Factory) -> None:
    stub = RecordsStub(25, _MANY, _BATCH)

    async with _route(session_factory, stub) as api:
        for page in (0, 1):
            _data(await api.read("random", page))

    assert stub.searches == [(9_999, 0, None)]
    assert api.redis.lifetimes == {3600}
    ((key, value),) = api.redis.values.items()
    assert key.startswith("search:random_ids:")
    for hidden in ("asthma", *_MANY):
        assert hidden not in key + value.decode()


def _packed(value: object) -> bytes:
    return base64.b64encode(zlib.compress(json.dumps(value).encode()))


@pytest.mark.parametrize(
    "kept",
    [
        b"x",
        base64.b64encode(b"not compressed"),
        base64.b64encode(zlib.compress(b"not json")),
        _packed([1, 2]),
        _packed({"count": 1}),
        _packed({"count": "1", "ids": ["1"]}),
        _packed({"count": 1, "ids": [1]}),
        _packed({"count": 2, "ids": ["1"]}),
    ],
    ids=["text", "not-zlib", "not-json", "list", "no-ids", "count-text", "id-number", "short"],
)
async def test_a_list_that_cannot_be_read_is_asked_again(
    session_factory: Factory, kept: bytes
) -> None:
    stub = RecordsStub(25, _MANY, _BATCH)

    async with _route(session_factory, stub) as api:
        _data(await api.read("random"))
        ((key, good),) = api.redis.values.items()
        api.redis.values[key] = kept
        stub.searches.clear()
        data = _data(await api.read("random"))

    assert data["count"] == 25
    assert len(stub.searches) == 1
    assert api.redis.values == {key: good}


async def test_best_keeps_nothing(session_factory: Factory) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        _data(await api.read())

    assert api.redis.values == {}


async def test_random_above_the_limit_is_refused_and_not_asked_twice(
    session_factory: Factory,
) -> None:
    ids = [str(number) for number in range(1, 10_001)]
    stub = RecordsStub(10_000, ids, _BATCH)

    async with _route(session_factory, stub) as api:
        for _ in range(2):
            response = await api.read("random")
            assert _error(response) == (
                422,
                "RANDOM_TOO_LARGE",
                "PubMed lists only the first 9,999 records of a search.",
            )
            assert response.json()["error"]["details"] == {"count": 10_000, "limit": 9_999}

    assert len(stub.searches) == 1
    assert stub.fetched == []

    most = RecordsStub(9_999, ids[:9_999], _BATCH)
    async with _route(session_factory, most) as api:
        assert _data(await api.read("random"))["count"] == 9_999


@pytest.mark.parametrize("ids", [_MANY[:24], [*_MANY[:24], _MANY[0]]], ids=["short", "repeated"])
async def test_a_random_list_that_is_not_whole_is_a_502(
    session_factory: Factory, ids: list[str]
) -> None:
    stub = RecordsStub(25, ids, _BATCH)

    async with _route(session_factory, stub) as api:
        response = await api.read("random")

    assert _error(response) == _NO_ANSWER
    assert api.redis.values == {}
    assert stub.fetched == []


async def test_one_deadline_covers_both_calls(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Each call alone is well inside the deadline, and the two together are well past it.
    monkeypatch.setattr(records, "_DEADLINE_S", 1.0)

    async def during(_step: Step) -> None:
        await asyncio.sleep(0.6)

    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH, during=during)

    async with _route(session_factory, stub) as api:
        response = await api.read()

    assert _error(response) == _NO_ANSWER
    assert len(stub.fetched) == 1


@pytest.mark.parametrize("step", ["esearch", "efetch"])
async def test_pubmed_that_does_not_answer_is_a_502(session_factory: Factory, step: Step) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH, fails=step)

    async with _route(session_factory, stub) as api:
        response = await api.read()

    assert _error(response) == _NO_ANSWER
    assert len(stub.fetched) == (1 if step == "efetch" else 0)
    assert api.redis.values == {}


async def test_a_random_search_that_fails_keeps_nothing(session_factory: Factory) -> None:
    stub = RecordsStub(25, _MANY, _BATCH, fails="esearch")

    async with _route(session_factory, stub) as api:
        response = await api.read("random")

    assert _error(response) == _NO_ANSWER
    assert api.redis.values == {}


async def test_without_a_contact_address_it_is_a_503(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)

    async with _route(session_factory, None) as api:
        response = await api.read()

    assert _error(response)[:2] == (503, "NCBI_EMAIL_NOT_CONFIGURED")
    assert units_left(RECORDS, "records", api.user) == 20


async def test_no_transaction_is_open_while_pubmed_answers(session_factory: Factory) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[tuple[Step, bool, int]] = []

    async with throwaway_project(session_factory) as pid:
        user = await committed_member(session_factory, pid)
        async with session_factory() as caller:

            async def during(step: Step) -> None:
                seen.append((step, caller.in_transaction(), pool.checkedout()))

            stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH, during=during)
            await records.read_records(
                caller,
                "asthma",
                "random",
                0,
                project_id=pid,
                user_id=user,
                open_client=stub.open,
                cache=DayCache(MemoryRedis()),  # type: ignore[arg-type]
            )

    assert seen == [("esearch", False, 0), ("efetch", False, 0)]


@pytest.mark.parametrize(
    ("role", "status"), [("viewer", 403), (None, 404)], ids=["viewer 403", "stranger 404"]
)
async def test_only_a_reviewer_reads_records(
    session_factory: Factory, role: str | None, status: int
) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub, role) as api:
        response = await api.read()

    assert response.status_code == status, response.text
    assert (stub.searches, stub.fetched) == ([], [])
    assert units_left(RECORDS, "records", api.user) == 20


async def test_records_have_a_quota_of_their_own(session_factory: Factory) -> None:
    stub = RecordsStub(0, [], _BATCH)

    async with _route(session_factory, stub) as api:
        _data(await api.read())
        for _ in range(18):
            spend(RECORDS, "records", api.user)
        _data(await api.read())
        refused = await api.read()

    assert _error(refused) == (
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many record lists. Try again in a minute.",
    )
    assert len(stub.searches) == 2
    assert units_left(CHECKS, "check", api.user) == CHECKS.amount


@pytest.mark.parametrize(
    "change",
    [{"page": -1}, {"page": 100}, {"order": "newest"}, {"query_text": " \n"}, {"extra": 1}],
    ids=["page-1", "page-100", "order", "blank", "unknown-key"],
)
async def test_a_bad_body_is_refused(session_factory: Factory, change: dict[str, Any]) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        response = await api.post({"query_text": "asthma", "order": "best", "page": 0} | change)

    assert _error(response)[:2] == (422, "VALIDATION_ERROR")
    assert stub.searches == []


async def test_page_99_is_the_last(session_factory: Factory) -> None:
    stub = RecordsStub(3, [_PLAIN, _FULL, _THIRD], _BATCH)

    async with _route(session_factory, stub) as api:
        _data(await api.read(page=99))

    assert stub.searches == [(10, 990, "relevance")]
