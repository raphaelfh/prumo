"""A ClinicalTrials.gov that answers over ``httpx.MockTransport``, behind the real client."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import httpx
from httpx import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.services.article_delete_service import delete_project_articles
from app.services.clinicaltrials_client import ClinicalTrialsClient
from app.services.register_import_service import RegisterImportService
from app.services.search.quotas import REGISTER_CHECKS, RUNS
from app.services.search.strategy import save_strategy
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.protocol_search import commit_frozen, commit_text
from tests.integration.helpers.ris_import import Factory, count_rows
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_strategy import document
from tests.integration.helpers.search_terms import PubMedStub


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


@dataclass
class RegisterProject:
    """A committed project with a saved strategy, a register and a PubMed that are stubs."""

    factory: Factory
    pid: UUID
    user: UUID
    version: int
    register: RegisterStub
    pubmed: PubMedStub
    delay: MagicMock
    pubmed_delay: MagicMock
    token: str = field(default_factory=lambda: uuid4().hex)

    async def member(self, role: str = "reviewer") -> UUID:
        return await committed_member(self.factory, self.pid, role)

    async def request(
        self, path: str, body: dict[str, Any] | None = None, *, user: UUID | None = None
    ) -> Response:
        """One POST on a session of its own, as in the server."""

        async def own_session() -> AsyncGenerator[AsyncSession, None]:
            async with self.factory() as session:
                yield session

        async with self.factory() as unused, client_as(str(user or self.user), unused) as client:
            app.dependency_overrides[get_db] = own_session
            return await client.post(
                f"/api/v1/projects/{self.pid}/searches/{path}",
                json=body,
                headers={"Authorization": f"Bearer {self.token}"},
            )

    def pick(self, *concept_ids: str, **fields: Any) -> dict[str, Any]:
        return {
            "strategy_version": self.version,
            "concept_ids": list(concept_ids or ("c1", "c2")),
        } | fields

    async def check(self, *concept_ids: str, **kwargs: Any) -> Response:
        return await self.request("clinicaltrials/check", self.pick(*concept_ids), **kwargs)

    async def run(self, *concept_ids: str, **kwargs: Any) -> Response:
        return await self.request("clinicaltrials", self.pick(*concept_ids), **kwargs)

    async def retry(self, search_id: Any, **kwargs: Any) -> Response:
        return await self.request(f"{search_id}/import", **kwargs)

    async def work(self, *, batch_size: int = 100) -> str | None:
        """What the worker does with the last queued register import."""
        queued = self.delay.call_args.kwargs
        async with self.factory() as session:
            return await RegisterImportService(session).run_import(
                project_id=self.pid,
                sync_run_id=UUID(queued["sync_run_id"]),
                ids=queued["nct_ids"],
                client=self.register.client(),
                batch_size=batch_size,
            )

    async def failed_search(self) -> str:
        """A register search whose import could not be queued; its id."""
        self.delay.side_effect = ConnectionError("broker down")
        data = (await self.run()).json()["data"]
        self.delay.side_effect = None
        self.delay.reset_mock()
        return str(data["search_id"])

    async def move_on(self, raw: dict[str, Any]) -> None:
        async with self.factory() as session:
            saved = await save_strategy(
                session,
                project_id=self.pid,
                user_id=self.user,
                row_version=self.version,
                document=document(raw),
            )
        self.version = saved.row_version

    async def protocol_holds(self, raw: dict[str, Any], version: int, query: str) -> int:
        """A frozen ``raw`` whose text is the protocol's; the protocol version."""
        await commit_frozen(self.factory, self.pid, raw, version, query, saver=self.user)
        return await commit_text(self.factory, self.pid, query)

    async def searches(self) -> list[SearchRun]:
        async with self.factory() as session:
            query = select(SearchRun).where(SearchRun.project_id == self.pid)
            return list(await session.scalars(query.order_by(SearchRun.created_at)))

    async def runs(self) -> list[ArticleSyncRun]:
        async with self.factory() as session:
            query = select(ArticleSyncRun).where(ArticleSyncRun.project_id == self.pid)
            return list(await session.scalars(query.order_by(ArticleSyncRun.started_at)))

    async def titles(self) -> list[str]:
        async with self.factory() as session:
            query = select(Article.title).where(Article.project_id == self.pid)
            return sorted(await session.scalars(query))

    async def delete_article(self, nct: str) -> None:
        async with self.factory() as session:
            article = await session.scalar(
                select(Article.id).where(
                    Article.project_id == self.pid, Article.title == f"Trial {nct}"
                )
            )
            assert article is not None
            await delete_project_articles(session, project_id=self.pid, article_ids=[article])
            await session.commit()

    async def rows(self) -> tuple[int, int]:
        return (
            await count_rows(self.factory, SearchRun, self.pid),
            await count_rows(self.factory, ArticleSyncRun, self.pid),
        )

    async def nothing_happened(self) -> None:
        assert self.register.requests == []
        assert units_left(RUNS, "run", self.user) == RUNS.amount
        assert units_left(REGISTER_CHECKS, "register_check", self.user) == REGISTER_CHECKS.amount
        assert await self.rows() == (0, 0)
        self.delay.assert_not_called()
