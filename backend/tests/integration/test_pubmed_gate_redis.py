"""The efetch throttle gate on a real Redis: separate clients share one budget.

Two ``RedisIntervalGate`` instances over separate connections stand in for
two worker processes.
"""

from __future__ import annotations

import asyncio
import os
import time
from uuid import uuid4

import httpx
import pytest
import redis
from redis.asyncio import Redis

from app.core.config import settings
from app.services.clinicaltrials_client import GATE_INTERVAL_S, GATE_KEY
from app.services.pubmed_client import (
    GATE_LOCK_KEY,
    MIN_REQUEST_INTERVAL_S,
    RedisIntervalGate,
)
from app.services.search.preview import web_pubmed_client
from app.services.search.register_run import web_clinicaltrials_client


@pytest.fixture(scope="module")
def redis_uri() -> str:
    try:
        reachable = bool(redis.Redis.from_url(settings.REDIS_URL, socket_connect_timeout=1).ping())
    except redis.RedisError:
        reachable = False
    if not reachable:
        if os.environ.get("CI"):
            pytest.fail(f"Redis is required in CI ({settings.REDIS_URL.split('@')[-1]})")
        pytest.skip("Redis not reachable at settings.REDIS_URL")
    return settings.REDIS_URL


async def test_two_processes_start_requests_one_interval_apart(redis_uri: str) -> None:
    a, b = Redis.from_url(redis_uri), Redis.from_url(redis_uri)
    starts: list[float] = []

    async def request(gate: RedisIntervalGate) -> None:
        await gate.wait()
        starts.append(time.monotonic())

    try:
        await asyncio.gather(
            request(RedisIntervalGate(a)),
            request(RedisIntervalGate(b)),
            request(RedisIntervalGate(a)),
        )
    finally:
        await a.aclose()
        await b.aclose()

    starts.sort()
    gaps = [later - earlier for earlier, later in zip(starts, starts[1:], strict=False)]
    assert len(gaps) == 2
    assert all(gap >= MIN_REQUEST_INTERVAL_S - 0.01 for gap in gaps), gaps


async def test_two_gates_with_two_keys_do_not_wait_for_each_other(redis_uri: str) -> None:
    client = Redis.from_url(redis_uri)
    one, other = (f"test:gate:{uuid4()}" for _ in range(2))
    try:
        started = time.monotonic()
        await RedisIntervalGate(client, key=one, interval_s=2.0).wait()
        await RedisIntervalGate(client, key=other, interval_s=2.0).wait()
        unhindered = time.monotonic() - started
        await RedisIntervalGate(client, key=one, interval_s=2.0).wait()
        spaced = time.monotonic() - started
    finally:
        await client.aclose()

    assert unhindered < 1.0, unhindered
    assert spaced >= 1.99, spaced


async def test_a_slow_request_does_not_delay_the_next_start(redis_uri: str) -> None:
    a, b = Redis.from_url(redis_uri), Redis.from_url(redis_uri)
    starts: list[float] = []

    async def request(gate: RedisIntervalGate, takes: float) -> None:
        await gate.wait()
        starts.append(time.monotonic())
        await asyncio.sleep(takes)

    try:
        slow = asyncio.create_task(request(RedisIntervalGate(a), 2.0))
        while not starts:
            await asyncio.sleep(0.01)
        await request(RedisIntervalGate(b), 0.0)
        await slow
    finally:
        await a.aclose()
        await b.aclose()

    first, second = starts
    assert 0.33 <= second - first <= 1.0, second - first


async def test_the_gate_waits_for_a_lock_the_old_code_holds(redis_uri: str) -> None:
    """During a deploy an old worker holds the key through its whole request."""
    a, b = Redis.from_url(redis_uri), Redis.from_url(redis_uri)
    old = a.lock(GATE_LOCK_KEY, timeout=60)

    async def release_later() -> float:
        await asyncio.sleep(0.5)
        released = time.monotonic()
        await old.release()
        return released

    try:
        assert await old.acquire()
        releasing = asyncio.create_task(release_later())
        await RedisIntervalGate(b).wait()
        passed = time.monotonic()
        assert passed >= await releasing
    finally:
        await a.aclose()
        await b.aclose()


async def test_the_web_process_and_the_worker_share_one_gate(
    redis_uri: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    worker = Redis.from_url(redis_uri)
    starts: list[float] = []

    def answer(_request: httpx.Request) -> httpx.Response:
        starts.append(time.monotonic())
        return httpx.Response(
            200, json={"esearchresult": {"count": "0", "idlist": [], "querytranslation": ""}}
        )

    async def work() -> None:
        await RedisIntervalGate(worker).wait()
        starts.append(time.monotonic())

    try:
        async with web_pubmed_client() as client:
            client._transport = httpx.MockTransport(answer)
            await asyncio.gather(client.esearch("asthma", limit=0), work())
    finally:
        await worker.aclose()

    first, second = sorted(starts)
    assert second - first >= MIN_REQUEST_INTERVAL_S - 0.01, second - first


async def test_the_web_client_of_the_register_uses_its_gate(redis_uri: str) -> None:
    worker = Redis.from_url(redis_uri)
    starts: list[float] = []

    def answer(_request: httpx.Request) -> httpx.Response:
        starts.append(time.monotonic())
        return httpx.Response(200, json={"totalCount": 0, "studies": []})

    async def work() -> None:
        await RedisIntervalGate(worker, key=GATE_KEY, interval_s=GATE_INTERVAL_S).wait()
        starts.append(time.monotonic())

    try:
        async with web_clinicaltrials_client() as client:
            gate = client._gate
            assert isinstance(gate, RedisIntervalGate)
            assert (
                (gate._key, gate._interval_s)
                == (GATE_KEY, GATE_INTERVAL_S)
                == (
                    "clinicaltrials:request",
                    1.5,
                )
            )
            client._transport = httpx.MockTransport(answer)
            await asyncio.gather(client.count('"asthma"'), work())
        asked = time.monotonic()
        await RedisIntervalGate(worker).wait()
        pubmed_waited = time.monotonic() - asked
    finally:
        await worker.aclose()

    first, second = sorted(starts)
    assert second - first >= 1.5 - 0.01, second - first
    assert pubmed_waited < 1.0, pubmed_waited
