"""ClinicalTrials.gov API v2: the count, the ids and the studies of an expression.

The service accepts only GET, so the expression is in the URL sent to it, and nowhere
else: no error of this client repeats what was sent or answered (a 400 repeats the
query, so only its status is read). The host is fixed, no redirect is followed, and
each attempt has a total time and its answer a largest size.

Every request passes through a gate; the app passes a ``RedisIntervalGate`` with
``GATE_KEY`` and ``GATE_INTERVAL_S``, one budget for the whole deployment.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Annotated, TypeVar
from urllib.parse import quote, urlencode

import httpx
from pydantic import BaseModel, Field, ValidationError

from app.services.pubmed_client import GateBusyError, RequestGate, Sleep

GATE_KEY = "clinicaltrials:request"
GATE_INTERVAL_S = 1.5  # the official rate is unknown; this is 40 a minute
IDS_PER_FETCH = 100
_HOST = "https://clinicaltrials.gov"
_STUDIES = "/api/v2/studies"
_VERSION = "/api/v2/version"
_PAGE_SIZE = 1_000
_MAX_PAGES = 10
_MAX_QUERY_CHARS = 7_000
_MAX_ANSWER_BYTES = 5_000_000
_ATTEMPT_TIMEOUT_S = 10.0
_FIRST_BACKOFF_S = 1.0
_STUDY_FIELDS = "NCTId,BriefTitle,OfficialTitle,BriefSummary,StudyFirstPostDate"


class RegisterFetchError(Exception):
    """A request failed. Its text is fixed words, a status or an exception's type."""


@dataclass(frozen=True)
class DataVersion:
    api_version: str
    data_timestamp: str  # as answered; it has no time zone


@dataclass(frozen=True)
class IdPage:
    total: int
    ids: tuple[str, ...]
    next_token: str | None


@dataclass(frozen=True)
class Study:
    nct: str
    title: str | None  # the official one, else the brief one
    summary: str | None
    first_posted: str | None  # ``YYYY-MM-DD``, or ``YYYY-MM``


class _Identification(BaseModel):
    nct: str = Field(alias="nctId", pattern=r"^NCT[0-9]{8}$")
    brief: str | None = Field(default=None, alias="briefTitle")
    official: str | None = Field(default=None, alias="officialTitle")


class _Date(BaseModel):
    date: str | None = Field(default=None, pattern=r"^[0-9]{4}(-[0-9]{2}){1,2}$")


class _Status(BaseModel):
    first_posted: _Date = Field(default_factory=_Date, alias="studyFirstPostDateStruct")


class _Description(BaseModel):
    summary: str | None = Field(default=None, alias="briefSummary")


class _Protocol(BaseModel):
    identification: _Identification = Field(alias="identificationModule")
    status: _Status = Field(default_factory=_Status, alias="statusModule")
    description: _Description = Field(default_factory=_Description, alias="descriptionModule")


class _Entry(BaseModel):
    protocol: _Protocol = Field(alias="protocolSection")


class _Studies(BaseModel):
    studies: list[_Entry]
    next_token: str | None = Field(default=None, alias="nextPageToken")


class _Counted(_Studies):
    total: Annotated[int, Field(ge=0, alias="totalCount")]


class _Version(BaseModel):
    api_version: str = Field(alias="apiVersion")
    data_timestamp: str = Field(alias="dataTimestamp")


_Answer = TypeVar("_Answer", bound=BaseModel)


class ClinicalTrialsClient:
    def __init__(
        self,
        gate: RequestGate,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Sleep = asyncio.sleep,
        max_attempts: int = 2,
        deadline_s: float | None = None,
    ) -> None:
        self._gate = gate
        self._transport = transport
        self._sleep = sleep
        self._max_attempts = max_attempts
        self._deadline_s = deadline_s  # of one request, with its waits and retries

    async def count(self, expression: str) -> int:
        page = await self._get(_STUDIES, _search(expression, page_size=1), _Counted)
        return page.total

    async def first_page(self, expression: str) -> IdPage:
        page = await self._get(_STUDIES, _search(expression, page_size=_PAGE_SIZE), _Counted)
        return IdPage(total=page.total, ids=_ids(page), next_token=page.next_token)

    async def all_ids(self, expression: str, first: IdPage) -> tuple[str, ...]:
        """Every id of the search ``first`` is the first page of, or a failure.

        It stops at ``first.total`` ids: a full last page still has a token.
        """
        ids, token, pages = list(first.ids), first.next_token, 1
        while token and len(ids) < first.total and pages < _MAX_PAGES:
            params = {**_search(expression, page_size=_PAGE_SIZE), "pageToken": token}
            page = await self._get(_STUDIES, params, _Studies)
            ids.extend(_ids(page))
            token, pages = page.next_token, pages + 1
        if not len(ids) == len(set(ids)) == first.total:
            raise RegisterFetchError("ClinicalTrials.gov ids do not add up to the total")
        return tuple(ids)

    async def version(self) -> DataVersion:
        answer = await self._get(_VERSION, {}, _Version)
        return DataVersion(answer.api_version, answer.data_timestamp)

    async def studies(self, ids: Sequence[str]) -> dict[str, Study]:
        """One batch by the number each study answers with; an id unknown there is absent."""
        if not ids:
            return {}
        if len(ids) > IDS_PER_FETCH:
            raise ValueError(f"A batch is limited to {IDS_PER_FETCH} ids")
        # Without ``pageSize`` the service answers 10.
        params = {"filter.ids": ",".join(ids), "pageSize": str(len(ids)), "fields": _STUDY_FIELDS}
        answer = await self._get(_STUDIES, params, _Studies)
        return {study.nct: study for study in map(_study, answer.studies)}

    async def _get(self, path: str, params: dict[str, str], shape: type[_Answer]) -> _Answer:
        """One gated GET, answered 200 in the expected shape.

        No error is raised inside an ``except``: the chained one would carry the URL or
        the answer.
        """
        # Looked for, not caught: an encoding error holds the whole value.
        if any("\ud800" <= char <= "\udfff" for value in params.values() for char in value):
            raise RegisterFetchError("ClinicalTrials.gov cannot be sent a lone surrogate")
        # Every character encoded: no less than what is sent.
        if len(urlencode(params, quote_via=quote, safe="")) > _MAX_QUERY_CHARS:
            raise RegisterFetchError("ClinicalTrials.gov cannot be sent an address this long")
        content: bytes | None = None
        try:
            async with asyncio.timeout(self._deadline_s):
                content = await self._attempts(path, params)
        except TimeoutError:
            pass
        if content is None:
            raise RegisterFetchError("ClinicalTrials.gov did not answer in time")
        try:
            return shape.model_validate_json(content)
        except ValidationError:
            pass
        raise RegisterFetchError("ClinicalTrials.gov answered in a shape prumo cannot read")

    async def _attempts(self, path: str, params: dict[str, str]) -> bytes:
        """429, 5xx, timeouts, network errors and a busy gate are tried again; no other."""
        backoff = _FIRST_BACKOFF_S
        for attempt in range(1, self._max_attempts + 1):
            retry = True
            try:
                await self._gate.wait()
                # httpx's timeout restarts with every part received; this one does not.
                async with asyncio.timeout(_ATTEMPT_TIMEOUT_S):
                    status_code, content = await self._read(path, params)
                if content is not None:
                    return content
                failure = f"answered {status_code}"
                retry = status_code == 429 or status_code >= 500
            except GateBusyError:
                failure = "throttle gate busy"
            except (httpx.TimeoutException, httpx.NetworkError, TimeoutError) as exc:
                failure = f"request failed: {type(exc).__name__}"
            except httpx.HTTPError as exc:
                failure, retry = f"request failed: {type(exc).__name__}", False
            if not retry or attempt == self._max_attempts:
                break
            await self._sleep(backoff)
            backoff *= 2
        raise RegisterFetchError(f"ClinicalTrials.gov {failure}")

    async def _read(self, path: str, params: dict[str, str]) -> tuple[int, bytes | None]:
        """The status, and the body of a 200, read no further than ``_MAX_ANSWER_BYTES``."""
        async with (
            httpx.AsyncClient(
                base_url=_HOST,
                transport=self._transport,
                timeout=_ATTEMPT_TIMEOUT_S,
                follow_redirects=False,
                # A compressed part is expanded whole, before its size can be checked.
                headers={"Accept-Encoding": "identity"},
            ) as client,
            client.stream("GET", path, params=params) as response,
        ):
            if response.status_code != 200:
                return response.status_code, None
            if response.headers.get("Content-Encoding", "identity") != "identity":
                raise RegisterFetchError("ClinicalTrials.gov answered compressed")
            content = bytearray()
            async for part in response.aiter_bytes():
                content += part
                if len(content) > _MAX_ANSWER_BYTES:
                    raise RegisterFetchError("ClinicalTrials.gov answer is too long")
            return response.status_code, bytes(content)


def _search(expression: str, *, page_size: int) -> dict[str, str]:
    return {
        "query.term": expression,
        "countTotal": "true",
        "pageSize": str(page_size),
        "fields": "NCTId",
    }


def _ids(page: _Studies) -> tuple[str, ...]:
    return tuple(entry.protocol.identification.nct for entry in page.studies)


def _study(entry: _Entry) -> Study:
    protocol = entry.protocol
    named = protocol.identification
    return Study(
        nct=named.nct,
        title=(named.official or "").strip() or (named.brief or "").strip() or None,
        summary=(protocol.description.summary or "").strip() or None,
        first_posted=protocol.status.first_posted.date,
    )
