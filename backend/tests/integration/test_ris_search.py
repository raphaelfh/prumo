"""A RIS file names its search: what the figures, the runs and the articles are after it.

Every import is driven at the service in a session of its own; the figures are read with
the one counting rule, ``identified_by_source``.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, event, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.article_import import RisArticleRecord, RisImportRequest
from app.schemas.search_run import ImportSearch, RisFileSeen, SearchRunRef
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.prisma_service import prisma_counts
from app.services.search.identified import identified_by_source, named_sources
from app.services.search.runs import seen_file
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    SHA,
    Factory,
    bvs_medline_record,
    count_rows,
    ebsco_medline_record,
    embase_record,
    forget_ids,
    import_file,
    record_ids_of,
    ris_batch,
    ris_record,
    run_sql,
    send_batch,
)
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    move_article,
)
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

client_as_manager = engine_setup.client_as_manager
client_as_outsider = engine_setup.client_as_outsider

#: Statements of a first batch with nothing new and of a later one with a new record, before
#: an import could name its search.
FIRST_BATCH, LATER_BATCH = 15, 14
SEEN_URL = "/api/v1/projects/{pid}/articles/import/ris/seen"


def _search(source: str = "embase", **fields: Any) -> ImportSearch:
    return ImportSearch.model_validate(
        {"source": source, "searched_on": date(2026, 3, 1), **fields}
    )


def _other(label: str) -> ImportSearch:
    return _search("other", source_label=label, kind="database")


async def _counts(factory: Factory, project_id: UUID) -> dict[str, int]:
    async with factory() as session:
        rows = await identified_by_source(session, project_id)
    return {row.source if row.label is None else row.label: row.count for row in rows}


async def _rows(factory: Factory, model: type, project_id: UUID) -> list[Any]:
    async with factory() as session:
        query = select(model).where(model.project_id == project_id).order_by(model.created_at)
        return list((await session.execute(query)).scalars())


async def _links(factory: Factory, project_id: UUID) -> list[UUID | None]:
    """The search of each run, oldest run first."""
    return [run.search_run_id for run in await _rows(factory, ArticleSyncRun, project_id)]


async def _withdraw(factory: Factory, search_id: UUID) -> None:
    async with factory() as session:
        await withdraw_search(session, search_id)
        await session.commit()


async def _seen(factory: Factory, project_id: UUID, sha: str = SHA) -> RisFileSeen:
    async with factory() as session:
        return await seen_file(session, project_id=project_id, sha256=sha)


def _plain(count: int) -> list[RisArticleRecord]:
    """Records with no PMID, DOI or URL."""
    return [ris_record(f"Study {n}") for n in range(count)]


EDITORIALS = [ris_record("Editorial"), ris_record("Editorial")]


async def test_an_old_body_counts_as_today(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        [answer] = await import_file(session_factory, pid, _plain(3))

        assert answer.search is None
        assert await count_rows(session_factory, SearchRun, pid) == 0
        assert await _counts(session_factory, pid) == {"ris": 3}


async def test_a_new_search_is_stored(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        answers = await import_file(
            session_factory, pid, _plain(3), size=2, search=_search(query_text="'asthma'/exp")
        )

        [row] = await _rows(session_factory, SearchRun, pid)
        assert (row.source, row.kind, row.source_label) == ("embase", "database", None)
        assert (row.searched_on, row.query_text) == (date(2026, 3, 1), "'asthma'/exp")
        assert (row.query_origin, row.created_by) == ("pasted", SEED.primary_profile)
        ref = SearchRunRef(
            id=row.id, source="embase", source_label=None, searched_on=date(2026, 3, 1)
        )
        assert [answer.search for answer in answers] == [ref, ref]
        assert await _counts(session_factory, pid) == {"embase": 3}


@pytest.mark.parametrize(
    ("search", "kind", "label"),
    [
        (_search("ictrp"), "register", None),
        (_search("clinicaltrials"), "register", None),
        (_search("other", source_label=" OpenGrey ", kind="register"), "register", "OpenGrey"),
    ],
)
async def test_the_kind_of_a_search(
    session_factory: Factory, search: ImportSearch, kind: str, label: str | None
) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(1), search=search)

        [row] = await _rows(session_factory, SearchRun, pid)
        assert (row.kind, row.source_label, row.query_origin) == (kind, label, "not_recorded")


@pytest.mark.parametrize("same_import", [True, False])
async def test_a_resent_first_batch_makes_one_search(
    session_factory: Factory, same_import: bool
) -> None:
    """Sent again after a lost answer, or the unfinished file picked again."""
    async with throwaway_project(session_factory) as pid:
        import_id = uuid4()
        [first] = await import_file(
            session_factory, pid, _plain(2), total=4, import_id=import_id, search=_search()
        )
        [again] = await import_file(
            session_factory,
            pid,
            _plain(2),
            total=4,
            import_id=import_id if same_import else uuid4(),
            search=_search(),
        )

        # Under a new import id the search was there before it.
        assert again == first.model_copy(update={"search_existed": not same_import})
        assert await count_rows(session_factory, SearchRun, pid) == 1


async def test_file_logged_after(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, EDITORIALS)
        assert await _counts(session_factory, pid) == {"ris": 2}

        [answer] = await import_file(session_factory, pid, EDITORIALS, search=_search("central"))

        assert await count_rows(session_factory, Article, pid) == 2
        assert await _counts(session_factory, pid) == {"central": 2}
        assert answer.search is not None
        assert await _links(session_factory, pid) == [answer.search.id] * 2


async def test_each_article_has_the_source_it_counts_under(session_factory: Factory) -> None:
    """None while its file has no source; an ``other`` one by the name it was given."""

    async def named() -> dict[tuple[str, str | None], int]:
        async with session_factory() as session:
            read = await named_sources(session, pid)
        return {(s.source, s.label): len(set(s.article_ids)) for s in read}

    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(3))
        assert await named() == {}

        await import_file(session_factory, pid, _plain(3), search=_other("PsycINFO"))
        await import_file(
            session_factory, pid, [embase_record("L1")], sha=OTHER_SHA, search=_search()
        )

        assert await named() == {("other", "PsycINFO"): 3, ("embase", None): 1}


async def test_the_sources_of_the_records_are_for_members(
    client_as_manager: AsyncClient, session_factory: Factory
) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(2), search=_search())
        answer = await client_as_manager.get(f"/api/v1/projects/{pid}/record-sources")

    assert answer.status_code == 200
    [source] = answer.json()["data"]["sources"]
    assert (source["source"], len(source["article_ids"])) == ("embase", 2)


async def test_the_sources_of_the_records_are_closed_to_an_outsider(
    client_as_outsider: AsyncClient, session_factory: Factory
) -> None:
    async with throwaway_project(session_factory) as pid:
        answer = await client_as_outsider.get(f"/api/v1/projects/{pid}/record-sources")

    assert answer.status_code == 403


async def test_an_unfinished_file_is_logged_as_it_goes_on(session_factory: Factory) -> None:
    records = [embase_record(f"L{n}", f"Study {n}") for n in range(4)]
    async with throwaway_project(session_factory) as pid:
        # L1 is another record of Embase, so the run's own L1 has to change.
        await import_file(
            session_factory, pid, [embase_record("L1", "Other")], sha=OTHER_SHA, search=_search()
        )
        [first] = await import_file(session_factory, pid, records[:2], total=4)
        answers = await import_file(session_factory, pid, records, size=2, search=_search())

        assert {a.sync_run_id for a in answers} == {first.sync_run_id}
        ids = await record_ids_of(session_factory, pid, first.sync_run_id)
        assert ids == ["L0", "L1#2", "L2", "L3"]
        assert await _counts(session_factory, pid) == {"embase": 5}


@pytest.mark.parametrize("record", [bvs_medline_record, ebsco_medline_record])
@pytest.mark.parametrize("size", [2, 500])
async def test_a_file_with_site_numbers_logged_as_pubmed(
    session_factory: Factory, record: Callable[[str, str], RisArticleRecord], size: int
) -> None:
    """Only PubMed puts the PMID before the site's number: the old run gets the PMIDs too."""
    records = [record(f"10{n}", f"Study {n}") for n in range(3)]
    async with throwaway_project(session_factory) as pid:
        [old] = await import_file(session_factory, pid, records)
        assert await _counts(session_factory, pid) == {"ris": 3}

        answers = await import_file(
            session_factory, pid, records, size=size, search=_search("pubmed")
        )

        assert sum(answer.created for answer in answers) == 0
        for run_id in (old.sync_run_id, answers[0].sync_run_id):
            assert await record_ids_of(session_factory, pid, run_id) == ["100", "101", "102"]
        assert await _counts(session_factory, pid) == {"pubmed": 3}


@pytest.mark.parametrize("size", [2, 500])
async def test_an_unfinished_file_with_site_numbers_goes_on_as_pubmed(
    session_factory: Factory, size: int
) -> None:
    records = [bvs_medline_record(f"10{n}", f"Study {n}") for n in range(4)]
    # Its last row is the article of the first under another number of the site.
    records.append(ebsco_medline_record("100", "Study 0"))
    async with throwaway_project(session_factory) as pid:
        # 101 is another record of PubMed here, so the run's second row needs a suffix.
        other = ris_record("Other", tags={"DP": ["EBSCOhost"], "DB": ["x"], "AN": ["1"]}, pmid="7")
        await import_file(session_factory, pid, [other], sha=OTHER_SHA, search=_search("pubmed"))
        await run_sql(
            session_factory,
            update(ArticleSyncEvent)
            .where(ArticleSyncEvent.project_id == pid)
            .values(source_record_id="101"),
        )
        [first] = await import_file(session_factory, pid, records[:3], total=5)

        answers = await import_file(
            session_factory, pid, records, size=size, search=_search("pubmed")
        )

        assert {a.sync_run_id for a in answers} == {first.sync_run_id}
        assert await record_ids_of(session_factory, pid, first.sync_run_id) == [
            "100",
            "101#2",
            "102",
            "103",
            "100",
        ]
        events = await _rows(session_factory, ArticleSyncEvent, pid)
        [last] = [e for e in events if e.event_payload["position"] == 4]
        assert last.status == "duplicate_in_request"
        assert await count_rows(session_factory, Article, pid) == 5
        assert await _counts(session_factory, pid) == {"pubmed": 5}


async def test_the_row_names_the_pmid_an_article_lacks(session_factory: Factory) -> None:
    """A record matched by its DOI: the article never had the PMID of the row."""
    record = bvs_medline_record("100", "Study").model_copy(update={"doi": "10.1/x"})
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [ris_record("Study", doi="10.1/x")], sha=OTHER_SHA)
        [old] = await import_file(session_factory, pid, [record])

        await import_file(session_factory, pid, [record], search=_search("pubmed"))

        assert await record_ids_of(session_factory, pid, old.sync_run_id) == ["100"]
        assert sum((await _counts(session_factory, pid)).values()) == 2


async def test_a_withdrawn_pubmed_search_keeps_its_ids(session_factory: Factory) -> None:
    records = [bvs_medline_record("100", "Study")]
    async with throwaway_project(session_factory) as pid:
        [old] = await import_file(session_factory, pid, records, search=_search("pubmed"))
        assert old.search is not None
        await _withdraw(session_factory, old.search.id)

        [new] = await import_file(session_factory, pid, records, search=_search("lilacs"))

        assert await record_ids_of(session_factory, pid, old.sync_run_id) == ["100"]
        assert await record_ids_of(session_factory, pid, new.sync_run_id) == ["mdl-100"]
        assert await _counts(session_factory, pid) == {"lilacs": 1}


async def test_a_slice_ris_run_is_logged_after(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, EDITORIALS)
        await run_sql(session_factory, forget_ids(pid))

        await import_file(session_factory, pid, EDITORIALS, search=_search("central"))

        assert await count_rows(session_factory, Article, pid) == 2
        assert await _counts(session_factory, pid) == {"central": 2}


@pytest.mark.parametrize("search", [None, _search()])
async def test_import_twice_changes_nothing(
    session_factory: Factory, search: ImportSearch | None
) -> None:
    async def state(pid: UUID) -> Any:
        async with session_factory() as session:
            counts = await prisma_counts(session, pid)
        # Every figure; the date of the last import is that of the new one.
        figures = counts.model_dump(exclude={"identified": {"__all__": {"last_imported"}}})
        rows = await _rows(session_factory, Article, pid)
        return figures, [{k: v for k, v in vars(a).items() if k[0] != "_"} for a in rows]

    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(3), search=search)
        before = await state(pid)

        [again] = await import_file(session_factory, pid, _plain(3), search=search)

        assert (again.created, again.skipped) == (0, 3)
        assert await state(pid) == before
        assert await count_rows(session_factory, SearchRun, pid) == (search is not None)


@pytest.mark.parametrize("second", [None, _search("scopus")])
async def test_file_logged_then_not_or_under_a_second_source_joins_the_first(
    session_factory: Factory, second: ImportSearch | None
) -> None:
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, _plain(3), search=_search())

        [again] = await import_file(session_factory, pid, _plain(3), search=second)

        assert first.search is not None and again.search == first.search
        assert again.sync_run_id != first.sync_run_id
        assert await _links(session_factory, pid) == [first.search.id] * 2
        assert await count_rows(session_factory, SearchRun, pid) == 1
        assert await count_rows(session_factory, Article, pid) == 3
        assert await _counts(session_factory, pid) == {"embase": 3}


@pytest.mark.parametrize("named", [{}, {"source": "embase"}])
async def test_a_second_file_joins_a_search_by_id(
    session_factory: Factory, named: dict[str, str]
) -> None:
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, _plain(3), search=_search())
        assert first.search is not None

        [second] = await import_file(
            session_factory,
            pid,
            [ris_record("Another")],
            sha=OTHER_SHA,
            search=ImportSearch.model_validate({"id": first.search.id, **named}),
        )

        assert second.search == first.search
        assert await count_rows(session_factory, SearchRun, pid) == 1
        assert await _links(session_factory, pid) == [first.search.id] * 2
        assert await _counts(session_factory, pid) == {"embase": 4}


async def test_records_of_a_withdrawn_search_are_still_seen(session_factory: Factory) -> None:
    records = [embase_record(f"L{n}", f"Study {n}") for n in range(3)]
    async with throwaway_project(session_factory) as pid:
        [old] = await import_file(session_factory, pid, records, search=_search())
        assert old.search is not None
        await _withdraw(session_factory, old.search.id)

        [same] = await import_file(session_factory, pid, records, search=_search())
        assert same.search is not None and same.search.id != old.search.id
        [other] = await import_file(
            session_factory,
            pid,
            records[::-1],
            sha=OTHER_SHA,
            search=ImportSearch(id=same.search.id),
        )

        assert (same.created, other.created) == (0, 0)
        assert await count_rows(session_factory, Article, pid) == 3
        assert await _links(session_factory, pid) == [
            old.search.id,
            same.search.id,
            same.search.id,
        ]
        assert await _counts(session_factory, pid) == {"embase": 3}


async def test_an_unfinished_file_of_a_withdrawn_search_starts_again(
    session_factory: Factory,
) -> None:
    records = _plain(4)
    async with throwaway_project(session_factory) as pid:
        import_id = uuid4()
        start = ris_batch(records[:2], total=4, import_id=import_id, search=_search())
        old = await send_batch(session_factory, pid, start)
        assert old.search is not None
        await _withdraw(session_factory, old.search.id)
        events = await count_rows(session_factory, ArticleSyncEvent, pid)

        resent = await send_batch(session_factory, pid, start)

        assert resent == old
        assert await count_rows(session_factory, ArticleSyncEvent, pid) == events
        assert await count_rows(session_factory, SearchRun, pid) == 1

        new = await import_file(session_factory, pid, records, size=2, search=_search("scopus"))

        assert new[0].sync_run_id != old.sync_run_id
        assert new[0].search is not None and new[0].search.source == "scopus"
        assert await _links(session_factory, pid) == [old.search.id, new[0].search.id]
        assert await count_rows(session_factory, Article, pid) == 4
        assert await _counts(session_factory, pid) == {"scopus": 4}


async def test_a_resend_that_named_its_search_by_id_outlives_the_withdrawal(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as session:
            search_id = await add_search(session, pid, "embase")
            await session.commit()
        body = ris_batch(_plain(2), total=4, search=ImportSearch(id=search_id))
        first = await send_batch(session_factory, pid, body)
        await _withdraw(session_factory, search_id)

        assert await send_batch(session_factory, pid, body) == first


async def test_a_file_known_before_the_migration_is_still_announced(
    session_factory: Factory,
) -> None:
    """What 0112 leaves of an old run: name and hash in the columns, the import id in the JSON."""
    old_sha = "c" * 64  # the import writes neither this hash nor this name
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(3))
        await run_sql(
            session_factory,
            update(ArticleSyncRun)
            .where(ArticleSyncRun.project_id == pid)
            .values(
                file_name="before-0112.ris",
                file_sha256=old_sha,
                failure_summary={"file": {"import_id": str(uuid4())}},
            ),
        )

        [old] = await _rows(session_factory, ArticleSyncRun, pid)
        assert await _seen(session_factory, pid, old_sha) == RisFileSeen(
            imported_at=old.completed_at, file_name="before-0112.ris", search=None
        )


async def test_naming_the_source_of_a_match_moves_its_record(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as session:
            created = await make_screening_article(
                session, pid, ingestion_source="PubMed", pmid="11"
            )
            run = await add_run(session, pid, "pubmed")
            await add_event(session, run, created, "inserted", "11", "11")
            await session.commit()
        records = [ris_record("A trial", pmid="11")]
        await import_file(session_factory, pid, records)
        assert await _counts(session_factory, pid) == {"pubmed": 1, "ris": 1}

        await import_file(session_factory, pid, records, search=_search("central"))

        assert await _counts(session_factory, pid) == {"pubmed": 1, "central": 1}


async def test_logging_a_record_another_search_holds_removes_one(
    session_factory: Factory,
) -> None:
    e1 = embase_record("E1", "One", doi="10.1/one")
    e2 = embase_record("E2", "Two", doi="10.1/one")  # another record, with the DOI of E1
    e3, e5 = embase_record("E3", "Three"), embase_record("E5", "Five")
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [e5], sha="5" * 64)
        await import_file(session_factory, pid, [e1, e3])
        await import_file(session_factory, pid, [e1, e2], sha=OTHER_SHA, search=_search())
        assert sum((await _counts(session_factory, pid)).values()) == 5

        await import_file(session_factory, pid, [e1, e3], search=_search())

        assert sum((await _counts(session_factory, pid)).values()) == 4


@pytest.mark.parametrize(("moved", "renamed"), [(False, "L1#2"), (True, "L1")])
async def test_naming_an_old_run_renames_its_taken_ids(
    session_factory: Factory, moved: bool, renamed: str
) -> None:
    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as elsewhere,
    ):
        old_file = [embase_record("L1", "One title"), embase_record("L2", "Two")]
        [old] = await import_file(session_factory, pid, old_file)
        [holder] = await import_file(
            session_factory,
            pid,
            [embase_record("L1", "Another title")],
            sha=OTHER_SHA,
            search=_search(),
        )
        if moved:
            async with session_factory() as session:
                [article_id] = await session.scalars(
                    select(ArticleSyncEvent.article_id).where(
                        ArticleSyncEvent.sync_run_id == holder.sync_run_id
                    )
                )
                assert article_id is not None
                await move_article(session, article_id, elsewhere)
                await session.commit()

        [new] = await import_file(session_factory, pid, old_file, search=_search())

        assert new.created == 0
        for answer in (old, new):
            ids = await record_ids_of(session_factory, pid, answer.sync_run_id)
            assert ids == [renamed, "L2"]
        assert await record_ids_of(session_factory, pid, holder.sync_run_id) == ["L1"]


async def test_two_other_sources_do_not_collide(session_factory: Factory) -> None:
    def ebsco(title: str) -> RisArticleRecord:
        return ris_record(title, tags={"DP": ["EBSCOhost"], "DB": ["x"], "AN": ["7"]})

    async with throwaway_project(session_factory) as pid:
        [a] = await import_file(session_factory, pid, [ebsco("One")], search=_other("A"))
        [b] = await import_file(
            session_factory, pid, [ebsco("Two")], sha=OTHER_SHA, search=_other("B")
        )

        for answer in (a, b):
            assert await record_ids_of(session_factory, pid, answer.sync_run_id) == ["x:7"]
        assert await count_rows(session_factory, Article, pid) == 2
        assert await _counts(session_factory, pid) == {"A": 1, "B": 1}


async def test_the_label_of_an_other_source_ignores_case(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        for sha, label in ((SHA, "ÉRIC"), (OTHER_SHA, "éric")):
            records = [embase_record("7", "One")]
            await import_file(session_factory, pid, records, sha=sha, search=_other(label))

        assert await count_rows(session_factory, Article, pid) == 1
        assert list((await _counts(session_factory, pid)).values()) == [1]


async def test_a_deleted_article_comes_back_once(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, _plain(1), search=_search("central"))
        await run_sql(session_factory, delete(Article).where(Article.project_id == pid))

        [again] = await import_file(session_factory, pid, _plain(1), search=_search("central"))

        assert again.created == 1
        assert await _counts(session_factory, pid) == {"central": 1}


async def test_pmids_imported_before_the_log_are_not_created_again(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as session:
            for pmid in ("11", "12"):
                await make_screening_article(session, pid, ingestion_source="PubMed", pmid=pmid)
            await session.commit()
        records = [ris_record(f"Study {pmid}", pmid=pmid) for pmid in ("11", "12")]

        [answer] = await import_file(session_factory, pid, records, search=_search("pubmed"))

        assert (answer.created, answer.skipped) == (0, 2)
        assert await count_rows(session_factory, Article, pid) == 2
        assert await _counts(session_factory, pid) == {"pubmed": 2}


@pytest.mark.parametrize("known_file", [False, True])
async def test_join_refusals(session_factory: Factory, known_file: bool) -> None:
    """Also for a file that has a search already: a bad id is never passed over."""

    async def refusal(pid: UUID, search: ImportSearch, import_id: UUID | None = None) -> AppError:
        with pytest.raises(AppError) as exc:
            await import_file(session_factory, pid, _plain(1), import_id=import_id, search=search)
        return exc.value

    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as elsewhere,
    ):
        import_id = uuid4()
        if known_file:
            [known] = await import_file(
                session_factory, pid, _plain(1), import_id=import_id, search=_search()
            )
        async with session_factory() as session:
            withdrawn = await add_search(session, pid, "embase", withdrawn=True)
            run_here = await add_search(session, pid, "pubmed")
            await session.execute(
                update(SearchRun)
                .where(SearchRun.id == run_here)
                .values(query_origin="run_here", query_text="q")
            )
            scopus = await add_search(session, pid, "scopus")
            foreign = await add_search(session, elsewhere, "embase")
            await session.commit()
        models = (Article, ArticleSyncRun, ArticleSyncEvent, SearchRun)
        before = [await count_rows(session_factory, model, pid) for model in models]

        for search in (
            ImportSearch(id=withdrawn),
            ImportSearch(id=run_here),
            ImportSearch(id=scopus, source="embase"),
        ):
            assert (await refusal(pid, search)).status_code == 422
        if known_file:
            assert known.search is not None
            # The first batch sent again: the run's own search, but not the source it names.
            own = ImportSearch(id=known.search.id, source="scopus")
            assert (await refusal(pid, own, import_id)).status_code == 422
        absent = [await refusal(pid, ImportSearch(id=one)) for one in (foreign, uuid4())]

        assert [error.status_code for error in absent] == [404, 404]
        assert vars(absent[0]) == vars(absent[1])
        assert [await count_rows(session_factory, model, pid) for model in models] == before


async def test_seen(session_factory: Factory) -> None:
    nothing = RisFileSeen(imported_at=None, file_name=None, search=None)
    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as elsewhere,
    ):
        assert await _seen(session_factory, pid) == nothing
        await import_file(session_factory, pid, _plain(1), total=2, search=_search())
        assert await _seen(session_factory, pid) == nothing

        answers = await import_file(session_factory, pid, _plain(2), search=_search())
        [run] = await _rows(session_factory, ArticleSyncRun, pid)
        search = answers[0].search
        assert search is not None and run.completed_at is not None
        assert await _seen(session_factory, pid) == RisFileSeen(
            imported_at=run.completed_at, file_name="search.ris", search=search
        )
        assert await _seen(session_factory, elsewhere) == nothing
        assert await _seen(session_factory, pid, OTHER_SHA) == nothing

        await _withdraw(session_factory, search.id)
        assert await _seen(session_factory, pid) == RisFileSeen(
            imported_at=run.completed_at, file_name="search.ris", search=None
        )


async def test_seen_answers_a_manager(client_as_manager: AsyncClient) -> None:
    url = SEEN_URL.format(pid=SEED.primary_project)

    response = await client_as_manager.get(url, params={"sha256": SHA})

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {"imported_at": None, "file_name": None, "search": None}
    for bad in ("a" * 63, "A" * 64):
        assert (await client_as_manager.get(url, params={"sha256": bad})).status_code == 422


async def test_seen_is_for_those_who_can_import(
    db_session: AsyncSession, client_as_outsider: AsyncClient
) -> None:
    url = SEEN_URL.format(pid=SEED.primary_project)
    assert (await client_as_outsider.get(url, params={"sha256": SHA})).status_code == 404

    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    async with engine_setup.client_as(str(viewer), db_session) as client:
        assert (await client.get(url, params={"sha256": SHA})).status_code == 403


async def _statements(factory: Factory, project_id: UUID, body: RisImportRequest) -> int:
    ran = 0

    def count(*_: Any) -> None:
        nonlocal ran
        ran += 1

    async with factory() as session:
        engine = session.get_bind()
        event.listen(engine, "before_cursor_execute", count)
        try:
            await ArticleRisImportService(session).import_batch(
                project_id, SEED.primary_profile, body
            )
        finally:
            event.remove(engine, "before_cursor_execute", count)
    return ran


@pytest.mark.parametrize("by_id", [False, True])
async def test_a_batch_adds_a_fixed_number_of_statements(
    session_factory: Factory, by_id: bool
) -> None:
    """Six, and in a batch that renames ids one more: the lock of the articles."""

    async def of(size: int) -> tuple[int, int]:
        records = [embase_record(f"L{n}", f"r{n}") for n in range(size)]
        async with throwaway_project(session_factory) as pid:
            # The dearest case: an earlier run of the file is named, and all its ids are taken.
            taken = [embase_record(f"L{n}", f"other {n}") for n in range(size)]
            [holder] = await import_file(
                session_factory, pid, taken, sha=OTHER_SHA, search=_search()
            )
            assert holder.search is not None
            await import_file(session_factory, pid, records)
            search = ImportSearch(id=holder.search.id) if by_id else _search()
            start = ris_batch(records, total=size + 1, search=search)
            # The same bytes are the same number of records; here one is still to come.
            await run_sql(
                session_factory,
                update(ArticleSyncRun)
                .where(ArticleSyncRun.project_id == pid)
                .values(total_received=size + 1),
            )
            first = await _statements(session_factory, pid, start)
            [*_, run] = await _rows(session_factory, ArticleSyncRun, pid)
            assert await record_ids_of(session_factory, pid, run.id) == [
                f"L{n}#2" for n in range(size)
            ]
            later = ris_batch([ris_record("last")], first=size, run_id=run.id)
            return first, await _statements(session_factory, pid, later)

    few, many = await of(10), await of(500)

    assert few == many
    assert few[0] <= FIRST_BATCH + 7
    assert few[1] <= LATER_BATCH + 6


async def test_new_numbers_cost_the_same_for_any_size(session_factory: Factory) -> None:
    async def of(size: int) -> int:
        records = [bvs_medline_record(str(1000 + n), f"r{n}") for n in range(size)]
        async with throwaway_project(session_factory) as pid:
            await import_file(session_factory, pid, records)
            body = ris_batch(records, search=_search("pubmed"))
            return await _statements(session_factory, pid, body)

    assert await of(10) == await of(500) <= FIRST_BATCH + 7


async def test_seen_reads_the_newest_finished_import(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        for _ in range(2):
            await import_file(session_factory, pid, _plain(1))
        old, new = await _rows(session_factory, ArticleSyncRun, pid)
        await run_sql(
            session_factory,
            update(ArticleSyncRun)
            .where(ArticleSyncRun.id == old.id)
            .values(completed_at=datetime.now(UTC) - timedelta(days=3)),
        )

        assert (await _seen(session_factory, pid)).imported_at == new.completed_at
