"""A PubMed and a MeSH that answer by the text they get, and the day cache over memory.

No network.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Mapping, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal
from uuid import UUID
from xml.etree import ElementTree as ET

import httpx

from app.services.mesh_client import MeshClient
from app.services.pubmed_client import PubMedFetchError, PubMedSearch, _parse
from app.services.search.day_cache import DayCache
from app.services.search.strategy import save_strategy
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_strategy import document

_FIXTURES = Path(__file__).parents[2] / "fixtures/pubmed"
Step = Literal["esearch", "efetch"]


def found(*ids: str, count: int | None = None, skipped: tuple[str, ...] = ()) -> PubMedSearch:
    return PubMedSearch(
        count=len(ids) if count is None else count, ids=ids, reading="read", skipped=skipped
    )


class PubMedStub:
    """Answers ``esearch`` with ``answer(query)``, raising it when it is an exception."""

    def __init__(
        self,
        answer: Callable[[str], PubMedSearch | Exception] = lambda _query: found(count=7),
        *,
        during: Callable[[], Awaitable[None] | None] | None = None,
    ) -> None:
        self.calls: list[tuple[str, int]] = []
        self._answer = answer
        self._during = during

    @property
    def queries(self) -> list[str]:
        return [query for query, _limit in self.calls]

    async def esearch(self, query: str, *, limit: int) -> PubMedSearch:
        self.calls.append((query, limit))
        if self._during and (waiting := self._during()) is not None:
            await waiting
        answered = self._answer(query)
        if isinstance(answered, Exception):
            raise answered
        return answered

    @asynccontextmanager
    async def open(self) -> AsyncIterator[Any]:
        yield self


class RecordsStub:
    """A search that found ``count`` records, listed as ``ids``, and the fixture ``xml`` of them.

    ``during`` is awaited in both calls with the name of the call; ``fails`` is the call that
    PubMed does not answer.
    """

    def __init__(
        self,
        count: int,
        ids: Sequence[str],
        xml: str,
        *,
        during: Callable[[Step], Awaitable[None]] | None = None,
        fails: Step | None = None,
    ) -> None:
        self.searches: list[tuple[int, int, str | None]] = []
        self.fetched: list[list[str]] = []
        self._count = count
        self._ids = ids
        self._xml = xml
        self._during = during
        self._fails = fails

    async def _answering(self, step: Step) -> None:
        if self._during:
            await self._during(step)
        if step == self._fails:
            raise PubMedFetchError(f"{step} did not answer in time")

    async def esearch(
        self,
        query: str,  # noqa: ARG002
        *,
        limit: int,
        start: int = 0,
        sort: Literal["relevance"] | None = None,
    ) -> PubMedSearch:
        self.searches.append((limit, start, sort))
        await self._answering("esearch")
        return found(*self._ids[start : start + limit], count=self._count)

    async def efetch(self, pmids: Sequence[str]) -> dict[str, ET.Element]:
        self.fetched.append(list(pmids))
        await self._answering("efetch")
        return _parse((_FIXTURES / self._xml).read_bytes())

    @asynccontextmanager
    async def open(self) -> AsyncIterator[Any]:
        yield self


class MeshStub:
    """NLM with the headings of ``known`` (name to descriptor), matched whatever the case.

    ``fails`` names the headings whose request times out; ``calls`` is what was asked.
    """

    def __init__(
        self,
        known: Mapping[str, str],
        *,
        fails: Collection[str] = (),
        during: Callable[[], Awaitable[None] | None] | None = None,
    ) -> None:
        self.calls: list[str] = []
        self._known = known
        self._fails = fails
        self._during = during
        self.client = MeshClient(transport=httpx.MockTransport(self._answer))

    async def _answer(self, request: httpx.Request) -> httpx.Response:
        asked = request.url.params["label"]
        self.calls.append(asked)
        if self._during and (waiting := self._during()) is not None:
            await waiting
        if asked in self._fails:
            raise httpx.ReadTimeout("timed out", request=request)
        hits = [
            {"resource": f"http://id.nlm.nih.gov/mesh/{descriptor}", "label": heading}
            for heading, descriptor in self._known.items()
            if heading.casefold() == asked.casefold()
        ]
        return httpx.Response(200, json=hits)


class MemoryRedis:
    """The two Redis commands of ``DayCache``; values come back as bytes."""

    def __init__(self) -> None:
        self.values: dict[str, bytes] = {}
        self.lifetimes: set[int] = set()

    async def get(self, key: str) -> bytes | None:
        return self.values.get(key)

    async def set(self, key: str, value: str, *, ex: int) -> None:
        self.values[key] = value.encode()
        self.lifetimes.add(ex)


def memory_cache() -> DayCache:
    return DayCache(MemoryRedis())  # type: ignore[arg-type]


async def saved_strategy(
    factory: Factory, project_id: UUID, user_id: UUID, raw: dict[str, Any]
) -> int:
    """Save ``raw`` as the project's first strategy; its version."""
    async with factory() as session:
        saved = await save_strategy(
            session,
            project_id=project_id,
            user_id=user_id,
            row_version=None,
            document=document(raw),
        )
    return saved.row_version
