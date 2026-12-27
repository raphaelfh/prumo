"""A ClinicalTrials.gov search in the list of a project's searches. No test reaches the register."""

from __future__ import annotations

from datetime import date
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import update

from app.models.search_run import SearchRun
from app.schemas.search_run import ImportSearch
from app.services.search.render.clinicaltrials import render_expression
from app.services.search.render.pubmed import render_query
from app.services.search.strategy import save_strategy
from tests.integration.conftest import SEED
from tests.integration.helpers.protocol_search import commit_frozen, commit_to_protocol
from tests.integration.helpers.ris_import import (
    Factory,
    import_file,
    ris_record,
)
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
)
from tests.integration.helpers.search_listing import (
    list_of,
    only_search,
    run_here,
    writing,
)
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import saved_strategy
from tests.integration.helpers.shared_fixtures import throwaway_project

_DAY = date(2026, 3, 1)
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
    async with writing(factory) as session:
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

        row = await only_search(session_factory, pid)

        assert row.import_run is not None
        assert (row.import_run.done, row.import_run.total) == (3, 3)
        assert not row.import_run.can_retry
        assert (row.imported, row.not_found_count, row.not_found) == (2, 1, [three])


async def test_a_register_row_tells_its_concepts_and_version(session_factory: Factory) -> None:
    detail = _detail(("c1", "Heart failure"), ("c2", "Readmission"), left_out=("readmi*",))
    async with throwaway_project(session_factory) as pid:
        await _register_run(session_factory, pid, detail=detail)
        await run_here(session_factory, pid)

        rows = {r.source: r for r in (await list_of(session_factory, pid)).searches}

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

        row = await only_search(session_factory, pid)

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
            return (await only_search(session_factory, pid)).strategy

        assert await told_after() == "current"
        assert await told_after(_two_concepts("sepsis", second="mortality")) == "current"
        assert await told_after(_two_concepts("septic shock")) == "earlier"
        assert await told_after(_two_concepts()) == "earlier"
        assert await told_after(text_mode("sepsis[tiab]")) == "earlier"


async def test_a_register_row_is_compared_with_the_protocols_document(
    session_factory: Factory,
) -> None:
    raw = _two_concepts("sepsis")

    async with throwaway_project(session_factory) as pid:
        version = await saved_strategy(session_factory, pid, SEED.primary_profile, raw)
        await commit_to_protocol(session_factory, pid, SEED.primary_profile, version)
        await _register_run(
            session_factory,
            pid,
            query=render_expression(document(raw), ["c1"]).text,
            snapshot={"row_version": version, "document": raw},
        )
        async with session_factory() as session:
            await save_strategy(
                session,
                project_id=pid,
                user_id=SEED.primary_profile,
                row_version=version,
                document=document(_two_concepts("septic shock")),
            )

        listed = await list_of(session_factory, pid)

        assert listed.compared_with == "protocol"
        assert [row.strategy for row in listed.searches] == ["current"]

        # A newer prumo saved the same query with a document this code cannot read.
        await commit_frozen(
            session_factory,
            pid,
            {"version": 99},
            version,
            render_query(document(raw)),
            saver=SEED.primary_profile,
        )
        listed = await list_of(session_factory, pid)

        assert listed.compared_with == "protocol"
        assert [row.strategy for row in listed.searches] == [None]


@pytest.mark.parametrize("source", ["pubmed", "clinicaltrials"])
async def test_records_that_could_not_be_read_are_told_apart(
    session_factory: Factory, source: str
) -> None:
    """Asking again brings the same record: it is offered only for what may still come."""
    one, two, three = _STUDIES
    asked = "pmid" if source == "pubmed" else "nct"
    async with throwaway_project(session_factory) as pid:
        async with writing(session_factory) as session:
            sid = await add_search(session, pid, source)
            await session.execute(
                update(SearchRun)
                .where(SearchRun.id == sid)
                .values(query_origin="run_here", query_text="x", found_ids=list(_STUDIES))
            )

        async def told_after(**events: tuple[str, str | None]) -> tuple[int, list[str], int, bool]:
            async with writing(session_factory) as session:
                run = await add_run(session, pid, source, search=sid)
                for nct, (status, code) in events.items():
                    await add_event(
                        session, run, None, status, nct, error_code=code, **{asked: nct}
                    )
            row = await only_search(session_factory, pid)
            assert row.import_run is not None
            return (
                row.unreadable_count,
                row.unreadable,
                row.import_run.done,
                row.import_run.can_retry,
            )

        unread, down = ("failed", "PARSE_ERROR"), ("failed", "REGISTER_UNAVAILABLE")
        first = await told_after(**{one: ("inserted", None), two: unread, three: down})
        assert first == (1, [two], 1, True)
        # The second run asks for both again.
        second = await told_after(**{two: down, three: ("not_found", None)})
        assert second == (1, [two], 2, False)
        # The source mended the record: it is no longer among them.
        assert await told_after(**{two: ("inserted", None)}) == (0, [], 3, False)


async def test_only_the_first_200_unreadable_ids_are_listed(session_factory: Factory) -> None:
    ids = tuple(f"{n:03}" for n in range(201))
    async with throwaway_project(session_factory) as pid:
        here = await run_here(session_factory, pid, ids=ids)
        async with writing(session_factory) as session:
            for pmid in ids:
                await add_event(
                    session, here.run_id, None, "failed", pmid, pmid, error_code="PARSE_ERROR"
                )

        row = await only_search(session_factory, pid)

        assert (row.unreadable_count, row.unreadable) == (201, list(ids[:200]))
