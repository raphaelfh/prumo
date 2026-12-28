"""A PubMed run of the saved strategy: what the search keeps of it, and what is refused.

Each request has a session of its own. No test reaches NCBI.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.pubmed import pubmed_opener
from app.api.v1.endpoints import pubmed_import
from app.core.config import settings
from app.core.deps import get_db
from app.main import app
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.services.search.pubmed_run import run_pubmed_search
from app.services.search.quotas import RUNS
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import save_strategy
from app.utils.opaque_cursor import INT4_MAX
from app.worker import queue_health
from tests.fakes.queue import published
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.protocol_search import (
    commit_frozen,
    commit_text,
    commit_to_protocol,
)
from tests.integration.helpers.ris_import import Factory, count_rows
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import PubMedStub, found, saved_strategy
from tests.integration.helpers.shared_fixtures import throwaway_project

_RAW = blocks(
    "sepsis",
    limits={
        "humans": {"reason": "Animal studies are out."},
        "languages": {"languages": ["english"], "reason": "Who reads."},
    },
    known_articles=[{"kind": "pmid", "value": "31"}],
)
_TEXT = render_query(document(_RAW))
_OLD_PRINTING = "sepsis as an older prumo printed it"


@dataclass
class _Project:
    factory: Factory
    pid: UUID
    user: UUID
    version: int
    pubmed: PubMedStub
    during: list[Callable[[], Awaitable[None]]]

    async def run(self, body: dict[str, Any], user: UUID | None = None) -> Response:
        async def own_session() -> AsyncGenerator[AsyncSession, None]:
            async with self.factory() as session:
                yield session

        async with self.factory() as unused, client_as(str(user or self.user), unused) as client:
            app.dependency_overrides[get_db] = own_session
            return await client.post(
                f"/api/v1/projects/{self.pid}/searches/pubmed",
                json=body,
                headers={"Authorization": f"Bearer {uuid4().hex}"},
            )

    async def save(self, raw: dict[str, Any]) -> None:
        async with self.factory() as session:
            saved = await save_strategy(
                session,
                project_id=self.pid,
                user_id=self.user,
                row_version=self.version,
                document=document(raw),
            )
        self.version = saved.row_version

    async def freeze(self, raw: dict[str, Any], version: int, query: str) -> None:
        await commit_frozen(self.factory, self.pid, raw, version, query, saver=self.user)

    async def searched(self) -> str | None:
        async with self.factory() as session:
            return await session.scalar(
                select(SearchRun.query_text).where(SearchRun.project_id == self.pid)
            )

    async def snapshot(self) -> Any:
        async with self.factory() as session:
            return await session.scalar(
                select(SearchRun.strategy_snapshot).where(SearchRun.project_id == self.pid)
            )

    async def nothing_happened(self) -> None:
        assert self.pubmed.calls == []
        assert units_left(RUNS, "run", self.user) == RUNS.amount
        assert await count_rows(self.factory, SearchRun, self.pid) == 0
        assert await count_rows(self.factory, ArticleSyncRun, self.pid) == 0


@pytest.fixture
async def project(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[_Project]:
    monkeypatch.setattr(settings, "NCBI_EMAIL", "dev@prumo.test")
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    monkeypatch.setattr(pubmed_import.import_pubmed_task, "apply_async", published(MagicMock()))
    during: list[Callable[[], Awaitable[None]]] = []

    async def while_pubmed_answers() -> None:
        for step in during:
            await step()

    pubmed = PubMedStub(lambda _query: found("41000001"), during=while_pubmed_answers)
    app.dependency_overrides[pubmed_opener] = lambda: pubmed.open
    async with throwaway_project(session_factory) as pid:
        user = await committed_member(session_factory, pid, "reviewer")
        version = await saved_strategy(session_factory, pid, user, _RAW)
        yield _Project(session_factory, pid, user, version, pubmed, during)


@pytest.fixture(autouse=True)
def _no_overrides_left() -> Iterator[None]:
    yield
    app.dependency_overrides.clear()


def _kept(version: int) -> dict[str, Any]:
    return {
        "row_version": version,
        "document": document(_RAW).model_dump(mode="json"),
        "protocol_version": None,
    }


def _changed(response: Response) -> None:
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "STRATEGY_CHANGED"
    # The refusal repeats nothing of the strategy or the query.
    assert "sepsis" not in response.text


async def test_a_run_keeps_the_strategy_it_ran(project: _Project) -> None:
    response = await project.run({"query_text": _TEXT, "strategy_version": project.version})

    assert response.status_code == 202, response.text
    snapshot = await project.snapshot()
    assert snapshot == _kept(project.version)
    kept = snapshot["document"]
    assert kept["limits"]["humans"] == {"reason": "Animal studies are out."}
    assert kept["limits"]["languages"]["reason"] == "Who reads."
    assert kept["known_articles"] == [{"kind": "pmid", "value": "31"}]


async def test_a_run_of_a_changed_strategy_is_refused_before_pubmed(project: _Project) -> None:
    seen = project.version
    await project.save(blocks("sepsis", "septic shock"))

    _changed(await project.run({"query_text": _TEXT, "strategy_version": seen}))

    await project.nothing_happened()


async def test_a_query_that_is_not_the_strategys_text_is_refused(project: _Project) -> None:
    body = {"query_text": f"{_TEXT} AND adult", "strategy_version": project.version}

    _changed(await project.run(body))

    await project.nothing_happened()


async def test_the_role_is_answered_before_the_strategy(project: _Project) -> None:
    viewer = await committed_member(project.factory, project.pid, "viewer")
    body = {"query_text": "asthma", "strategy_version": project.version + 1}

    response = await project.run(body, user=viewer)

    assert response.status_code == 403, response.text
    await project.nothing_happened()


async def test_a_strategy_changed_while_pubmed_answers_keeps_the_old_snapshot(
    project: _Project,
) -> None:
    ran = project.version
    project.during.append(lambda: project.save(blocks("sepsis", "septic shock")))

    response = await project.run({"query_text": _TEXT, "strategy_version": ran})

    assert response.status_code == 202, response.text
    assert project.version == ran + 1
    assert await project.snapshot() == _kept(ran)


async def test_the_strategy_is_read_in_a_transaction_closed_before_pubmed(
    project: _Project,
) -> None:
    pool = project.factory.kw["bind"].pool
    seen: list[tuple[bool, int]] = []

    async with project.factory() as db:

        async def look() -> None:
            seen.append((db.in_transaction(), pool.checkedout()))

        project.during.append(look)
        await run_pubmed_search(
            db,
            project_id=project.pid,
            user_id=project.user,
            query=_TEXT,
            strategy_version=project.version,
            open_client=project.pubmed.open,
        )

    assert seen == [(False, 0)]


@pytest.mark.parametrize("dated", [False, True], ids=["query-only", "dated"])
async def test_the_old_body_still_runs(project: _Project, dated: bool) -> None:
    body = {"query_text": "asthma"}
    if dated:
        body["searched_on"] = datetime.now(UTC).date().isoformat()

    response = await project.run(body)

    assert response.status_code == 202, response.text
    async with project.factory() as session:
        sql_null = select(SearchRun.strategy_snapshot.is_(None)).where(
            SearchRun.project_id == project.pid
        )
        assert (await session.scalars(sql_null)).all() == [True]


async def test_a_client_cannot_send_a_snapshot(project: _Project) -> None:
    body = {
        "query_text": _TEXT,
        "strategy_version": project.version,
        "strategy_snapshot": _kept(project.version),
    }

    response = await project.run(body)

    assert response.status_code == 422, response.text
    await project.nothing_happened()


async def test_a_frozen_version_runs_after_the_strategy_moved_on(project: _Project) -> None:
    ran = project.version
    held = await commit_to_protocol(project.factory, project.pid, project.user, ran)
    await project.save(blocks("sepsis", "septic shock"))

    response = await project.run({"query_text": _TEXT, "strategy_version": ran})

    assert response.status_code == 202, response.text
    assert await project.snapshot() == _kept(ran) | {"protocol_version": held}


async def test_a_frozen_version_runs_beside_a_strategy_this_code_cannot_read(
    project: _Project,
) -> None:
    ran = project.version
    held = await commit_to_protocol(project.factory, project.pid, project.user, ran)
    async with project.factory() as session:
        await session.execute(
            text(
                "UPDATE public.search_strategies SET row_version = row_version + 1, "
                "document = jsonb_build_object('schema_version', 99) WHERE project_id = :pid"
            ),
            {"pid": str(project.pid)},
        )
        await session.commit()

    response = await project.run({"query_text": _TEXT, "strategy_version": ran})

    assert response.status_code == 202, response.text
    assert await project.snapshot() == _kept(ran) | {"protocol_version": held}


@pytest.mark.parametrize("moved", [True, False], ids=["moved-on", "same-version"])
async def test_a_frozen_query_no_longer_printed_the_same_still_runs(
    project: _Project, moved: bool
) -> None:
    ran = project.version
    await project.freeze(_RAW, ran, _OLD_PRINTING)
    if moved:
        await project.save(blocks("sepsis", "septic shock"))

    response = await project.run({"query_text": _OLD_PRINTING, "strategy_version": ran})

    assert response.status_code == 202, response.text
    assert project.pubmed.queries == [_OLD_PRINTING]
    assert await project.searched() == _OLD_PRINTING
    assert await project.snapshot() == _kept(ran)


async def test_a_run_sends_the_query_as_pasted_and_is_the_protocols(project: _Project) -> None:
    await project.save(text_mode("asthma\n"))
    ran = project.version
    held = await commit_to_protocol(project.factory, project.pid, project.user, ran)
    await project.save(text_mode("asthma"))

    pasted = await project.run({"query_text": "asthma\n", "strategy_version": ran})
    trimmed = await project.run({"query_text": "asthma", "strategy_version": project.version})

    assert (pasted.status_code, trimmed.status_code) == (202, 202), pasted.text + trimmed.text
    assert project.pubmed.queries == ["asthma\n", "asthma"]
    async with project.factory() as session:
        snapshots = await session.scalars(
            text(
                "SELECT strategy_snapshot->>'protocol_version' FROM public.search_runs "
                "WHERE project_id = :pid"
            ),
            {"pid": str(project.pid)},
        )
    assert list(snapshots) == [str(held)] * 2


async def test_a_version_out_of_range_is_422(project: _Project) -> None:
    response = await project.run({"query_text": _TEXT, "strategy_version": INT4_MAX + 1})

    assert response.status_code == 422, response.text
    await project.nothing_happened()


@pytest.mark.parametrize("elsewhere", [False, True], ids=["never", "another-project"])
async def test_a_version_never_saved_is_refused_before_pubmed(
    project: _Project, elsewhere: bool
) -> None:
    never = project.version + 5
    async with throwaway_project(project.factory) as other:
        if elsewhere:
            saver = await committed_member(project.factory, other)
            await commit_frozen(project.factory, other, _RAW, never, _TEXT, saver=saver)

        _changed(await project.run({"query_text": _TEXT, "strategy_version": never}))

    await project.nothing_happened()


async def test_the_protocols_text_with_another_versions_number_is_refused(
    project: _Project,
) -> None:
    await commit_to_protocol(project.factory, project.pid, project.user, project.version)
    await project.save(blocks("sepsis", "septic shock"))

    _changed(await project.run({"query_text": _TEXT, "strategy_version": project.version}))

    await project.nothing_happened()


async def test_a_run_of_the_working_strategy_names_no_protocol_version(
    project: _Project,
) -> None:
    await project.freeze(text_mode("asthma"), project.version, "asthma")
    await commit_text(project.factory, project.pid, "asthma")

    response = await project.run({"query_text": _TEXT, "strategy_version": project.version})

    assert response.status_code == 202, response.text
    assert await project.snapshot() == _kept(project.version)
