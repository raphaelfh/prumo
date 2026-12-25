"""The NLM MeSH lookup client, on recorded answers. No test reaches NLM.

The ``exact``, ``contains`` and ``details`` answers are recorded ones, of the public
heading "Heart Failure". No error or redirect of NLM was recorded: those pin what prumo
sends and how it reads the known shape.
"""

from __future__ import annotations

import asyncio
import gzip
import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import httpx
import logfire
import pytest
from structlog.testing import capture_logs

from app.services.mesh_client import MeshClient, MeshFetchError, MeshHeading
from tests.unit.helpers.log_privacy import assert_sent_nowhere, span_exporter

_FIXTURES = Path(__file__).parents[1] / "fixtures/mesh"
_MARKER = "zz-marker-word"
_HEART_FAILURE = MeshHeading(descriptor="D006333", heading="Heart Failure")


def _fixture(name: str) -> bytes:
    return (_FIXTURES / name).read_bytes()


def _client(
    answer: Callable[[httpx.Request], httpx.Response], seen: list[httpx.Request] | None = None
) -> MeshClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return answer(request)

    return MeshClient(transport=httpx.MockTransport(handler))


def _answers(content: bytes, status: int = 200) -> Callable[[httpx.Request], httpx.Response]:
    return lambda _request: httpx.Response(status, content=content)


def _sent(request: httpx.Request) -> tuple[str, str, str, str, dict[str, str]]:
    url = request.url
    return request.method, url.scheme, url.host, url.path, dict(url.params)


async def test_an_exact_heading() -> None:
    seen: list[httpx.Request] = []

    found = await _client(_answers(_fixture("exact.json")), seen).exact("Heart Failure")

    assert found == _HEART_FAILURE
    assert [_sent(request) for request in seen] == [
        (
            "GET",
            "https",
            "id.nlm.nih.gov",
            "/mesh/lookup/descriptor",
            {"label": "Heart Failure", "match": "exact"},
        )
    ]


async def test_an_exact_heading_in_another_case_keeps_nlm_s_spelling() -> None:
    client = _client(_answers(_fixture("exact.json")))

    assert await client.exact("HEART failure") == _HEART_FAILURE


async def test_a_made_up_heading_is_none() -> None:
    client = _client(_answers(_fixture("exact_none.json")))

    assert await client.exact("Heart Failurez") is None


async def test_the_entry_terms_without_the_preferred_and_the_inverted_ones() -> None:
    seen: list[httpx.Request] = []
    client = _client(_answers(_fixture("details.json")), seen)

    terms = await client.entry_terms("D006333")

    # Ten terms recorded: one preferred, three inverted ("Heart Failure, Congestive").
    assert terms == [
        "Cardiac Failure",
        "Congestive Heart Failure",
        "Heart Decompensation",
        "Left-Sided Heart Failure",
        "Myocardial Failure",
        "Right-Sided Heart Failure",
    ]
    assert [_sent(request)[3:] for request in seen] == [
        ("/mesh/lookup/details", {"descriptor": "D006333"})
    ]


async def test_an_unknown_descriptor_has_no_entry_terms() -> None:
    client = _client(_answers(_fixture("details_unknown.json")))

    assert await client.entry_terms("D999999999") == []


@pytest.mark.parametrize(
    "answer",
    [
        _answers(b"{}", 429),
        _answers(b"{}", 500),
        _answers(b"<html>zz-marker-word</html>"),
        _answers(b"{}"),
        _answers(b'[{"label": "zz-marker-word"}]'),
        _answers(b'{"terms": "zz-marker-word"}'),
        _answers(b'{"terms": [{"preferred": true}]}'),
    ],
    ids=["429", "500", "not-json", "no-terms", "a-list", "terms-not-a-list", "no-label"],
)
async def test_a_details_answer_it_cannot_use_is_a_failure(
    answer: Callable[[httpx.Request], httpx.Response],
) -> None:
    with pytest.raises(MeshFetchError) as failed:
        await _client(answer).entry_terms("D006333")

    assert _MARKER not in str(failed.value)
    assert failed.value.__context__ is None or failed.value.__suppress_context__


async def test_the_headings_that_contain_a_word() -> None:
    client = _client(_answers(_fixture("contains.json")))

    assert await client.search("heart failure") == [
        _HEART_FAILURE,
        MeshHeading(descriptor="D054144", heading="Heart Failure, Diastolic"),
        MeshHeading(descriptor="D054143", heading="Heart Failure, Systolic"),
    ]


async def test_contains_keeps_the_order_of_the_answer() -> None:
    labels = [f"Heart {letter}" for letter in "ZABCDEFGHIJK"]
    answer = [
        {"resource": f"http://id.nlm.nih.gov/mesh/D{n:06d}", "label": label}
        for n, label in enumerate(labels)
    ]
    seen: list[httpx.Request] = []

    found = await _client(_answers(json.dumps(answer).encode()), seen).search("heart")

    assert [hit.heading for hit in found] == labels[:10]
    assert found[0] == MeshHeading(descriptor="D000000", heading="Heart Z")
    assert [_sent(request)[3:] for request in seen] == [
        ("/mesh/lookup/descriptor", {"label": "heart", "match": "contains", "limit": "10"})
    ]


async def test_a_redirect_is_a_failure() -> None:
    seen: list[httpx.Request] = []
    client = _client(
        lambda _r: httpx.Response(302, headers={"Location": "https://elsewhere.test/mesh"}), seen
    )

    with pytest.raises(MeshFetchError, match="302"):
        await client.search("heart")

    assert len(seen) == 1


def _timing_out(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout(f"timed out: {request.url}", request=request)


@pytest.mark.parametrize(
    "answer",
    [
        _answers(b"[]", 429),
        _answers(b"[]", 500),
        _timing_out,
        _answers(b"<html>zz-marker-word</html>"),
        _answers(b'{"label": "zz-marker-word"}'),
        _answers(b'[{"resource":"http://elsewhere.test/mesh/D006333","label":"zz-marker-word"}]'),
    ],
    ids=["429", "500", "timeout", "not-json", "wrong-shape", "other-host"],
)
@pytest.mark.parametrize("call", ["search", "exact"])
async def test_an_answer_it_cannot_use_is_a_failure(
    answer: Callable[[httpx.Request], httpx.Response], call: str
) -> None:
    with pytest.raises(MeshFetchError) as failed:
        await getattr(_client(answer), call)(_MARKER)

    assert _MARKER not in str(failed.value)
    # A chained error would carry the URL or the answer into a traceback.
    assert failed.value.__context__ is None or failed.value.__suppress_context__


async def test_a_slowly_sent_answer_is_cut_off() -> None:
    async def trickle() -> AsyncIterator[bytes]:
        # Each part is well within the timeout of one read; the whole is not.
        for part in [b"["] + [b" "] * 40 + [b"]"]:
            await asyncio.sleep(0.02)
            yield part

    client = MeshClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=trickle())),
        timeout_s=0.2,
    )

    with pytest.raises(MeshFetchError, match="TimeoutError") as failed:
        await client.search("heart")

    assert failed.value.__suppress_context__


async def test_an_oversized_answer_is_not_read_to_the_end() -> None:
    sent: list[int] = []

    async def spaces() -> AsyncIterator[bytes]:
        yield b"["
        for _ in range(100):
            sent.append(1)
            yield b" " * 100_000
        yield b"]"

    client = _client(lambda _r: httpx.Response(200, content=spaces()))

    with pytest.raises(MeshFetchError, match="too long"):
        await client.search("heart")

    assert len(sent) < 20


async def test_a_compressed_answer_is_neither_asked_for_nor_read() -> None:
    # A few kB on the wire would be many MB in memory.
    seen: list[httpx.Request] = []
    client = _client(
        lambda _r: httpx.Response(
            200, headers={"Content-Encoding": "gzip"}, content=gzip.compress(b"[]")
        ),
        seen,
    )

    with pytest.raises(MeshFetchError, match="compressed"):
        await client.search("heart")

    assert [request.headers["Accept-Encoding"] for request in seen] == ["identity"]


@pytest.mark.usefixtures("logging_set_up")
async def test_nothing_sent_is_in_a_log_or_a_span(caplog: pytest.LogCaptureFixture) -> None:
    exporter = span_exporter()
    answers = [_answers(_fixture("exact_none.json")), _answers(b"[]", 500), _timing_out]
    outcomes: list[str] = []

    with capture_logs() as logs:
        for answer in answers:
            for call in ("search", "exact"):
                try:
                    with logfire.span("probe"):
                        await getattr(_client(answer), call)(_MARKER)
                    outcomes.append("answered")
                except MeshFetchError:
                    outcomes.append("failed")

    assert outcomes == ["answered"] * 2 + ["failed"] * 4
    assert_sent_nowhere(_MARKER, exporter, logs, caplog)
