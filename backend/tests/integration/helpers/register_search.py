"""A ClinicalTrials.gov that answers over ``httpx.MockTransport``, behind the real client."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

import httpx
from httpx import Response

from app.services.clinicaltrials_client import ClinicalTrialsClient


def ncts(count: int, first: int = 1) -> list[str]:
    return [f"NCT{first + n:08d}" for n in range(count)]


async def _no_sleep(_seconds: float) -> None:
    return None


class NoGate:
    async def wait(self) -> None:
        return None


def _protocol(nct: str) -> dict[str, Any]:
    return {
        "protocolSection": {
            "identificationModule": {"nctId": nct, "briefTitle": f"Trial {nct}"},
        }
    }


class RegisterStub:
    """The service: a search of ``ids``, its data version, and the studies by number."""

    def __init__(self) -> None:
        self.ids = ncts(3)
        self.total: int | None = None
        self.timestamps: list[str] = ["2026-12-22T10:00:05"]  # one per version asked, then the last
        self.broken: Callable[[httpx.Request], Response] | None = None
        self.during: Callable[[], Any] | None = None
        self.stalls: str | None = None  # a search of this word is not answered
        self.absent: set[str] = set()
        self.fails: set[str] = set()
        self.requests: list[httpx.Request] = []

    @property
    def pages(self) -> list[httpx.Request]:
        return [r for r in self.requests if "query.term" in r.url.params]

    async def answer(self, request: httpx.Request) -> Response:
        self.requests.append(request)
        if self.during is not None:
            waiting, self.during = self.during(), None
            if waiting is not None:
                await waiting
        if self.broken is not None:
            return self.broken(request)
        params = request.url.params
        if self.stalls is not None and self.stalls in params.get("query.term", ""):
            await asyncio.sleep(30)
        if request.url.path.endswith("/version"):
            stamp = self.timestamps.pop(0) if len(self.timestamps) > 1 else self.timestamps[0]
            return Response(200, json={"apiVersion": "2.0.5", "dataTimestamp": stamp})
        if "filter.ids" in params:
            asked = params["filter.ids"].split(",")
            if self.fails & set(asked):
                return Response(500)
            return Response(
                200, json={"studies": [_protocol(n) for n in asked if n not in self.absent]}
            )
        size, start = int(params["pageSize"]), int(params.get("pageToken", "0"))
        page: dict[str, Any] = {
            "totalCount": len(self.ids) if self.total is None else self.total,
            "studies": [_protocol(n) for n in self.ids[start : start + size]],
        }
        if start + size < len(self.ids):
            page["nextPageToken"] = str(start + size)
        return Response(200, json=page)

    def client(self) -> ClinicalTrialsClient:
        return ClinicalTrialsClient(
            NoGate(), transport=httpx.MockTransport(self.answer), sleep=_no_sleep
        )

    @asynccontextmanager
    async def open(self) -> AsyncIterator[ClinicalTrialsClient]:
        yield self.client()
