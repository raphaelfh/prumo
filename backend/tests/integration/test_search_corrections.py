"""Correct and withdraw a search: who may, what changes, and what the history keeps.

The service is driven in sessions of its own; the order of the answers is read over HTTP.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncEvent
from app.models.search_run import SearchRun
from app.schemas.search_run import ImportSearch, SearchCorrection, SearchRunRead
from app.services.article_delete_service import delete_project_articles
from app.services.search.corrections import MAX_CORRECTIONS, correct_search, withdraw_search
from app.services.search.identified import identified_by_source
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    SHA,
    Factory,
    count_rows,
    embase_record,
    import_file,
    record_ids_of,
    ris_batch,
    send_batch,
)
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_events import add_event, add_run, add_search
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

client_as_manager = engine_setup.client_as_manager

_URL = "/api/v1/projects/{pid}/searches/{sid}"
_ROUTES = ("correct", "withdraw")


async def _new_search(factory: Factory, project_id: UUID, **fields: Any) -> UUID:
    """A search of the primary profile, ``embase`` unless said otherwise."""
    source = fields.pop("source", "embase")
    async with factory() as session:
        search_id = await add_search(session, project_id, source, label=fields.pop("label", None))
        if fields:
            await session.execute(
                update(SearchRun).where(SearchRun.id == search_id).values(**fields)
            )
        await session.commit()
    return search_id


async def _correct(
    factory: Factory, project_id: UUID, search_id: UUID, **body: Any
) -> SearchRunRead:
    async with factory() as session:
        return await correct_search(
            session,
            project_id=project_id,
            search_run_id=search_id,
            user_id=SEED.primary_profile,
            is_manager=True,
            body=SearchCorrection.model_validate(body),
        )


async def _withdraw(
    factory: Factory, project_id: UUID, search_id: UUID, user_id: UUID = SEED.primary_profile
) -> SearchRunRead:
    async with factory() as session:
        return await withdraw_search(
            session,
            project_id=project_id,
            search_run_id=search_id,
            user_id=user_id,
            is_manager=True,
        )


async def _row(factory: Factory, search_id: UUID) -> SearchRun:
    async with factory() as session:
        return (
            await session.execute(select(SearchRun).where(SearchRun.id == search_id))
        ).scalar_one()


async def _counts(factory: Factory, project_id: UUID) -> dict[str, int]:
    async with factory() as session:
        rows = await identified_by_source(session, project_id)
    return {row.source if row.label is None else row.label: row.count for row in rows}


async def _records(factory: Factory, project_id: UUID, search_id: UUID) -> None:
    """One record that an import of the search brought, its article deleted since."""
    async with factory() as session:
        run = await add_run(session, project_id, "ris", search=search_id)
        await add_event(session, run, None, "inserted")
        await session.commit()


def _old(search: SearchRunRead | SearchRun) -> dict[str, Any]:
    entries = [e if isinstance(e, dict) else e.model_dump() for e in search.corrections]
    return {e["field"]: e["old"] for e in entries}


async def test_two_corrections_at_once_keep_both_entries(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, platform="Ovid", limits_note="2020 on")

        await asyncio.gather(
            _correct(session_factory, pid, sid, platform="Embase.com"),
            _correct(session_factory, pid, sid, limits_note="English only"),
        )

        row = await _row(session_factory, sid)
        assert (row.platform, row.limits_note) == ("Embase.com", "English only")
        assert len(row.corrections) == 2
        assert _old(row) == {"platform": "Ovid", "limits_note": "2020 on"}


async def test_a_correction_and_a_withdrawal_at_once(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)

        corrected, withdrawn = await asyncio.gather(
            _correct(session_factory, pid, sid, platform="Ovid"),
            _withdraw(session_factory, pid, sid),
            return_exceptions=True,
        )

        assert isinstance(withdrawn, SearchRunRead)
        row = await _row(session_factory, sid)
        assert row.withdrawn_at is not None
        if isinstance(corrected, SearchRunRead):
            assert (row.platform, _old(row)) == ("Ovid", {"platform": None})
        else:
            assert isinstance(corrected, ValidationError)
            assert (row.platform, row.corrections) == (None, [])


# ---- who may, and in which order the answers come


@pytest_asyncio.fixture
async def members(db_session: AsyncSession) -> AsyncGenerator[dict[str, str], None]:
    """A creator who is only a reviewer, another reviewer and a viewer of the seed project."""
    ids = {
        role: str(await add_member(db_session, SEED.primary_project, member_role))
        for role, member_role in (
            ("creator", "reviewer"),
            ("other reviewer", "reviewer"),
            ("viewer", "viewer"),
        )
    }
    ids["manager"] = str(SEED.primary_profile)
    ids["non-member"] = str(SEED.outsider_profile)
    yield ids
    app.dependency_overrides.clear()


async def _call(client: AsyncClient, route: str, project_id: UUID, search_id: UUID) -> Response:
    url = _URL.format(pid=project_id, sid=search_id)
    if route == "correct":
        return await client.patch(url, json={"platform": "Ovid"})
    return await client.post(f"{url}/withdraw")


async def _search_of(db: AsyncSession, creator: str) -> UUID:
    search_id = await add_search(db, SEED.primary_project, "embase")
    await db.execute(
        update(SearchRun).where(SearchRun.id == search_id).values(created_by=UUID(creator))
    )
    return search_id


@pytest.mark.parametrize("route", _ROUTES)
@pytest.mark.parametrize(
    ("role", "status"),
    [
        ("creator", 200),
        ("manager", 200),
        ("other reviewer", 403),
        ("viewer", 403),
        ("non-member", 404),
    ],
)
async def test_who_may(
    db_session: AsyncSession, members: dict[str, str], role: str, status: int, route: str
) -> None:
    # The manager did not make this search.
    search_id = await _search_of(db_session, members["creator"])

    async with engine_setup.client_as(members[role], db_session) as client:
        response = await _call(client, route, SEED.primary_project, search_id)

    assert response.status_code == status, response.text
    if status != 200:
        row = await db_session.get(SearchRun, search_id, populate_existing=True)
        assert row is not None and (row.platform, row.withdrawn_at) == (None, None)


@pytest.mark.parametrize("route", _ROUTES)
async def test_the_order_of_the_answers(
    db_session: AsyncSession, members: dict[str, str], route: str
) -> None:
    foreign_project = await make_project(db_session)
    foreign = await add_search(db_session, foreign_project, "embase")
    own = SEED.primary_project

    async def answer(role: str, search_id: UUID, project_id: UUID = own) -> Response:
        async with engine_setup.client_as(members[role], db_session) as client:
            return await _call(client, route, project_id, search_id)

    for role in ("other reviewer", "manager"):
        missing = await answer(role, uuid4())
        other = await answer(role, foreign)
        assert (missing.status_code, other.status_code) == (404, 404), missing.text
        assert missing.json()["error"] == other.json()["error"]
    for search_id in (uuid4(), foreign):
        assert (await answer("viewer", search_id)).status_code == 403
    outsider = await answer("non-member", foreign)
    no_project = await answer("manager", foreign, uuid4())
    assert (outsider.status_code, no_project.status_code) == (404, 404)
    assert outsider.json()["error"] == no_project.json()["error"]


@pytest.mark.parametrize(
    "field",
    ["corrections", "withdrawn_at", "withdrawn_by", "created_by", "query_origin", "project_id"],
)
async def test_forged_fields_are_refused(
    db_session: AsyncSession, client_as_manager: AsyncClient, field: str
) -> None:
    search_id = await add_search(db_session, SEED.primary_project, "embase")

    response = await client_as_manager.patch(
        _URL.format(pid=SEED.primary_project, sid=search_id),
        json={"platform": "Ovid", field: None},
    )

    assert response.status_code == 422, response.text


# ---- what changes


async def test_a_corrected_source_moves_the_group(session_factory: Factory) -> None:
    records = [embase_record(f"L{n}", f"Study {n}") for n in range(3)]
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(
            session_factory,
            pid,
            records,
            search=ImportSearch(source="embase", searched_on=date(2026, 3, 1)),
        )
        assert first.search is not None
        assert await _counts(session_factory, pid) == {"embase": 3}
        await import_file(
            session_factory,
            pid,
            [embase_record("L1", "Another study")],
            sha=OTHER_SHA,
            search=ImportSearch(source="scopus", searched_on=date(2026, 3, 1)),
        )

        read = await _correct(session_factory, pid, first.search.id, source="scopus")

        assert (read.source, read.kind) == ("scopus", "database")
        assert _old(read) == {"source": "embase"}
        assert await record_ids_of(session_factory, pid, first.sync_run_id) == ["L0", "L1#2", "L2"]
        assert await _counts(session_factory, pid) == {"scopus": 4}


async def test_a_renamed_label_moves_the_group(session_factory: Factory) -> None:
    """Both files number their own records from 1."""
    async with throwaway_project(session_factory) as pid:
        runs = []
        for sha, label in ((SHA, "CINAHL"), (OTHER_SHA, "OpenGrey")):
            search = ImportSearch(
                source="other", source_label=label, kind="database", searched_on=date(2026, 3, 1)
            )
            runs += await import_file(
                session_factory, pid, [embase_record("L1", label)], sha=sha, search=search
            )
        assert runs[0].search is not None

        read = await _correct(session_factory, pid, runs[0].search.id, source_label="OpenGrey")

        assert _old(read) == {"source_label": "CINAHL"}
        ids = [await record_ids_of(session_factory, pid, run.sync_run_id) for run in runs]
        assert ids == [["L1#2"], ["L1"]]
        assert await _counts(session_factory, pid) == {"OpenGrey": 2}


@pytest.mark.parametrize(("source", "to"), [("pubmed", "embase"), ("embase", "pubmed")])
async def test_pubmed_is_not_corrected_once_there_are_records(
    session_factory: Factory, source: Any, to: str
) -> None:
    """PubMed numbers a record by its PMID, every other source by its own number."""
    async with throwaway_project(session_factory) as pid:
        empty = await _new_search(session_factory, pid, source=source)
        assert (await _correct(session_factory, pid, empty, source=to)).source == to

        [answer] = await import_file(
            session_factory,
            pid,
            [embase_record("L1", pmid="11")],
            search=ImportSearch(source=source, searched_on=date(2026, 3, 1)),
        )
        assert answer.search is not None

        with pytest.raises(ValidationError) as refused:
            await _correct(session_factory, pid, answer.search.id, source=to, platform="Ovid")

        assert refused.value.status_code == 422
        assert refused.value.message == (
            "Withdraw this search and import the file again under the right source"
        )
        row = await _row(session_factory, answer.search.id)
        assert (row.source, row.platform, row.corrections) == (source, None, [])
        assert await _counts(session_factory, pid) == {source: 1}
        # Any other field is still corrected.
        await _correct(session_factory, pid, answer.search.id, source=source, platform="Ovid")


async def test_the_history_is_bounded(session_factory: Factory) -> None:
    entry = {
        "at": "2026-03-01T00:00:00+00:00",
        "by": str(SEED.primary_profile),
        "field": "platform",
        "old": None,
    }
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, corrections=[entry] * (MAX_CORRECTIONS - 1))

        with pytest.raises(ValidationError):
            await _correct(session_factory, pid, sid, platform="Ovid", limits_note="2020 on")
        await _correct(session_factory, pid, sid, platform="Ovid")
        with pytest.raises(ValidationError):
            await _correct(session_factory, pid, sid, platform="Embase.com")

        row = await _row(session_factory, sid)
        assert (row.platform, len(row.corrections)) == ("Ovid", MAX_CORRECTIONS)
        assert (await _withdraw(session_factory, pid, sid)).withdrawn_at is not None


async def _waits_for(factory: Factory, holder: int, task: asyncio.Task[Any]) -> bool:
    """Whether the task comes to wait for a lock of the backend ``holder``, or ends first."""
    async with factory() as session:
        while not task.done():
            waiting = await session.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity"
                    " WHERE datname = current_database() AND :pid = ANY(pg_blocking_pids(pid))"
                ),
                {"pid": holder},
            )
            await session.rollback()
            if waiting:
                return True
            await asyncio.sleep(0.02)
    return False


@pytest.mark.parametrize("writer", ["correction", "file"])
async def test_renamed_ids_and_a_deletion_do_not_deadlock(
    session_factory: Factory, writer: str
) -> None:
    """Who renames ids takes the articles first, as the deletion does, and only then events."""
    records = [embase_record(f"L{n}", f"Study {n}") for n in range(3)]
    taken = [embase_record(f"L{n}", f"Other {n}") for n in range(3)]
    scopus = ImportSearch(source="scopus", searched_on=date(2026, 3, 1))
    embase = ImportSearch(source="embase", searched_on=date(2026, 3, 1))
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, taken, sha=OTHER_SHA, search=scopus)
        first = embase if writer == "correction" else None
        [old] = await import_file(session_factory, pid, records, search=first)
        async with session_factory() as deletion:
            holder = await deletion.scalar(text("SELECT pg_backend_pid()"))
            assert holder is not None
            ids = list(
                await deletion.scalars(
                    select(Article.id)
                    .join(ArticleSyncEvent, ArticleSyncEvent.article_id == Article.id)
                    .where(ArticleSyncEvent.sync_run_id == old.sync_run_id)
                    .order_by(Article.id)
                    .with_for_update(of=Article)
                )
            )
            assert len(ids) == 3
            work: Any
            if writer == "correction":
                assert old.search is not None
                work = _correct(session_factory, pid, old.search.id, source="scopus")
            else:
                work = import_file(session_factory, pid, records, search=scopus)
            task = asyncio.create_task(work)
            waited = await _waits_for(session_factory, holder, task)
            await delete_project_articles(deletion, project_id=pid, article_ids=ids)
            await deletion.commit()
        await task

        assert waited
        left = 3 if writer == "correction" else 6
        assert await count_rows(session_factory, Article, pid) == left
        assert await _counts(session_factory, pid) == {"scopus": left}


async def test_the_kind_follows_the_source(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)

        register = await _correct(session_factory, pid, sid, source="ictrp")
        other = await _correct(
            session_factory,
            pid,
            sid,
            source="other",
            source_label="OpenGrey",
            kind="database",
        )
        renamed = await _correct(session_factory, pid, sid, source_label="CINAHL")
        back = await _correct(session_factory, pid, sid, source="central")

        assert (register.kind, other.kind, other.source_label) == (
            "register",
            "database",
            "OpenGrey",
        )
        assert (renamed.source, renamed.source_label) == ("other", "CINAHL")
        assert (back.kind, back.source_label) == ("database", None)
        assert [(e.field, e.old) for e in back.corrections][-2:] == [
            ("source", "other"),
            ("source_label", "CINAHL"),
        ]


@pytest.mark.parametrize(
    ("stored", "body"),
    [
        ({}, {"source_label": "CINAHL"}),
        ({}, {"kind": "database"}),
        ({}, {"source": "other"}),
        ({}, {"source": "other", "source_label": "CINAHL"}),
        ({}, {"source": "other", "kind": "database"}),
        ({"source": "other", "label": "CINAHL"}, {"source_label": None}),
        ({"source": "other", "label": "CINAHL"}, {"kind": None}),
        ({"query_origin": "run_here", "query_text": "asthma"}, {"platform": "Ovid"}),
    ],
)
async def test_what_cannot_be_corrected(
    session_factory: Factory, stored: dict[str, Any], body: dict[str, Any]
) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, **dict(stored))

        with pytest.raises(ValidationError):
            await _correct(session_factory, pid, sid, **body)

        assert (await _row(session_factory, sid)).corrections == []


async def test_a_withdrawn_search_is_not_corrected(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)
        await _withdraw(session_factory, pid, sid)

        with pytest.raises(ValidationError):
            await _correct(session_factory, pid, sid, platform="Ovid")


async def test_a_search_run_here_can_be_withdrawn(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(
            session_factory, pid, source="pubmed", query_origin="run_here", query_text="asthma"
        )

        read = await _withdraw(session_factory, pid, sid)

        assert read.withdrawn_at is not None and read.withdrawn_by == SEED.primary_profile


async def test_correcting_the_query(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)

        text = await _correct(session_factory, pid, sid, query_text=" asthma\n")
        none = await _correct(session_factory, pid, sid, query_text=None)

        assert (text.query_text, text.query_origin) == (" asthma\n", "pasted")
        assert (none.query_text, none.query_origin) == (None, "not_recorded")
        assert [(e.field, e.old) for e in none.corrections] == [
            ("query_text", None),
            ("query_text", " asthma\n"),
        ]


async def test_every_field_keeps_its_old_value(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, reported_count=7)
        await _records(session_factory, pid, sid)

        read = await _correct(
            session_factory, pid, sid, searched_on="2026-02-01", reported_count=None
        )

        assert (read.searched_on, read.reported_count) == (date(2026, 2, 1), None)
        assert _old(read) == {"searched_on": "2026-01-02", "reported_count": 7}
        assert {e.by for e in read.corrections} == {SEED.primary_profile}


_NO_RECORDS = (
    "This search has no records. Its count must be 0, or withdraw it and log it again with"
    " a reason."
)
_HAS_REASON = "This search says why its records are not imported, so its count cannot be 0."


@pytest.mark.parametrize(
    ("stored", "to", "message"),
    [
        ({"reported_count": 0}, 37, _NO_RECORDS),
        ({"reported_count": 0}, None, _NO_RECORDS),
        ({"reported_count": 37, "not_imported_reason": "no export"}, 0, _HAS_REASON),
        ({"not_imported_reason": "no export"}, 0, _HAS_REASON),
    ],
)
async def test_a_count_that_breaks_the_rule_is_refused(
    session_factory: Factory, stored: dict[str, Any], to: int | None, message: str
) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, **dict(stored))

        with pytest.raises(ValidationError) as refused:
            await _correct(session_factory, pid, sid, reported_count=to, platform="Ovid")

        assert (refused.value.status_code, refused.value.message) == (422, message)
        assert refused.value.details == {"field": "reported_count"}
        row = await _row(session_factory, sid)
        assert (row.reported_count, row.platform, row.corrections) == (
            stored.get("reported_count"),
            None,
            [],
        )


@pytest.mark.parametrize("first", ["not_found", "failed"])
async def test_a_repeated_pmid_without_a_record_is_no_record(
    session_factory: Factory, first: str
) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, source="pubmed", reported_count=0)
        async with session_factory() as session:
            run = await add_run(session, pid, "pubmed", search=sid)
            for status in (first, "duplicate_in_request"):
                await add_event(session, run, None, status, rid="7", pmid="7")
            await session.commit()

        with pytest.raises(ValidationError) as refused:
            await _correct(session_factory, pid, sid, reported_count=37)

        assert refused.value.message == _NO_RECORDS


@pytest.mark.parametrize("to", [40, None])
async def test_a_count_beside_a_reason_is_corrected(
    session_factory: Factory, to: int | None
) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(
            session_factory, pid, reported_count=37, not_imported_reason="no export"
        )

        assert (await _correct(session_factory, pid, sid, reported_count=to)).reported_count == to


async def test_zero_results_is_corrected_once_a_file_brought_records(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, reported_count=0)
        await _records(session_factory, pid, sid)

        assert (await _correct(session_factory, pid, sid, reported_count=37)).reported_count == 37


async def test_any_other_field_of_a_search_without_records(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)

        read = await _correct(session_factory, pid, sid, platform="Ovid", reported_count=None)

        assert (read.platform, _old(read)) == ("Ovid", {"platform": None})


async def test_an_equal_value_adds_no_entry(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid, query_origin="as_copied", query_text="asthma")

        read = await _correct(
            session_factory,
            pid,
            sid,
            source="embase",
            searched_on="2026-01-02",
            query_text="asthma",
            platform=None,
        )

        assert (read.corrections, read.query_origin) == ([], "as_copied")


async def test_withdraw_twice_keeps_the_first(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        sid = await _new_search(session_factory, pid)
        async with session_factory() as session:
            second_user = await add_member(session, pid, "manager")
            await session.commit()

        first = await _withdraw(session_factory, pid, sid)
        again = await _withdraw(session_factory, pid, sid, second_user)

        assert (again.withdrawn_at, again.withdrawn_by) == (
            first.withdrawn_at,
            SEED.primary_profile,
        )


async def test_a_withdrawn_search_does_not_stop_its_import(session_factory: Factory) -> None:
    records = [embase_record(f"L{n}", f"Study {n}") for n in range(4)]
    search = ImportSearch(source="embase", searched_on=date(2026, 3, 1))
    async with throwaway_project(session_factory) as pid:
        first = await send_batch(
            session_factory, pid, ris_batch(records[:2], total=4, search=search)
        )
        assert first.search is not None
        await _withdraw(session_factory, pid, first.search.id)

        second = await send_batch(
            session_factory, pid, ris_batch(records[2:], first=2, run_id=first.sync_run_id)
        )

        assert second.created == 2
        assert await count_rows(session_factory, Article, pid) == 4
        assert await _counts(session_factory, pid) == {"ris": 4}
