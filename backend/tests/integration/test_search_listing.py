"""The searches of a project with what each brought in, and what THIS person may do with them.

The service is read in sessions of its own; who may is read over HTTP. No test reaches
NCBI or Zotero.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.models.search_strategy import SearchStrategy
from app.schemas.search_run import ImportSearch, SearchListRead, SearchRow
from app.services.article_delete_service import delete_project_articles
from app.services.search.listing import _OUTSTANDING, list_searches
from app.services.search.render.clinicaltrials import render_expression
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import save_strategy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    Factory,
    embase_record,
    import_file,
    ris_batch,
    ris_record,
    send_batch,
)
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import saved_strategy
from tests.integration.helpers.shared_fixtures import throwaway_project

_DAY = date(2026, 3, 1)


def _embase(**fields: Any) -> ImportSearch:
    return ImportSearch.model_validate({"source": "embase", "searched_on": _DAY, **fields})


def _records(count: int, prefix: str = "L") -> list[Any]:
    return [embase_record(f"{prefix}{n}", f"{prefix} study {n}") for n in range(count)]


async def _list(
    factory: Factory,
    project_id: UUID,
    *,
    user_id: UUID = SEED.primary_profile,
    can_review: bool = True,
    is_manager: bool = True,
) -> SearchListRead:
    async with factory() as session:
        return await list_searches(
            session,
            project_id=project_id,
            user_id=user_id,
            can_review=can_review,
            is_manager=is_manager,
        )


async def _only(factory: Factory, project_id: UUID) -> SearchRow:
    [row] = (await _list(factory, project_id)).searches
    return row


@asynccontextmanager
async def _writing(factory: Factory) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        yield session
        await session.commit()


# ---- files


async def test_imported_is_received_minus_refused_over_distinct_files(
    session_factory: Factory,
) -> None:
    first = [*_records(498), ris_record("  "), ris_record("  ")]
    second = _records(312, "M")
    async with throwaway_project(session_factory) as pid:
        [answer] = await import_file(session_factory, pid, first, search=_embase())
        assert answer.search is not None
        await import_file(
            session_factory, pid, second, sha=OTHER_SHA, search=ImportSearch(id=answer.search.id)
        )

        for _ in range(2):
            row = await _only(session_factory, pid)

            assert (row.imported, row.refused) == (810, 2)
            assert [(f.imported, f.refused, f.complete) for f in row.files] == [
                (498, 2, True),
                (312, 0, True),
            ]
            assert [f.file_name for f in row.files] == ["search.ris", "search.ris"]
            assert row.import_run is None
            await import_file(session_factory, pid, first)


async def test_a_file_stopped_in_the_middle_is_not_complete(session_factory: Factory) -> None:
    records = _records(300)
    async with throwaway_project(session_factory) as pid:
        await send_batch(session_factory, pid, ris_batch(records, total=500, search=_embase()))

        row = await _only(session_factory, pid)

        assert (row.imported, row.refused) == (300, 0)
        assert [(f.imported, f.complete) for f in row.files] == [(300, False)]


async def test_a_file_is_counted_by_its_fullest_run(session_factory: Factory) -> None:
    """Imported whole, then again and stopped at its first batch."""
    records = _records(4)
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records, search=_embase())
        await send_batch(session_factory, pid, ris_batch(records[:2], total=4))

        row = await _only(session_factory, pid)

        assert [(f.imported, f.complete) for f in row.files] == [(4, True)]
        assert row.imported == 4


async def test_a_deleted_article_still_counts_as_imported(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _records(3), search=_embase())
        async with _writing(session_factory) as session:
            ids = list(await session.scalars(select(Article.id).where(Article.project_id == pid)))
            await delete_project_articles(session, project_id=pid, article_ids=ids)

        assert (await _only(session_factory, pid)).imported == 3


async def test_a_repeated_record_of_a_file_counts_as_received(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        record = embase_record("L1")
        await import_file(session_factory, pid, [record, record], search=_embase())

        row = await _only(session_factory, pid)

        assert (row.imported, row.refused) == (2, 0)


async def test_more_than_the_site_showed(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _records(812), search=_embase(reported_count=800))

        row = await _only(session_factory, pid)

        assert (row.reported_count, row.imported) == (800, 812)


# ---- records without a file


async def test_records_without_a_file_are_counted_once_over_all_runs(
    session_factory: Factory,
) -> None:
    """A PMID import and a Zotero one; a record that failed or was not found is not one."""
    async with throwaway_project(session_factory) as pid:
        async with _writing(session_factory) as session:
            sid = await add_search(session, pid, "pubmed")
            first = await add_run(session, pid, "pubmed", search=sid)
            await add_event(session, first, None, "inserted", pmid="1")
            await add_event(session, first, None, "failed", pmid="2")
            await add_event(session, first, None, "not_found", pmid="3")
            await add_event(session, first, None, "duplicate_in_request", pmid="1")
            second = await add_run(session, pid, "pubmed", search=sid)
            await add_event(session, second, None, "unchanged", pmid="1")
            await add_event(session, second, None, "updated", pmid="4")
            zotero = await add_run(session, pid, "zotero", search=sid)
            await add_event(session, zotero, None, "success", rid="zotero:AAAA")
            await add_event(session, zotero, None, "skipped", rid="zotero:BBBB")
            await add_event(session, zotero, None, "reactivated", rid="zotero:AAAA")
            await add_event(session, zotero, None, "removed_at_source", rid="zotero:CCCC")

        row = await _only(session_factory, pid)

        assert (row.imported, row.refused, row.files) == (4, 0, [])
        assert (row.not_found_count, row.not_found) == (1, ["3"])


@pytest.mark.parametrize(
    ("first", "missing"), [("not_found", ["7"]), ("failed", [])], ids=["not-found", "failed"]
)
async def test_a_repeated_pmid_without_a_record_is_not_imported(
    session_factory: Factory, first: str, missing: list[str]
) -> None:
    """Its repeat only says that it was sent twice."""
    async with throwaway_project(session_factory) as pid:
        async with _writing(session_factory) as session:
            sid = await add_search(session, pid, "pubmed")
            run = await add_run(session, pid, "pubmed", search=sid)
            await add_event(session, run, None, first, rid="7", pmid="7")
            await add_event(session, run, None, "duplicate_in_request", rid="7", pmid="7")

        row = await _only(session_factory, pid)

        assert row.imported == 0
        assert (row.not_found_count, row.not_found) == (len(missing), missing)


async def test_only_the_first_200_ids_not_found_are_listed(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        async with _writing(session_factory) as session:
            sid = await add_search(session, pid, "pubmed")
            run = await add_run(session, pid, "pubmed", search=sid)
            for n in range(201):
                await add_event(session, run, None, "not_found", pmid=str(1000 + n))

        row = await _only(session_factory, pid)

        assert row.not_found_count == 201
        assert row.not_found == [str(1000 + n) for n in range(200)]


# ---- what a row says of the search


async def test_a_row_says_who_and_when(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        async with _writing(session_factory) as session:
            user = await add_member(session, pid, "reviewer")
            older = await add_search(session, pid, "embase")
            newer = await add_search(session, pid, "scopus")
            await session.execute(
                update(SearchRun)
                .where(SearchRun.id == older)
                .values(
                    created_by=user,
                    created_at=datetime.now(UTC) - timedelta(days=1),
                    source_detail={"reading": "asthma[All Fields]", "skipped": ["x"]},
                    corrections=[
                        {"at": at, "by": str(user), "field": "platform", "old": None}
                        for at in ("2026-03-01T00:00:00+00:00", "2026-03-02T00:00:00+00:00")
                    ],
                )
            )
            await withdraw_search(session, older)

        read = await _list(session_factory, pid)

        assert read.can_review
        first, second = read.searches
        assert (first.id, second.id) == (newer, older)
        assert (first.created_by_name, second.created_by_name) == (
            "Integration Primary",
            "Screening Test User",
        )
        assert (first.reading, first.skipped, first.corrected_at) == (None, [], None)
        assert (first.withdrawn_at, first.withdrawn_by_name) == (None, None)
        assert (second.reading, second.skipped) == ("asthma[All Fields]", ["x"])
        assert second.corrected_at == datetime(2026, 3, 2, tzinfo=UTC)
        assert second.withdrawn_at is not None
        assert second.withdrawn_by_name == "Integration Primary"
        assert not second.can_change


# ---- a search run here


@dataclass
class _RunHere:
    search_id: UUID
    run_id: UUID


async def _run_here(
    factory: Factory,
    project_id: UUID,
    *,
    ids: tuple[str, ...] = ("1", "2", "3"),
    status: str = "completed",
    events: dict[str, str] | None = None,
    error_code: str | None = None,
    age: timedelta = timedelta(),
) -> _RunHere:
    """A search run in prumo with one run in ``status`` and an event per id of ``events``."""
    async with _writing(factory) as session:
        sid = await add_search(session, project_id, "pubmed")
        await session.execute(
            update(SearchRun)
            .where(SearchRun.id == sid)
            .values(
                query_origin="run_here",
                query_text="asthma",
                found_ids=list(ids),
                reported_count=len(ids),
            )
        )
        run = await add_run(session, project_id, "pubmed", search=sid)
        await session.execute(
            update(ArticleSyncRun)
            .where(ArticleSyncRun.id == run)
            .values(
                status=status,
                created_at=datetime.now(UTC) - age,
                failure_summary={"error_code": error_code} if error_code else None,
            )
        )
        for pmid, event_status in (events or {}).items():
            await add_event(session, run, None, event_status, rid=pmid, pmid=pmid)
    return _RunHere(sid, run)


async def test_a_running_import_says_how_far_it_is(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        here = await _run_here(session_factory, pid, status="running", events={"1": "inserted"})

        row = await _only(session_factory, pid)

        assert row.import_run is not None
        assert row.import_run.model_dump() == {
            "sync_run_id": here.run_id,
            "status": "running",
            "error_code": None,
            "done": 1,
            "total": 3,
            "can_retry": False,
        }


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ({"status": "failed", "events": {"1": "inserted"}}, ("failed", None, 1, True)),
        ({"status": "failed"}, ("failed", None, 0, True)),
        ({"status": "pending"}, ("pending", None, 0, False)),
        (
            {"status": "failed", "error_code": "NCBI_UNAVAILABLE"},
            ("failed", "NCBI_UNAVAILABLE", 0, True),
        ),
        (
            {"events": {"1": "inserted", "2": "failed", "3": "not_found"}},
            ("completed", None, 2, True),
        ),
        (
            {"events": {"1": "inserted", "2": "not_found", "3": "unchanged"}},
            ("completed", None, 3, False),
        ),
        (
            {"status": "running", "age": timedelta(hours=2)},
            ("failed", "IMPORT_STALE", 0, True),
        ),
    ],
)
async def test_when_an_import_may_be_tried_again(
    session_factory: Factory, given: dict[str, Any], expected: tuple[Any, ...]
) -> None:
    async with throwaway_project(session_factory) as pid:
        await _run_here(session_factory, pid, **given)

        row = await _only(session_factory, pid)
        viewer = await _list(session_factory, pid, can_review=False)

        run = row.import_run
        assert run is not None
        assert (run.status, run.error_code, run.done, run.can_retry) == expected
        assert viewer.searches[0].import_run is not None
        assert not viewer.searches[0].import_run.can_retry


async def test_not_found_ids_of_a_search_run_here(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _run_here(
            session_factory, pid, events={"1": "inserted", "2": "not_found", "3": "not_found"}
        )

        row = await _only(session_factory, pid)

        assert (row.imported, row.not_found_count, sorted(row.not_found)) == (1, 2, ["2", "3"])


async def test_the_latest_run_is_the_one_read(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        here = await _run_here(session_factory, pid, status="failed", events={"1": "inserted"})
        async with _writing(session_factory) as session:
            again = await add_run(session, pid, "pubmed", search=here.search_id)
            await add_event(session, again, None, "inserted", pmid="2")

        row = await _only(session_factory, pid)

        assert row.import_run is not None
        assert (row.import_run.sync_run_id, row.import_run.done) == (again, 2)
        assert row.import_run.can_retry and row.imported == 2


async def test_a_withdrawn_search_is_not_tried_again(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        here = await _run_here(session_factory, pid, status="failed")
        async with _writing(session_factory) as session:
            await withdraw_search(session, here.search_id)

        row = await _only(session_factory, pid)

        assert row.import_run is not None and not row.import_run.can_retry


# ---- the strategy a run used


async def test_a_run_of_an_earlier_strategy_is_told(session_factory: Factory) -> None:
    raw = blocks("sepsis")

    async with throwaway_project(session_factory) as pid:
        version = await saved_strategy(session_factory, pid, SEED.primary_profile, raw)
        here = await _run_here(session_factory, pid)
        async with _writing(session_factory) as session:
            pasted = await add_search(session, pid, "embase")
            await session.execute(
                update(SearchRun)
                .where(SearchRun.id == here.search_id)
                .values(
                    query_text=render_query(document(raw)),
                    strategy_snapshot={"row_version": version, "document": raw},
                )
            )

        async def told_after(change: dict[str, Any] | None = None) -> str | None:
            nonlocal version
            if change is not None:
                async with session_factory() as session:
                    saved = await save_strategy(
                        session,
                        project_id=pid,
                        user_id=SEED.primary_profile,
                        row_version=version,
                        document=document(change),
                    )
                version = saved.row_version
            rows = {r.id: r for r in (await _list(session_factory, pid)).searches}
            assert rows[pasted].strategy is None
            return rows[here.search_id].strategy

        assert await told_after() == "current"
        article = [{"kind": "pmid", "value": "1"}]
        assert await told_after(blocks("sepsis", known_articles=article)) == "current"
        assert await told_after(blocks("sepsis", "septic shock")) == "earlier"
        assert await told_after(blocks()) == "earlier"


async def test_an_unreadable_strategy_does_not_close_the_list(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        version = await saved_strategy(session_factory, pid, SEED.primary_profile, blocks("sepsis"))
        here = await _run_here(session_factory, pid)
        async with _writing(session_factory) as session:
            user = await add_member(session, pid, "reviewer")
            await session.execute(
                update(SearchRun)
                .where(SearchRun.id == here.search_id)
                .values(strategy_snapshot={"row_version": version, "document": {"version": 2}})
            )
            await session.execute(
                update(SearchStrategy)
                .where(SearchStrategy.project_id == pid)
                .values(document={"version": 2})
            )

        response = await _get(session_factory, pid, user)

        assert response.status_code == 200, response.text
        [row] = response.json()["data"]["searches"]
        assert row["strategy"] is None


# ---- cost


async def _statements(factory: Factory, project_id: UUID) -> list[str]:
    ran: list[str] = []

    def keep(_conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        ran.append(statement)

    async with factory() as session:
        engine = session.get_bind()
        event.listen(engine, "before_cursor_execute", keep)
        try:
            await list_searches(
                session,
                project_id=project_id,
                user_id=SEED.primary_profile,
                can_review=True,
                is_manager=True,
            )
        finally:
            event.remove(engine, "before_cursor_execute", keep)
    return ran


async def test_the_list_makes_a_fixed_number_of_statements(session_factory: Factory) -> None:
    async def of(count: int) -> list[str]:
        async with throwaway_project(session_factory) as pid:
            raw = blocks("sepsis")
            version = await saved_strategy(session_factory, pid, SEED.primary_profile, raw)
            for _ in range(count):
                await _run_here(session_factory, pid, events={"1": "inserted"})
            async with _writing(session_factory) as session:
                await session.execute(
                    update(SearchRun)
                    .where(SearchRun.project_id == pid)
                    .values(strategy_snapshot={"row_version": version, "document": raw})
                )
            rows = (await _list(session_factory, pid)).searches
            assert [row.strategy for row in rows] == ["earlier"] * count
            return await _statements(session_factory, pid)

    one, many = await of(1), await of(30)

    assert len(one) == len(many)
    # ``corrections`` is read for its last date only.
    loaded = re.compile(
        r"search_runs\.(?:found_ids|strategy_snapshot(?! IS NOT NULL)|corrections(?!\[))"
    )
    assert not [s for s in many if loaded.search(s)]


async def test_ids_are_counted_only_for_a_search_run_here(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        here = await _run_here(session_factory, pid, events={"1": "inserted", "2": "failed"})
        async with _writing(session_factory) as session:
            pasted = await add_search(session, pid, "pubmed")
            run = await add_run(session, pid, "pubmed", search=pasted)
            await add_event(session, run, None, "inserted", rid="9", pmid="9")

        async with session_factory() as session:
            counts = (await session.execute(_OUTSTANDING, {"project_id": pid})).tuples().all()

        assert counts == [(here.search_id, 3, 2)]


# ---- who sees what


@dataclass
class _Members:
    creator: UUID
    other: UUID
    viewer: UUID
    #: Made searches as a reviewer and is a viewer now.
    demoted: UUID


async def _members(factory: Factory, project_id: UUID) -> _Members:
    async with _writing(factory) as session:
        return _Members(
            creator=await add_member(session, project_id, "reviewer"),
            other=await add_member(session, project_id, "reviewer"),
            viewer=await add_member(session, project_id, "viewer"),
            demoted=await add_member(session, project_id, "viewer"),
        )


async def _made_by(factory: Factory, search_id: UUID, user_id: UUID) -> None:
    async with _writing(factory) as session:
        await session.execute(
            update(SearchRun).where(SearchRun.id == search_id).values(created_by=user_id)
        )


async def _get(
    factory: Factory,
    project_id: UUID,
    user_id: UUID,
    method: str = "GET",
    path: str = "",
    **kw: Any,
) -> Any:
    async def own_session() -> Any:
        async with factory() as session:
            yield session

    async with factory() as unused, client_as(str(user_id), unused) as client:
        app.dependency_overrides[get_db] = own_session
        try:
            return await client.request(
                method, f"/api/v1/projects/{project_id}/searches{path}", **kw
            )
        finally:
            app.dependency_overrides.clear()


async def test_the_list_reads_the_same_for_every_role(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        members = await _members(session_factory, pid)
        await _run_here(session_factory, pid, status="failed", events={"1": "not_found"})
        reads = {}
        for name, user in (
            ("manager", SEED.primary_profile),
            ("reviewer", members.other),
            ("viewer", members.viewer),
        ):
            response = await _get(session_factory, pid, user)
            assert response.status_code == 200, response.text
            reads[name] = response.json()["data"]

        flags = {}
        for name, data in reads.items():
            [row] = data["searches"]
            flags[name] = (
                data.pop("can_review"),
                row.pop("can_change"),
                row["import_run"].pop("can_retry"),
            )
        assert flags == {
            "manager": (True, True, True),
            "reviewer": (True, False, True),
            "viewer": (False, False, False),
        }
        assert reads["manager"] == reads["reviewer"] == reads["viewer"]


async def test_who_may_change_a_search(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        members = await _members(session_factory, pid)
        async with _writing(session_factory) as session:
            own = await add_search(session, pid, "embase")
            gone = await add_search(session, pid, "scopus")
            demoted = await add_search(session, pid, "wos")
        await _made_by(session_factory, own, members.creator)
        await _made_by(session_factory, gone, members.creator)
        await _made_by(session_factory, demoted, members.demoted)
        async with _writing(session_factory) as session:
            await withdraw_search(session, gone)

        async def can_change(user: UUID) -> dict[UUID, bool]:
            response = await _get(session_factory, pid, user)
            return {UUID(r["id"]): r["can_change"] for r in response.json()["data"]["searches"]}

        assert (await can_change(members.creator))[own]
        assert (await can_change(SEED.primary_profile))[own]
        assert not (await can_change(members.other))[own]
        assert not (await can_change(members.demoted))[demoted]
        for user in (members.creator, SEED.primary_profile):
            assert not (await can_change(user))[gone]
        rows = (await _list(session_factory, pid)).searches
        [withdrawn] = [r for r in rows if r.id == gone]
        assert withdrawn.withdrawn_at is not None and withdrawn.withdrawn_by_name


async def test_a_viewer_may_do_nothing(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        members = await _members(session_factory, pid)
        here = await _run_here(session_factory, pid, status="failed")
        async with _writing(session_factory) as session:
            await add_search(session, pid, "embase")
            own = await add_search(session, pid, "scopus")
        await _made_by(session_factory, own, members.demoted)

        data = (await _get(session_factory, pid, members.demoted)).json()["data"]

        assert not data["can_review"]
        assert [r["can_change"] for r in data["searches"]] == [False] * 3
        assert [r["import_run"]["can_retry"] for r in data["searches"] if r["import_run"]] == [
            False
        ]
        log = {"source": "embase", "searched_on": "2026-03-01", "reported_count": 0}
        for method, path, body in (
            ("POST", "", log),
            ("POST", "/pubmed", {"query_text": "asthma"}),
            ("POST", f"/{here.search_id}/import", None),
            ("PATCH", f"/{own}", {"platform": "Ovid"}),
            ("POST", f"/{own}/withdraw", None),
        ):
            response = await _get(session_factory, pid, members.demoted, method, path, json=body)
            assert response.status_code == 403, f"{method} {path}: {response.text}"


async def test_a_reviewer_logs_and_an_outsider_sees_nothing(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid, throwaway_project(session_factory) as far:
        members = await _members(session_factory, pid)
        async with _writing(session_factory) as session:
            await add_search(session, far, "embase")
        log = {"source": "embase", "searched_on": "2026-03-01", "reported_count": 0}

        made = await _get(session_factory, pid, members.other, "POST", json=log)

        assert made.status_code == 201, made.text
        [row] = (await _get(session_factory, pid, members.other)).json()["data"]["searches"]
        assert row["id"] == made.json()["data"]["id"]
        for method, kw in (("GET", {}), ("POST", {"json": log})):
            outsider = await _get(session_factory, pid, SEED.outsider_profile, method, **kw)
            missing = await _get(session_factory, uuid4(), members.other, method, **kw)
            assert (outsider.status_code, missing.status_code) == (404, 404), outsider.text


# ---- a register search


_STUDIES = ("NCT00000001", "NCT00000002", "NCT00000003")


def _detail(*concepts: tuple[str, str], left_out: tuple[str, ...] = ()) -> dict[str, Any]:
    return {
        "api_version": "2.0.5",
        "data_timestamp": "2026-12-22T10:00:05",
        "synonyms_added": True,
        "concepts": [{"id": concept, "name": name} for concept, name in concepts],
        "left_out": list(left_out),
        "as_phrase": [],
    }


async def _register_run(
    factory: Factory,
    project_id: UUID,
    *,
    events: dict[str, tuple[str, str]] | None = None,
    query: str = '("heart failure")',
    detail: dict[str, Any] | None = None,
    snapshot: dict[str, Any] | None = None,
) -> UUID:
    """A completed register run over ``_STUDIES``; ``events`` is ``{nct: (status, record id)}``."""
    async with _writing(factory) as session:
        sid = await add_search(session, project_id, "clinicaltrials")
        await session.execute(
            update(SearchRun)
            .where(SearchRun.id == sid)
            .values(
                query_origin="run_here",
                query_text=query,
                found_ids=list(_STUDIES),
                reported_count=len(_STUDIES),
                source_detail=detail or _detail(("c1", "Population")),
                strategy_snapshot=snapshot,
            )
        )
        run = await add_run(session, project_id, "clinicaltrials", search=sid)
        for nct, (status, record_id) in (events or {}).items():
            await add_event(session, run, None, status, record_id, nct=nct)
    return sid


async def test_a_register_row_shows_progress_and_what_did_not_come(
    session_factory: Factory,
) -> None:
    one, two, three = _STUDIES
    async with throwaway_project(session_factory) as pid:
        await _register_run(
            session_factory,
            pid,
            events={
                one: ("inserted", one),
                two: ("unchanged", f"{two}#2"),
                three: ("not_found", three),
            },
        )

        row = await _only(session_factory, pid)

        assert row.import_run is not None
        assert (row.import_run.done, row.import_run.total) == (3, 3)
        assert not row.import_run.can_retry
        assert (row.imported, row.not_found_count, row.not_found) == (2, 1, [three])


async def test_a_register_row_tells_its_concepts_and_version(session_factory: Factory) -> None:
    detail = _detail(("c1", "Heart failure"), ("c2", "Readmission"), left_out=("readmi*",))
    async with throwaway_project(session_factory) as pid:
        await _register_run(session_factory, pid, detail=detail)
        await _run_here(session_factory, pid)

        rows = {r.source: r for r in (await _list(session_factory, pid)).searches}

        register = rows["clinicaltrials"].register_run
        assert register is not None
        assert register.model_dump() == {
            "concepts": ["Heart failure", "Readmission"],
            "left_out": ["readmi*"],
            "api_version": "2.0.5",
            "data_timestamp": "2026-12-22T10:00:05",
        }
        assert rows["pubmed"].register_run is None


async def test_a_ris_row_without_a_pmid_is_still_not_listed_as_not_found(
    session_factory: Factory,
) -> None:
    search = ImportSearch.model_validate({"source": "clinicaltrials", "searched_on": _DAY})
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [ris_record("A study")], search=search)

        row = await _only(session_factory, pid)

        assert (row.imported, row.not_found_count, row.not_found) == (1, 0, [])
        assert (row.register_run, row.import_run) == (None, None)


def _two_concepts(*first: str, second: str | None = "readmission") -> dict[str, Any]:
    concepts = [
        {"id": cid, "name": cid, "terms": [{"kind": "word", "text": term} for term in terms]}
        for cid, terms in (("c1", first), ("c2", (second,) if second else ()))
        if terms
    ]
    return blocks(concepts=concepts)


async def test_a_register_row_says_when_the_strategy_changed(session_factory: Factory) -> None:
    """Only the picked concept, ``c1``, decides; a refused expression is an earlier one."""
    raw = _two_concepts("sepsis")

    async with throwaway_project(session_factory) as pid:
        version = await saved_strategy(session_factory, pid, SEED.primary_profile, raw)
        await _register_run(
            session_factory,
            pid,
            query=render_expression(document(raw), ["c1"]).text,
            snapshot={"row_version": version, "document": raw},
        )

        async def told_after(change: dict[str, Any] | None = None) -> str | None:
            nonlocal version
            if change is not None:
                async with session_factory() as session:
                    saved = await save_strategy(
                        session,
                        project_id=pid,
                        user_id=SEED.primary_profile,
                        row_version=version,
                        document=document(change),
                    )
                version = saved.row_version
            return (await _only(session_factory, pid)).strategy

        assert await told_after() == "current"
        assert await told_after(_two_concepts("sepsis", second="mortality")) == "current"
        assert await told_after(_two_concepts("septic shock")) == "earlier"
        assert await told_after(_two_concepts()) == "earlier"
        assert await told_after(text_mode("sepsis[tiab]")) == "earlier"
