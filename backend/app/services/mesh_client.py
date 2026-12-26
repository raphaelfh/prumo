"""NLM's MeSH lookup service: headings that match a word, and their entry terms.

NLM accepts only GET, so the word is in the URL sent to it, and nowhere else: no error
of this client repeats what was sent or answered. The host is fixed and no redirect is
followed. Each request has a total deadline and its answer a largest size.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from typing import TypeVar

import httpx
from pydantic import BaseModel, TypeAdapter

_HOST = "https://id.nlm.nih.gov"
_MAX_HEADINGS = 10
_MAX_ANSWER_BYTES = 1_000_000
_RESOURCE = re.compile(r"https?://id\.nlm\.nih\.gov/mesh/(D[0-9]{6,9})")


class MeshFetchError(Exception):
    """A MeSH request failed. Its text is fixed words, a status or an exception's type."""


@dataclass(frozen=True)
class MeshHeading:
    descriptor: str
    heading: str


class _Hit(BaseModel):
    resource: str
    label: str


class _Term(BaseModel):
    label: str
    preferred: bool = False


class _Details(BaseModel):
    terms: list[_Term]


_HITS = TypeAdapter(list[_Hit])
_DETAILS = TypeAdapter(_Details)
_Answer = TypeVar("_Answer")


class MeshClient:
    def __init__(
        self, *, transport: httpx.AsyncBaseTransport | None = None, timeout_s: float = 8.0
    ) -> None:
        self._transport = transport
        self._timeout_s = timeout_s

    async def search(self, text: str) -> list[MeshHeading]:
        """The first headings that contain ``text``, in NLM's order."""
        return await self._descriptors(label=text, match="contains", limit=str(_MAX_HEADINGS))

    async def exact(self, heading: str) -> MeshHeading | None:
        """The heading of this name, whatever its case, in NLM's spelling."""
        found = await self._descriptors(label=heading, match="exact")
        wanted = heading.casefold()
        return next((hit for hit in found if hit.heading.casefold() == wanted), None)

    async def entry_terms(self, descriptor: str) -> list[str]:
        """The other names of a descriptor, without the inverted ones ("Failure, Heart")."""
        details = await self._get("details", {"descriptor": descriptor}, _DETAILS)
        return [t.label for t in details.terms if not t.preferred and ", " not in t.label]

    async def _descriptors(self, **params: str) -> list[MeshHeading]:
        headings = []
        for hit in (await self._get("descriptor", params, _HITS))[:_MAX_HEADINGS]:
            resource = _RESOURCE.fullmatch(hit.resource)
            if resource is None:
                raise MeshFetchError("MeSH answered with a resource it does not own")
            headings.append(MeshHeading(descriptor=resource[1], heading=hit.label))
        return headings

    async def _get(
        self, lookup: str, params: dict[str, str], shape: TypeAdapter[_Answer]
    ) -> _Answer:
        # ``from None`` throughout: the chained errors carry the URL or the answer.
        try:
            # httpx's timeout restarts with every part received; this one does not.
            async with asyncio.timeout(self._timeout_s):
                content = await self._read(lookup, params)
        except (httpx.HTTPError, TimeoutError) as exc:
            raise MeshFetchError(f"MeSH request failed: {type(exc).__name__}") from None
        try:
            return shape.validate_json(content)
        except ValueError:
            raise MeshFetchError("MeSH answered in a shape prumo cannot read") from None

    async def _read(self, lookup: str, params: dict[str, str]) -> bytes:
        """The body of one 200 answer, read no further than ``_MAX_ANSWER_BYTES``."""
        async with (
            httpx.AsyncClient(
                base_url=_HOST,
                transport=self._transport,
                timeout=self._timeout_s,
                follow_redirects=False,
                # A compressed part is expanded whole, before its size can be checked.
                headers={"Accept-Encoding": "identity"},
            ) as client,
            client.stream("GET", f"/mesh/lookup/{lookup}", params=params) as response,
        ):
            if response.status_code != 200:
                raise MeshFetchError(f"MeSH answered {response.status_code}")
            if response.headers.get("Content-Encoding", "identity") != "identity":
                raise MeshFetchError("MeSH answered compressed")
            content = bytearray()
            async for part in response.aiter_bytes():
                content += part
                if len(content) > _MAX_ANSWER_BYTES:
                    raise MeshFetchError("MeSH answer is too long")
            return bytes(content)
