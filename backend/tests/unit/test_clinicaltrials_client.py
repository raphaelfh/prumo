"""The ClinicalTrials.gov client over ``httpx.MockTransport``. No test reaches the service.

``fixtures/ctgov/README.md`` says which answers were recorded and which are written by hand.
"""

from __future__ import annotations

import asyncio
import gzip
import traceback
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import logfire
import pytest
from structlog.testing import capture_logs

from app.services import clinicaltrials_client
from app.services.clinicaltrials_client import (
    ClinicalTrialsClient,
    DataVersion,
    IdPage,
    RegisterFetchError,
    Study,
)
from app.services.pubmed_client import GateBusyError
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_FIXTURES = Path(__file__).parents[1] / "fixtures/ctgov"
_MARKER = "zz-marker-word"
_FIELDS = "NCTId,BriefTitle,OfficialTitle,BriefSummary,StudyFirstPostDate"

Answer = Callable[[httpx.Request], httpx.Response]


def _fixture(name: str) -> bytes:
    return (_FIXTURES / name).read_bytes()


class _Gate:
    def __init__(self, busy: int = 0) -> None:
        self.passed = 0
        self._busy = busy

    async def wait(self) -> None:
        if self._busy:
            self._busy -= 1
            raise GateBusyError("clinicaltrials:request")
        self.passed += 1


async def _no_sleep(_seconds: float) -> None:
    return None


def _client(answer: Answer, seen: list[httpx.Request] | None = None, **kwargs: Any) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return answer(request)

    kwargs.setdefault("gate", _Gate())
    kwargs.setdefault("sleep", _no_sleep)
    return ClinicalTrialsClient(transport=httpx.MockTransport(handler), **kwargs)


def _answers(content: bytes, status: int = 200) -> Answer:
    return lambda _request: httpx.Response(status, content=content)


def _in_turn(*responses: httpx.Response) -> Answer:
    left = iter(responses)
    return lambda _request: next(left)


def _nct(number: int) -> str:
    return f"NCT{number:08d}"


def _page(total: int, numbers: range | list[int], token: str | None = None) -> httpx.Response:
    body: dict[str, Any] = {
        "totalCount": total,
        "studies": [
            {"protocolSection": {"identificationModule": {"nctId": _nct(n)}}} for n in numbers
        ],
    }
    if token:
        body["nextPageToken"] = token
    return httpx.Response(200, json=body)


def _sent(request: httpx.Request) -> tuple[str, str, str, str, dict[str, str]]:
    url = request.url
    return request.method, url.scheme, url.host, url.path, dict(url.params)


async def test_the_request_is_a_get_to_the_fixed_host() -> None:
    seen: list[httpx.Request] = []
    gate = _Gate()
    client = _client(_answers(_fixture("page1.json")), seen, gate=gate)

    page = await client.first_page('("cystic fibrosis") AND ("ivacaftor")')

    assert [_sent(request) for request in seen] == [
        (
            "GET",
            "https",
            "clinicaltrials.gov",
            "/api/v2/studies",
            {
                "query.term": '("cystic fibrosis") AND ("ivacaftor")',
                "countTotal": "true",
                "pageSize": "1000",
                "fields": "NCTId",
            },
        )
    ]
    assert gate.passed == 1
    assert (page.total, len(page.ids), page.ids[0]) == (221, 5, "NCT03390985")
    assert page.next_token is not None


async def test_count_asks_for_one_study_and_the_total() -> None:
    seen: list[httpx.Request] = []

    assert await _client(_answers(_fixture("phrase_heart.json")), seen).count('"x"') == 13014
    assert await _client(_answers(_fixture("or_unknown.json"))).count('"x"') == 7536
    assert dict(seen[0].url.params) == {
        "query.term": '"x"',
        "countTotal": "true",
        "pageSize": "1",
        "fields": "NCTId",
    }


async def test_zero_is_an_answer() -> None:
    client = _client(_answers(_fixture("unknown.json")))

    assert await client.count('"zzqxvbnm"') == 0
    first = await client.first_page('"zzqxvbnm"')
    assert first == IdPage(total=0, ids=(), next_token=None)
    assert await client.all_ids('"zzqxvbnm"', first) == ()


async def test_the_version() -> None:
    seen: list[httpx.Request] = []

    version = await _client(_answers(_fixture("version.json")), seen).version()

    assert version == DataVersion(api_version="2.0.5", data_timestamp="2026-12-22T10:00:05")
    assert [_sent(request)[3:] for request in seen] == [("/api/v2/version", {})]


@pytest.mark.parametrize(
    "changed",
    [
        {"apiVersion": "2" * 33},
        {"apiVersion": ""},
        {"apiVersion": "2.0\x00"},
        {"dataTimestamp": "not a date"},
        {"dataTimestamp": "2026-02-30T10:00:05"},
        {"dataTimestamp": "2026-12-22T10:00:05\x00"},
        {"dataTimestamp": "2026-12-22T" + "1" * 5_000},
    ],
    ids=["long", "blank", "nul", "no-date", "no-such-day", "nul-after-the-date", "long-time"],
)
async def test_a_version_prumo_could_not_keep_is_a_failure(changed: dict[str, str]) -> None:
    body = {"apiVersion": "2.0.5", "dataTimestamp": "2026-12-22T10:00:05", **changed}

    with pytest.raises(RegisterFetchError, match="shape"):
        await _client(lambda _r: httpx.Response(200, json=body)).version()


async def test_a_version_with_only_a_date_is_read() -> None:
    body = {"apiVersion": "3.0.0-rc.1+b_2", "dataTimestamp": "2026-12-22"}

    version = await _client(lambda _r: httpx.Response(200, json=body)).version()

    assert version == DataVersion(api_version="3.0.0-rc.1+b_2", data_timestamp="2026-12-22")


async def test_paging_stops_at_the_total() -> None:
    seen: list[httpx.Request] = []
    client = _client(_answers(_fixture("record.json")), seen)

    first = await client.first_page("NCT00000102")

    assert first.next_token is not None
    assert await client.all_ids("NCT00000102", first) == ("NCT00000102",)
    assert len(seen) == 1


async def test_two_pages_are_joined() -> None:
    seen: list[httpx.Request] = []
    client = _client(
        _in_turn(_page(5, [1, 2], "t1"), _page(5, [3, 4], "t2"), _page(5, [5], None)), seen
    )

    first = await client.first_page('"x"')

    assert await client.all_ids('"x"', first) == tuple(_nct(n) for n in range(1, 6))
    assert [dict(request.url.params).get("pageToken") for request in seen] == [None, "t1", "t2"]
    assert {dict(request.url.params)["query.term"] for request in seen} == {'"x"'}


@pytest.mark.parametrize(
    "pages",
    [
        [_page(3, [1, 2], "t"), _page(3, [2])],
        [_page(4, [1, 2], "t"), _page(4, [3])],
        [_page(3, [1, 2], "t"), _page(3, [3, 3])],
        [_page(2, [1, 2, 3])],
        [_page(3, [1, 2])],
    ],
    ids=["repeated", "short-last-page", "one-too-many", "above-the-total", "no-token"],
)
async def test_ids_that_do_not_add_up_are_refused(pages: list[httpx.Response]) -> None:
    client = _client(_in_turn(*pages))
    first = await client.first_page('"x"')

    with pytest.raises(RegisterFetchError, match="add up"):
        await client.all_ids('"x"', first)


async def test_no_more_than_ten_pages_are_asked_for() -> None:
    seen: list[httpx.Request] = []
    client = _client(_in_turn(*[_page(100, [n], "t") for n in range(11)]), seen)
    first = await client.first_page('"x"')

    with pytest.raises(RegisterFetchError, match="add up"):
        await client.all_ids('"x"', first)

    assert len(seen) == 10


async def test_a_batch_asks_for_as_many_studies_as_ids() -> None:
    seen: list[httpx.Request] = []
    client = _client(_answers(b'{"studies": []}'), seen)
    ids = [_nct(n) for n in range(101)]

    await client.studies(ids[:100])

    assert dict(seen[0].url.params) == {
        "filter.ids": ",".join(ids[:100]),
        "pageSize": "100",
        "fields": _FIELDS,
    }
    with pytest.raises(ValueError, match="100"):
        await client.studies(ids)
    assert await client.studies([]) == {}
    assert len(seen) == 1


async def test_an_id_that_did_not_come_back_is_absent() -> None:
    client = _client(_answers(_fixture("ids.json")))

    found = await client.studies(["NCT00000102", "NCT04280705", "NCT99999999"])

    assert set(found) == {"NCT00000102", "NCT04280705"}


async def test_official_title_else_brief() -> None:
    client = _client(_answers(_fixture("ids.json")))

    found = await client.studies(["NCT00000102", "NCT04280705"])

    brief = found["NCT00000102"]
    assert brief.nct == "NCT00000102"
    assert brief.title == "Congenital Adrenal Hyperplasia: Calcium Channels as Therapeutic Targets"
    assert brief.summary is not None
    assert brief.summary.startswith("This study will test")
    assert brief.first_posted == "1999-11-04"
    assert str(found["NCT04280705"].title).startswith("A Multicenter, Adaptive")


async def test_the_answers_written_by_hand() -> None:
    async def only(name: str, asked: str) -> dict[str, Study]:
        return await _client(_answers(_fixture(name))).studies([asked])

    assert await only("no_title.json", "NCT00000001") == {
        "NCT00000001": Study("NCT00000001", None, "A summary.", "2001-02-03")
    }
    assert await only("month_date.json", "NCT00000002") == {
        "NCT00000002": Study("NCT00000002", "A study dated by month", None, "2001-02")
    }
    # Keyed by the number answered: the one asked for is absent.
    assert set(await only("new_number.json", "NCT00000003")) == {"NCT00000004"}


def _entry(number: int, date: Any = "2020-02-21", **named: Any) -> dict[str, Any]:
    return {
        "protocolSection": {
            "identificationModule": {"nctId": _nct(number), "briefTitle": "A title", **named},
            "statusModule": {"studyFirstPostDateStruct": {"date": date}},
            "descriptionModule": {"briefSummary": "A summary."},
        }
    }


def _good(number: int) -> Study:
    return Study(_nct(number), "A title", "A summary.", "2020-02-21")


async def _two(odd: Any) -> dict[str, Study]:
    """What ``odd`` and a good study, the second asked for, are read as."""
    answer = httpx.Response(200, json={"studies": [odd, _entry(2)]})
    return await _client(lambda _r: answer).studies([_nct(1), _nct(2)])


@pytest.mark.parametrize(
    "date",
    ["2020", "2020-99-00", "2020-13", "2020-00", "2020-02-30", "0000-01-01", "20200221", "", 2020],
)
async def test_a_date_it_cannot_read_is_no_date(date: Any) -> None:
    assert await _two(_entry(1, date)) == {
        _nct(1): Study(_nct(1), "A title", "A summary.", None),
        _nct(2): _good(2),
    }


async def test_a_nul_is_taken_out_of_the_text() -> None:
    """Postgres stores none, and the refusal would stop the whole import."""
    odd = _entry(1, briefTitle="a\x00b", officialTitle="\x00")
    odd["protocolSection"]["descriptionModule"]["briefSummary"] = "\x00c\x00 d"

    assert await _two(odd) == {
        _nct(1): Study(_nct(1), "ab", "c d", "2020-02-21"),
        _nct(2): _good(2),
    }


@pytest.mark.parametrize(
    "odd",
    [
        _entry(1, briefTitle=5),
        # Its number cannot be read either: the one that did not come back is not "not found".
        _entry(1, nctId="zz-marker-word"),
        {},
        None,
    ],
    ids=["title", "number", "empty", "null"],
)
async def test_a_study_it_cannot_read_fails_alone(odd: Any) -> None:
    assert await _two(odd) == {_nct(1): Study(_nct(1), None, None, None), _nct(2): _good(2)}


async def test_a_batch_with_no_readable_number_is_a_failure() -> None:
    answer = httpx.Response(200, json={"studies": [{}, {"nctId": _MARKER}]})

    with pytest.raises(RegisterFetchError, match="shape") as failed:
        await _client(lambda _r: answer).studies([_nct(1), _nct(2)])

    assert failed.value.__context__ is None


@pytest.mark.parametrize(
    "content",
    [
        b"<html>zz-marker-word</html>",
        b"{}",
        b'{"studies": "zz-marker-word"}',
        b'{"studies": [{"protocolSection": {"identificationModule": {"nctId": "zz-marker-word"}}}]}',
        b'{"studies": []}',
    ],
    ids=["not-json", "no-studies", "not-a-list", "not-a-number", "no-total"],
)
async def test_an_answer_it_cannot_use_is_a_failure(content: bytes) -> None:
    with pytest.raises(RegisterFetchError) as failed:
        await _client(_answers(content)).count('"x"')

    assert _MARKER not in str(failed.value)
    assert failed.value.__context__ is None


async def test_a_redirect_is_not_followed() -> None:
    seen: list[httpx.Request] = []
    client = _client(
        lambda _r: httpx.Response(302, headers={"Location": "https://elsewhere.test/x"}), seen
    )

    with pytest.raises(RegisterFetchError, match="302"):
        await client.count('"x"')

    assert len(seen) == 1


async def test_a_large_body_is_cut() -> None:
    sent: list[int] = []

    async def spaces() -> AsyncIterator[bytes]:
        yield b"{"
        for _ in range(200):
            sent.append(1)
            yield b" " * 100_000
        yield b"}"

    seen: list[httpx.Request] = []
    client = _client(lambda _r: httpx.Response(200, content=spaces()), seen)

    with pytest.raises(RegisterFetchError, match="too long"):
        await client.version()

    assert len(sent) < 60
    assert len(seen) == 1


async def test_a_compressed_answer_is_neither_asked_for_nor_read() -> None:
    seen: list[httpx.Request] = []
    client = _client(
        lambda _r: httpx.Response(
            200, headers={"Content-Encoding": "gzip"}, content=gzip.compress(b"{}")
        ),
        seen,
    )

    with pytest.raises(RegisterFetchError, match="compressed"):
        await client.version()

    assert [request.headers["Accept-Encoding"] for request in seen] == ["identity"]


async def test_the_total_deadline_holds() -> None:
    async def slow(_seconds: float) -> None:
        await asyncio.sleep(30)

    client = _client(_answers(b"", 500), sleep=slow, deadline_s=0.05)

    async with asyncio.timeout(5):
        with pytest.raises(RegisterFetchError, match="in time") as failed:
            await client.count('"x"')

    assert failed.value.__context__ is None


async def test_a_body_that_drips_ends_at_the_time_of_one_attempt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every part comes in time; the whole does not."""
    assert clinicaltrials_client._ATTEMPT_TIMEOUT_S == 10
    monkeypatch.setattr(clinicaltrials_client, "_ATTEMPT_TIMEOUT_S", 0.1)

    async def drip() -> AsyncIterator[bytes]:
        while True:
            yield b" "
            await asyncio.sleep(0.01)

    seen: list[httpx.Request] = []
    client = _client(lambda _r: httpx.Response(200, content=drip()), seen)

    async with asyncio.timeout(5):
        with pytest.raises(RegisterFetchError, match="TimeoutError"):
            await client.count('"x"')

    assert len(seen) == 2


def _failing(error: type[httpx.TransportError]) -> Answer:
    def answer(request: httpx.Request) -> httpx.Response:
        raise error(f"failed: {request.url}", request=request)

    return answer


@pytest.mark.parametrize(
    ("answer", "attempts"),
    [
        (_answers(b"", 429), 2),
        (_answers(b"", 500), 2),
        (_answers(b"", 503), 2),
        (_failing(httpx.ReadTimeout), 2),
        (_failing(httpx.ConnectError), 2),
        (_failing(httpx.RemoteProtocolError), 2),
        (_failing(httpx.LocalProtocolError), 1),
        (_answers(_fixture("unbalanced.txt"), 400), 1),
        (_answers(_fixture("badtoken.txt"), 400), 1),
        (_answers(b"", 404), 1),
        (_answers(b"", 414), 1),
    ],
    ids=[
        "429",
        "500",
        "503",
        "timeout",
        "network",
        "closed",
        "protocol",
        "400",
        "bad-token",
        "404",
        "414",
    ],
)
async def test_429_and_5xx_are_retried_and_400_is_not(answer: Answer, attempts: int) -> None:
    seen: list[httpx.Request] = []
    gate = _Gate()

    with pytest.raises(RegisterFetchError):
        await _client(answer, seen, gate=gate).count('"x"')

    assert (len(seen), gate.passed) == (attempts, attempts)


async def test_a_retry_that_is_answered_is_an_answer() -> None:
    waits: list[float] = []

    async def record(seconds: float) -> None:
        waits.append(seconds)

    client = _client(
        _in_turn(
            httpx.Response(429),
            httpx.Response(503),
            httpx.Response(200, content=_fixture("unknown.json")),
        ),
        sleep=record,
        max_attempts=3,
    )

    assert await client.count('"x"') == 0
    assert waits == [1.0, 2.0]


@pytest.mark.parametrize(
    ("status", "header", "waited"),
    [
        (429, "7", 7.0),
        (503, "7", 7.0),
        (429, "3600", 30.0),
        (429, "0", 1.0),
        (429, "Wed, 21 Oct 2026 07:28:00 GMT", 1.0),
        (429, "\u00b2", 1.0),
    ],
    ids=["429", "503", "capped", "zero", "date", "not-a-number"],
)
async def test_the_wait_the_service_asks_for_is_kept(
    status: int, header: str, waited: float
) -> None:
    waits: list[float] = []

    async def record(seconds: float) -> None:
        waits.append(seconds)

    refusal = httpx.Response(status, headers=[(b"Retry-After", header.encode("latin-1"))])
    client = _client(
        _in_turn(refusal, httpx.Response(200, content=_fixture("unknown.json"))), sleep=record
    )

    assert await client.count('"x"') == 0
    assert waits == [waited]


async def test_a_busy_gate_is_retried_and_sends_nothing() -> None:
    seen: list[httpx.Request] = []
    client = _client(_answers(_fixture("unknown.json")), seen, gate=_Gate(busy=1))

    assert await client.count('"x"') == 0
    assert len(seen) == 1

    with pytest.raises(RegisterFetchError, match="busy"):
        await _client(_answers(b""), seen, gate=_Gate(busy=2)).count('"x"')
    assert len(seen) == 1


@pytest.mark.parametrize(
    "expression",
    ["a" * 7_001, "é" * 1_200, "asth\ud800ma"],
    ids=["long", "long-once-encoded", "lone-surrogate"],
)
async def test_an_address_above_7000_is_never_sent(expression: str) -> None:
    seen: list[httpx.Request] = []
    gate = _Gate()
    client = _client(_answers(b""), seen, gate=gate)

    with pytest.raises(RegisterFetchError) as failed:
        await client.first_page(expression)

    assert (seen, gate.passed) == ([], 0)
    assert failed.value.__context__ is None


@pytest.mark.usefixtures("logging_set_up")
async def test_no_error_carries_the_query(caplog: pytest.LogCaptureFixture) -> None:
    exporter = span_exporter()
    repeated = f"token recognition error at: '\"{_MARKER}'".encode()
    answers = [
        _answers(repeated, 400),
        _answers(repeated, 500),
        _answers(repeated, 200),
        _failing(httpx.ConnectError),
        _failing(httpx.ReadTimeout),
        _failing(httpx.RemoteProtocolError),
    ]
    errors: list[RegisterFetchError] = []

    with capture_logs() as logs:
        for answer in answers:
            client = _client(answer)
            for call in (client.count, client.first_page):
                try:
                    with logfire.span("probe"):
                        await call(f'("{_MARKER}")')
                except RegisterFetchError as error:
                    errors.append(error)

    assert len(errors) == 2 * len(answers)
    for error in errors:
        told = f"{error} {error!r} {error.__cause__!r} {''.join(traceback.format_exception(error))}"
        assert _MARKER not in told
        assert error.__context__ is None
    assert_sent_nowhere(_MARKER, exporter, logs, caplog)
