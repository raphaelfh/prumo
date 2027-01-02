"""Records identified by source: which search each record counts under, and the cost of the read.

A state is written as rows (``helpers/search_events``), in the order the imports
would have written them. Every read also checks that no record is lost: the
total is never below the project's articles.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.article_repository import ArticleSyncRunRepository
from app.schemas.prisma import PrismaSourceCount
from app.schemas.search_run import ImportSearch
from app.services.clinicaltrials_client import Study
from app.services.prisma_service import prisma_counts
from app.services.register_import_service import RegisterImportService
from app.services.reporting_methods_service import methods_facts
from app.services.search.identified import identified_by_source
from app.services.zotero_import_service import _record_id
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    SHA,
    Factory,
    import_file,
    ris_record,
)
from tests.integration.helpers.screening_fixtures import make_screening_article, move_article
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project
from tests.integration.helpers.statement_limit import read_within

#: ``prisma_counts`` on a project with no choice of who decides: two of them ask whether it
#: has begun, and fourteen are the two of ``by_index`` around each of seven reads.
PRISMA_STATEMENTS = 29


async def _rows(db: AsyncSession, project_id: UUID, *, articles: int) -> list[PrismaSourceCount]:
    rows = await identified_by_source(db, project_id)
    held = await db.scalar(
        text("SELECT count(*) FROM public.articles WHERE project_id = :p"), {"p": project_id}
    )
    assert held == articles
    assert all(row.count >= 0 for row in rows)
    assert sum(row.count for row in rows) >= articles
    assert all(0 <= row.unsearched_count <= row.count for row in rows)
    return rows


async def _counts(db: AsyncSession, project_id: UUID, *, articles: int) -> dict[str, int]:
    rows = await _rows(db, project_id, articles=articles)
    counts = {row.source: row.count for row in rows}
    assert len(counts) == len(rows)
    return counts


async def _logged_run(
    db: AsyncSession, project_id: UUID, source: str, channel: str = "ris"
) -> tuple[UUID, UUID]:
    """A search of ``source`` and its import run: ``(search, run)``."""
    search = await add_search(db, project_id, source)
    return search, await add_run(db, project_id, channel, search=search)


async def _ris(db: AsyncSession, project_id: UUID) -> UUID:
    return await make_screening_article(db, project_id, ingestion_source="RIS")


async def _pubmed(db: AsyncSession, project_id: UUID) -> UUID:
    return await make_screening_article(db, project_id, ingestion_source="PubMed")


async def _zotero(db: AsyncSession, project_id: UUID) -> UUID:
    return await make_screening_article(db, project_id, ingestion_source="Zotero")


async def test_pubmed_event_only_on_a_ris_article(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    found = await _ris(db_session, pid)
    await _ris(db_session, pid)
    _, run = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, run, found, "updated", "11", "11")

    assert await _counts(db_session, pid, articles=2) == {"ris": 2, "pubmed": 1}


async def test_pubmed_article_moved_in_then_a_file_logged_as_pubmed(
    db_session: AsyncSession,
) -> None:
    """Its PubMed event stays with the other project; the file brings no second record."""
    pid = await make_project(db_session)
    other = await make_project(db_session)
    article = await _pubmed(db_session, other)
    _, pubmed = await _logged_run(db_session, other, "pubmed", "pubmed")
    await add_event(db_session, pubmed, article, "inserted", "11", "11")
    await move_article(db_session, article, to_project=pid)
    _, file = await _logged_run(db_session, pid, "pubmed")
    await add_event(db_session, file, article, "skipped", "11")
    assert await _counts(db_session, pid, articles=1) == {"pubmed": 1}

    # Another id of the source is another record.
    await add_event(db_session, file, article, "skipped", "12")
    assert await _counts(db_session, pid, articles=1) == {"pubmed": 2}


async def test_a_match_without_any_id_adds_no_record(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, run = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, run, article, "skipped")

    assert await _counts(db_session, pid, articles=1) == {"ris": 1}


async def test_two_articles_with_one_record_id(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    _, first = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, first, await _ris(db_session, pid), "inserted", "L1")
    await add_event(db_session, first, await _ris(db_session, pid), "inserted", "L3")
    _, second = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, second, await _ris(db_session, pid), "inserted", "L1#2")

    assert await _counts(db_session, pid, articles=3) == {"embase": 3}


async def test_zotero_resync_under_a_database(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _zotero(db_session, pid)
    unlogged = await add_run(db_session, pid, "zotero")
    await add_event(db_session, unlogged, article, "success", "zotero:K1")
    _, logged = await _logged_run(db_session, pid, "embase", "zotero")
    await add_event(db_session, logged, article, "updated", "zotero:K1")

    assert await _counts(db_session, pid, articles=1) == {"embase": 1}


@pytest.mark.parametrize("old_worker", [False, True], ids=["new-worker", "old-worker"])
async def test_two_named_zotero_searches_that_share_items(
    db_session: AsyncSession, old_worker: bool
) -> None:
    """A worker older than ``source_record_id`` left only the item key: the same record."""
    pid = await make_project(db_session)
    shared = [await _zotero(db_session, pid) for _ in range(2)]
    _, embase = await _logged_run(db_session, pid, "embase", "zotero")
    for n, article in enumerate(shared):
        rid = _record_id(f"K{n}")
        await add_event(db_session, embase, article, "success", rid, zotero_key=f"K{n}")
    _, scopus = await _logged_run(db_session, pid, "scopus", "zotero")
    for n, article in enumerate([*shared, await _zotero(db_session, pid)]):
        status = "updated" if n < 2 else "success"
        rid = None if old_worker else _record_id(f"K{n}")
        await add_event(db_session, scopus, article, status, rid, zotero_key=f"K{n}")

    assert await _counts(db_session, pid, articles=3) == {"embase": 2, "scopus": 3}


async def test_an_old_zotero_run_without_a_search_stays_out(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    run = await add_run(db_session, pid, "zotero")
    await add_event(db_session, run, article, "updated", zotero_key="K1")

    assert await _counts(db_session, pid, articles=1) == {"ris": 1}


async def test_zotero_then_ris(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _zotero(db_session, pid)
    _, zotero = await _logged_run(db_session, pid, "embase", "zotero")
    await add_event(db_session, zotero, article, "success", "zotero:K1")
    _, ris = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, ris, article, "skipped", "L1")
    await add_event(db_session, ris, await _ris(db_session, pid), "inserted", "L3")

    assert await _counts(db_session, pid, articles=2) == {"embase": 2}


async def test_article_moved_to_another_project(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    _, run = await _logged_run(db_session, pid, "embase")
    moved = await _ris(db_session, pid)
    await add_event(db_session, run, moved, "inserted", "L1")
    await add_event(db_session, run, await _ris(db_session, pid), "inserted", "L3")
    await move_article(db_session, moved, to_project=other)

    assert await _counts(db_session, pid, articles=1) == {"embase": 1}
    # Another project's search never names an article where it is now.
    assert await _counts(db_session, other, articles=1) == {"ris": 1}


async def test_withdrawn_search_whose_record_pubmed_holds(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    central, run = await _logged_run(db_session, pid, "central")
    await add_event(db_session, run, article, "inserted", "fp:x")
    _, pubmed = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, pubmed, article, "unchanged", "11", "11")
    assert await _counts(db_session, pid, articles=1) == {"central": 1, "pubmed": 1}

    await withdraw_search(db_session, central)

    assert await _counts(db_session, pid, articles=1) == {"pubmed": 1}


async def test_deleted_article(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, first = await _logged_run(db_session, pid, "central")
    await add_event(db_session, first, article, "inserted", "fp:x")
    await db_session.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": article})
    left = await db_session.execute(
        text("SELECT article_id FROM public.article_sync_events WHERE sync_run_id = :r"),
        {"r": first},
    )
    assert left.scalars().all() == [None]
    _, second = await _logged_run(db_session, pid, "central")
    await add_event(db_session, second, await _ris(db_session, pid), "inserted", "fp:x")

    assert await _counts(db_session, pid, articles=1) == {"central": 1}


async def test_unlogged_ris_then_logged_ris(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    known = await _ris(db_session, pid)
    unlogged = await add_run(db_session, pid, "ris")
    await add_event(db_session, unlogged, known, "inserted", "fp:x")
    _, logged = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, logged, known, "skipped", "L1")
    await add_event(db_session, logged, await _ris(db_session, pid), "inserted", "L3")

    assert await _counts(db_session, pid, articles=2) == {"ris": 1, "embase": 2}


async def test_copies_in_a_file_with_no_source_named_are_records_too(
    db_session: AsyncSession,
) -> None:
    """PubMed gave two, a file nobody named the source of three: one more paper and two copies."""
    pid = await make_project(db_session)
    _, pubmed = await _logged_run(db_session, pid, "pubmed", "pubmed")
    known = [await _pubmed(db_session, pid) for _ in range(2)]
    for n, article in enumerate(known):
        await add_event(db_session, pubmed, article, "inserted", f"1{n}", f"1{n}")
    file = await add_run(db_session, pid, "ris", sha=SHA)
    await add_event(db_session, file, known[0], "skipped", "fp:x")
    await add_event(db_session, file, known[1], "skipped", "11")
    await add_event(db_session, file, await _ris(db_session, pid), "inserted", "fp:z")

    assert await _unsearched(db_session, pid, articles=3) == {"pubmed": (2, 0), "ris": (3, 3)}
    counts = await prisma_counts(db_session, pid)
    assert (counts.identified_total, counts.duplicates_removed) == (5, 2)


@pytest.mark.parametrize("rid", ["11", "fp:x"])
@pytest.mark.parametrize(("second", "count"), [(SHA, 1), (OTHER_SHA, 2)])
async def test_each_file_with_no_source_named_is_a_source_of_its_own(
    db_session: AsyncSession, rid: str, second: str, count: int
) -> None:
    """Two databases give one paper the same PMID; the same file again gives nothing more."""
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    first = await add_run(db_session, pid, "ris", sha=SHA)
    await add_event(db_session, first, article, "inserted", rid)
    again = await add_run(db_session, pid, "ris", sha=second)
    await add_event(db_session, again, article, "skipped", rid)

    assert await _unsearched(db_session, pid, articles=1) == {"ris": (count, count)}


async def test_an_article_older_than_the_events_is_not_a_copy_of_its_own_file(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    for sha, count in ((SHA, 1), (OTHER_SHA, 2)):
        run = await add_run(db_session, pid, "ris", sha=sha)
        await add_event(db_session, run, article, "skipped", "fp:x")
        assert await _counts(db_session, pid, articles=1) == {"ris": count}


async def test_two_rows_of_one_file_with_no_source_named(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    run = await add_run(db_session, pid, "ris", sha=SHA)
    await add_event(db_session, run, article, "inserted", "L1")
    await add_event(db_session, run, article, "skipped", "fp:x")

    assert await _unsearched(db_session, pid, articles=1) == {"ris": (2, 2)}


async def test_two_rows_of_one_central_file_with_one_doi(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, run = await _logged_run(db_session, pid, "central")
    await add_event(db_session, run, article, "inserted", "fp:x")
    await add_event(db_session, run, article, "skipped", "fp:y")

    assert await _counts(db_session, pid, articles=1) == {"central": 2}


async def test_strong_and_weak_rows_of_one_article(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, run = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, run, article, "inserted", "L1")
    await add_event(db_session, run, article, "skipped", "fp:x")

    assert await _counts(db_session, pid, articles=1) == {"embase": 2}


async def test_one_id_on_two_records_one_only_matched(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    known = await _pubmed(db_session, pid)
    _, pubmed = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, pubmed, known, "inserted", "11", "11")
    _, first = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, first, known, "skipped", "L1")
    await add_event(db_session, first, await _ris(db_session, pid), "inserted", "L3")
    _, second = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, second, await _ris(db_session, pid), "inserted", "L1#2")

    assert await _counts(db_session, pid, articles=3) == {"pubmed": 1, "embase": 3}


async def test_withdrawn_search_that_only_resynced(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _zotero(db_session, pid)
    unlogged = await add_run(db_session, pid, "zotero")
    await add_event(db_session, unlogged, article, "success", "zotero:K1")
    _, central = await _logged_run(db_session, pid, "central")
    await add_event(db_session, central, article, "skipped", "fp:x")
    embase, resync = await _logged_run(db_session, pid, "embase", "zotero")
    await add_event(db_session, resync, article, "updated", "zotero:K1")
    await withdraw_search(db_session, embase)

    assert await _counts(db_session, pid, articles=1) == {"zotero": 1, "central": 1}


async def test_weak_article_moved_out_and_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, first = await _logged_run(db_session, pid, "central")
    await add_event(db_session, first, article, "inserted", "fp:x")
    await move_article(db_session, article, to_project=other)
    _, second = await _logged_run(db_session, pid, "central")
    await add_event(db_session, second, await _ris(db_session, pid), "inserted", "fp:x")
    await move_article(db_session, article, to_project=pid)

    assert await _counts(db_session, pid, articles=2) == {"central": 2}


async def test_matched_article_moved_out_and_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    article = await _pubmed(db_session, pid)
    _, pubmed = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, pubmed, article, "inserted", "11", "11")
    _, first = await _logged_run(db_session, pid, "central")
    await add_event(db_session, first, article, "skipped", "fp:x")
    await move_article(db_session, article, to_project=other)
    _, second = await _logged_run(db_session, pid, "central")
    await add_event(db_session, second, await _ris(db_session, pid), "inserted", "fp:x")
    await move_article(db_session, article, to_project=pid)

    assert await _counts(db_session, pid, articles=2) == {"pubmed": 1, "central": 1}


async def test_one_pmid_on_two_pubmed_articles(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    for _ in range(2):
        run = await add_run(db_session, pid, "pubmed")
        await add_event(db_session, run, await _pubmed(db_session, pid), "inserted", pmid="11")

    assert await _counts(db_session, pid, articles=2) == {"pubmed": 2}


async def test_two_other_labels(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    for label in ("PsycINFO", "CINAHL"):
        search = await add_search(db_session, pid, "other", label=label)
        run = await add_run(db_session, pid, "ris", search=search)
        await add_event(db_session, run, await _ris(db_session, pid), "inserted", "7")

    rows = await _rows(db_session, pid, articles=2)

    assert [(r.source, r.label, r.count) for r in rows] == [
        ("other", "CINAHL", 1),
        ("other", "PsycINFO", 1),
    ]


async def test_one_other_label_in_two_spellings_is_one_source(db_session: AsyncSession) -> None:
    """The latest search names the group."""
    pid = await make_project(db_session)
    for label, on in (("PsycINFO", date(2026, 3, 1)), ("psycinfo", date(2026, 2, 1))):
        search = await add_search(db_session, pid, "other", label=label, searched_on=on)
        run = await add_run(db_session, pid, "ris", search=search)
        await add_event(db_session, run, await _ris(db_session, pid), "inserted", label)

    rows = await _rows(db_session, pid, articles=2)

    assert [(r.source, r.label, r.count) for r in rows] == [("other", "PsycINFO", 2)]


async def _embase_and_manual(db: AsyncSession) -> UUID:
    pid = await make_project(db)
    await make_screening_article(db, pid)
    for on, rid in ((date(2026, 6, 1), "L1"), (date(2026, 3, 1), "L3")):
        search = await add_search(db, pid, "embase", searched_on=on)
        run = await add_run(db, pid, "ris", search=search)
        await add_event(db, run, await _ris(db, pid), "inserted", rid)
    return pid


async def test_the_read_returns_every_field(db_session: AsyncSession) -> None:
    pid = await _embase_and_manual(db_session)
    await _pubmed(db_session, pid)

    pubmed, embase, manual = await _rows(db_session, pid, articles=4)

    assert (pubmed.source, pubmed.count, pubmed.kind) == ("pubmed", 1, None)
    assert (embase.source, embase.count, embase.kind, embase.label) == (
        "embase", 2, "database", None,
    )  # fmt: skip
    assert (embase.first_searched_on, embase.last_searched_on) == (
        date(2026, 3, 1),
        date(2026, 6, 1),
    )
    assert embase.first_imported is not None and embase.last_imported is not None
    assert embase.first_imported <= embase.last_imported
    assert (manual.source, manual.count, manual.kind, manual.label) == ("manual", 1, None, None)
    assert (manual.first_searched_on, manual.last_searched_on) == (None, None)
    assert manual.first_imported is not None and manual.last_imported is not None
    assert (pubmed.unsearched_count, embase.unsearched_count, manual.unsearched_count) == (1, 0, 1)
    assert pubmed.first_unsearched_import == pubmed.first_imported is not None
    assert pubmed.last_unsearched_import == pubmed.last_imported is not None
    assert (embase.first_unsearched_import, embase.last_unsearched_import) == (None, None)
    assert manual.first_unsearched_import == manual.first_imported
    assert manual.last_unsearched_import == manual.last_imported


# ----------------------------- records with no search recorded -----------------------------


async def _unlogged_pubmed(db: AsyncSession, project_id: UUID, *pmids: str) -> UUID:
    """One PubMed article that a run without a search found, under each of ``pmids``."""
    article = await _pubmed(db, project_id)
    run = await add_run(db, project_id, "pubmed")
    for pmid in pmids:
        await add_event(db, run, article, "inserted", pmid, pmid)
    return article


async def _unsearched(db: AsyncSession, project_id: UUID, *, articles: int) -> dict[str, Any]:
    """Per source: its count, and how many of it no search found."""
    rows = await _rows(db, project_id, articles=articles)
    return {row.source: (row.count, row.unsearched_count) for row in rows}


async def test_a_source_with_searched_and_unsearched_records(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    unlogged = await add_run(db_session, pid, "pubmed")
    _, logged = await _logged_run(db_session, pid, "pubmed", "pubmed")
    for day, run in ((1, logged), (2, unlogged), (3, logged), (4, unlogged), (5, logged)):
        article = await make_screening_article(
            db_session,
            pid,
            ingestion_source="PubMed",
            created_at=datetime(2026, 3, day, tzinfo=UTC),
        )
        await add_event(db_session, run, article, "inserted", f"1{day}", f"1{day}")

    [row] = await _rows(db_session, pid, articles=5)

    assert (row.count, row.unsearched_count) == (5, 2)
    assert (row.first_unsearched_import, row.last_unsearched_import) == (
        datetime(2026, 3, 2, tzinfo=UTC),
        datetime(2026, 3, 4, tzinfo=UTC),
    )


async def test_a_later_search_of_the_same_source_covers_the_record(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    article = await _unlogged_pubmed(db_session, pid, "11")
    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (1, 1)}
    _, run = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, run, article, "unchanged", "11", "11")

    [row] = await _rows(db_session, pid, articles=1)

    assert (row.count, row.unsearched_count) == (1, 0)
    assert (row.first_unsearched_import, row.last_unsearched_import) == (None, None)


async def test_a_search_of_another_source_does_not_cover_it(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _unlogged_pubmed(db_session, pid, "11")
    _, run = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, run, article, "skipped", "L1")

    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (1, 1), "embase": (1, 0)}


async def test_a_match_by_a_run_without_a_search_is_unsearched_and_has_no_dates(
    db_session: AsyncSession,
) -> None:
    """The article counts under Embase, so PubMed's record has no import to date it."""
    pid = await make_project(db_session)
    article = await _ris(db_session, pid)
    _, embase_run = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, embase_run, article, "inserted", "L1")
    unlogged = await add_run(db_session, pid, "pubmed")
    await add_event(db_session, unlogged, article, "updated", "11", "11")

    pubmed, embase = await _rows(db_session, pid, articles=1)

    assert (pubmed.source, pubmed.count, pubmed.unsearched_count) == ("pubmed", 1, 1)
    assert (pubmed.first_unsearched_import, pubmed.last_unsearched_import) == (None, None)
    assert (embase.source, embase.count, embase.unsearched_count) == ("embase", 1, 0)


async def test_a_further_id_of_a_searched_article_is_unsearched_and_has_no_dates(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    article = await _pubmed(db_session, pid)
    _, logged = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, logged, article, "inserted", "11", "11")
    unlogged = await add_run(db_session, pid, "pubmed")
    await add_event(db_session, unlogged, article, "updated", "12", "12")

    [row] = await _rows(db_session, pid, articles=1)

    assert (row.count, row.unsearched_count) == (2, 1)
    assert (row.first_unsearched_import, row.last_unsearched_import) == (None, None)


@pytest.mark.parametrize("status", ["failed", "not_found"])
async def test_a_search_that_did_not_find_the_record_does_not_cover_it(
    db_session: AsyncSession, status: str
) -> None:
    pid = await make_project(db_session)
    article = await _unlogged_pubmed(db_session, pid, "11")
    _, run = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, run, article, status, "11", "11")

    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (1, 1)}


async def test_a_withdrawn_file_import_covers_nothing(db_session: AsyncSession) -> None:
    """Its article falls back to its own channel, ``ris``."""
    pid = await make_project(db_session)
    search, run = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, run, await _ris(db_session, pid), "inserted", "L1")
    assert await _unsearched(db_session, pid, articles=1) == {"embase": (1, 0)}

    await withdraw_search(db_session, search)

    assert await _unsearched(db_session, pid, articles=1) == {"ris": (1, 1)}


async def test_a_withdrawn_search_covers_nothing(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    search, run = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, run, await _pubmed(db_session, pid), "inserted", "11", "11")
    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (1, 0)}

    await withdraw_search(db_session, search)

    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (1, 1)}


async def test_a_further_id_of_a_run_without_a_search_is_unsearched(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    article = await _unlogged_pubmed(db_session, pid, "11", "12")
    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (2, 2)}

    # A search that found the further id covers it, and the article with it.
    _, run = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, run, article, "unchanged", "12", "12")
    assert await _unsearched(db_session, pid, articles=1) == {"pubmed": (2, 0)}


async def test_a_search_that_brought_nothing_lends_no_dates_label_or_kind(
    db_session: AsyncSession,
) -> None:
    """Its import was never queued: the run holds no event."""
    pid = await make_project(db_session)
    search = await add_search(
        db_session, pid, "other", label="PsycINFO", searched_on=date(2026, 3, 1)
    )
    run = await add_run(db_session, pid, "ris", search=search)
    await add_event(db_session, run, await _ris(db_session, pid), "inserted", "7")
    empty = await add_search(
        db_session, pid, "other", label="PSYCINFO", searched_on=date(2026, 6, 1)
    )
    await add_run(db_session, pid, "ris", search=empty)
    await db_session.execute(
        text("UPDATE public.search_runs SET kind = 'register' WHERE id = :s"), {"s": empty}
    )

    [row] = await _rows(db_session, pid, articles=1)

    assert (row.label, row.kind) == ("PsycINFO", "database")
    assert (row.first_searched_on, row.last_searched_on) == (date(2026, 3, 1),) * 2


@pytest.mark.parametrize("statuses", [("failed",), ("not_found", "duplicate_in_request")])
async def test_a_search_with_no_record_found_lends_no_date_label_or_kind(
    db_session: AsyncSession, statuses: tuple[str, ...]
) -> None:
    """It has events, but none proves a record: Methods names it apart."""
    pid = await make_project(db_session)
    search = await add_search(
        db_session, pid, "other", label="PsycINFO", searched_on=date(2026, 3, 1)
    )
    run = await add_run(db_session, pid, "ris", search=search)
    await add_event(db_session, run, await _ris(db_session, pid), "inserted", "7")
    empty = await add_search(
        db_session,
        pid,
        "other",
        label="PSYCINFO",
        searched_on=date(2026, 6, 1),
        reported_count=2,
        reason="Not found",
    )
    empty_run = await add_run(db_session, pid, "ris", search=empty)
    for status in statuses:
        await add_event(db_session, empty_run, None, status, "8")
    await db_session.execute(
        text("UPDATE public.search_runs SET kind = 'register' WHERE id = :s"), {"s": empty}
    )

    facts = await methods_facts(db_session, pid)

    [row] = facts.sources
    assert (row.count, row.label, row.kind) == (1, "PsycINFO", "database")
    assert (row.first_searched_on, row.last_searched_on) == (date(2026, 3, 1),) * 2
    assert [(s.label, s.searched_on) for s in facts.searches_without_records] == [
        ("PSYCINFO", date(2026, 6, 1))
    ]


async def test_methods_sources_are_the_prisma_rows(db_session: AsyncSession) -> None:
    pid = await _embase_and_manual(db_session)

    facts = await methods_facts(db_session, pid)

    assert [s.source for s in facts.sources] == ["embase", "manual"]
    assert facts.sources == facts.counts.identified


# ----------------------------- the register channel -----------------------------

NCT = "NCT00000001"
STUDY_URL = f"https://clinicaltrials.gov/study/{NCT}"
OFFICIAL = "A Randomized Trial of the Official Title"


async def _register(db: AsyncSession, project_id: UUID) -> UUID:
    return await make_screening_article(db, project_id, ingestion_source="clinicaltrials")


async def _register_run(db: AsyncSession, project_id: UUID, article: UUID, status: str) -> UUID:
    """A register search whose import found ``article`` under ``NCT``: the search."""
    search, run = await _logged_run(db, project_id, "clinicaltrials", "clinicaltrials")
    await add_event(db, run, article, status, NCT, nct=NCT)
    return search


class _Register:
    """A ClinicalTrials.gov that answers with the studies it holds."""

    def __init__(self, studies: Sequence[Study]) -> None:
        self._held = {study.nct: study for study in studies}

    async def studies(self, ids: Sequence[str]) -> dict[str, Study]:
        return {nct: self._held[nct] for nct in ids if nct in self._held}


async def _import_register(factory: Factory, project_id: UUID, title: str = OFFICIAL) -> UUID:
    """The real register import of ``NCT``, under a new search: its run."""
    study = Study(nct=NCT, title=title, summary="What it studies.", first_posted="2020-02-21")
    async with factory() as session:
        search = await add_search(session, project_id, "clinicaltrials", query="heart")
        run = await ArticleSyncRunRepository(session).create_run(
            project_id=project_id,
            requested_by_user_id=SEED.primary_profile,
            source="clinicaltrials",
            source_collection_key=None,
            search_run_id=search,
        )
        await RegisterImportService(session).run_import(
            project_id=project_id, sync_run_id=run.id, ids=[NCT], client=_Register([study])
        )
        await session.commit()
    return run.id


async def _import_register_file(
    factory: Factory, project_id: UUID, *titles: str, url: str | None = None, sha: str = SHA
) -> None:
    """The real RIS import of a ClinicalTrials.gov file: one row of ``NCT`` per title."""
    tags = {"SF": ["ClinicalTrials.gov"], "AN": [NCT]}
    search = ImportSearch.model_validate(
        {"source": "clinicaltrials", "searched_on": date(2026, 3, 1)}
    )
    records = [ris_record(title, tags=tags, url_landing=url) for title in titles]
    [result] = await import_file(factory, project_id, records, sha=sha, search=search)
    assert not result.failed


async def _register_counts(factory: Factory, project_id: UUID, *, articles: int) -> dict[str, int]:
    async with factory() as session:
        return await _counts(session, project_id, articles=articles)


async def _change_articles(factory: Factory, project_id: UUID, statement: str) -> None:
    async with factory() as session:
        await session.execute(text(statement), {"p": project_id})
        await session.commit()


async def _channels(factory: Factory, project_id: UUID) -> list[str]:
    query = text("SELECT ingestion_source FROM public.articles WHERE project_id = :p")
    async with factory() as session:
        return list((await session.scalars(query, {"p": project_id})).all())


async def test_register_run_only(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _register_run(db_session, pid, await _register(db_session, pid), "inserted")

    [row] = await _rows(db_session, pid, articles=1)

    assert (row.source, row.count, row.kind) == ("clinicaltrials", 1, "register")


async def test_register_a_paper_from_pubmed_and_its_study(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    _, pubmed = await _logged_run(db_session, pid, "pubmed", "pubmed")
    await add_event(db_session, pubmed, await _pubmed(db_session, pid), "inserted", "11", "11")
    await _register_run(db_session, pid, await _register(db_session, pid), "inserted")

    assert await _counts(db_session, pid, articles=2) == {"pubmed": 1, "clinicaltrials": 1}


async def test_register_ris_file_then_the_run(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_register_file(session_factory, pid, OFFICIAL)
        await _import_register(session_factory, pid)

        counts = await _register_counts(session_factory, pid, articles=1)
        assert counts == {"clinicaltrials": 1}
        assert await _channels(session_factory, pid) == ["RIS"]


async def test_register_the_run_then_a_ris_file(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_register(session_factory, pid)
        await _import_register_file(session_factory, pid, OFFICIAL)

        counts = await _register_counts(session_factory, pid, articles=1)
        assert counts == {"clinicaltrials": 1}
        assert await _channels(session_factory, pid) == ["clinicaltrials"]


async def test_register_withdrawn_run_held_by_a_ris_search(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _register(db_session, pid)
    search = await _register_run(db_session, pid, article, "inserted")
    _, file = await _logged_run(db_session, pid, "clinicaltrials")
    await add_event(db_session, file, article, "skipped", NCT)
    await withdraw_search(db_session, search)

    assert await _counts(db_session, pid, articles=1) == {"clinicaltrials": 1}


async def test_register_two_runs_the_first_withdrawn(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    article = await _register(db_session, pid)
    first = await _register_run(db_session, pid, article, "inserted")
    await _register_run(db_session, pid, article, "unchanged")
    await withdraw_search(db_session, first)

    assert await _counts(db_session, pid, articles=1) == {"clinicaltrials": 1}


async def test_register_article_moved_or_deleted(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    other = await make_project(db_session)
    kept, moved, deleted = [await _register(db_session, pid) for _ in range(3)]
    _, run = await _logged_run(db_session, pid, "clinicaltrials", "clinicaltrials")
    for n, article in enumerate((kept, moved, deleted)):
        nct = f"NCT0000001{n}"
        await add_event(db_session, run, article, "inserted", nct, nct=nct)
    await move_article(db_session, moved, to_project=other)
    await db_session.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": deleted})

    assert await _counts(db_session, pid, articles=1) == {"clinicaltrials": 1}


async def test_register_withdrawn_run_then_another_source_then_register(
    db_session: AsyncSession,
) -> None:
    """The register's own channel names the origin, not the first search that holds it."""
    pid = await make_project(db_session)
    article = await _register(db_session, pid)
    first = await _register_run(db_session, pid, article, "inserted")
    await withdraw_search(db_session, first)
    _, embase = await _logged_run(db_session, pid, "embase")
    await add_event(db_session, embase, article, "skipped", rid=None)
    await _register_run(db_session, pid, article, "unchanged")

    assert await _counts(db_session, pid, articles=1) == {"clinicaltrials": 1}


async def test_register_title_edited_then_a_file(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_register(session_factory, pid)
        await _change_articles(
            session_factory,
            pid,
            "UPDATE public.articles SET title = 'Renamed here' WHERE project_id = :p",
        )
        await _import_register_file(session_factory, pid, OFFICIAL)

        counts = await _register_counts(session_factory, pid, articles=1)
        assert counts == {"clinicaltrials": 1}


@pytest.mark.parametrize(("url", "articles"), [(None, 2), (STUDY_URL, 1)], ids=["no-link", "link"])
async def test_register_then_a_file_with_the_brief_title(
    session_factory: Factory, url: str | None, articles: int
) -> None:
    """Without the link neither title is equal, so the file's row is another record."""
    async with throwaway_project(session_factory) as pid:
        await _import_register(session_factory, pid)
        await _import_register_file(session_factory, pid, "Brief title", url=url)

        counts = await _register_counts(session_factory, pid, articles=articles)
        assert counts == {"clinicaltrials": articles}


async def test_register_article_held_with_a_suffix(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_register_file(
            session_factory, pid, "First title", "Second title", sha=OTHER_SHA
        )
        await _change_articles(
            session_factory,
            pid,
            "DELETE FROM public.articles WHERE project_id = :p AND title = 'First title'",
        )
        run = await _import_register(session_factory, pid, "Second title")

        held = text(
            "SELECT source_record_id FROM public.article_sync_events WHERE sync_run_id = :r"
        )
        async with session_factory() as session:
            assert (await session.scalars(held, {"r": run})).all() == [f"{NCT}#2"]
        counts = await _register_counts(session_factory, pid, articles=1)
        assert counts == {"clinicaltrials": 1}


# ----------------------------- cost of the read -----------------------------


@contextmanager
def _statements(db: AsyncSession) -> Iterator[list[tuple[str, Any]]]:
    seen: list[tuple[str, Any]] = []

    def record(_conn: Any, _cursor: Any, statement: str, parameters: Any, *_rest: Any) -> None:
        seen.append((statement, parameters))

    engine = db.bind.sync_engine  # type: ignore[union-attr]
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


async def _fill(db: AsyncSession, project_id: UUID, *, articles: int, per_run: int) -> None:
    """``articles`` RIS articles and four runs of ``per_run`` events, spread over them."""
    await db.execute(
        text(
            "INSERT INTO public.articles (id, project_id, title, ingestion_source)"
            " SELECT gen_random_uuid(), :p, 'Article ' || g, 'RIS'"
            " FROM generate_series(1, :n) AS g"
        ),
        {"p": project_id, "n": articles},
    )
    runs = [
        (await _logged_run(db, project_id, "pubmed", "pubmed"))[1],
        (await _logged_run(db, project_id, "embase"))[1],
        (await _logged_run(db, project_id, "central"))[1],
        await add_run(db, project_id, "ris"),
    ]
    for run, status, prefix in zip(
        runs, ("updated", "inserted", "skipped", "inserted"), ("", "L", "fp:", "fp:"), strict=True
    ):
        await db.execute(
            text(
                "INSERT INTO public.article_sync_events (id, project_id, sync_run_id, article_id,"
                " status, source_record_id, processed_at)"
                " SELECT gen_random_uuid(), :p, :run, a.id, :status, :prefix || g.n,"
                " clock_timestamp()"
                " FROM generate_series(1, :n) AS g(n)"
                " JOIN (SELECT id, row_number() OVER (ORDER BY id) AS k"
                " FROM public.articles WHERE project_id = :p) a ON a.k = 1 + g.n % :articles"
            ),
            {
                "p": project_id,
                "run": run,
                "status": status,
                "prefix": prefix,
                "n": per_run,
                "articles": articles,
            },
        )


def _nodes(plan: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield plan
    for child in plan.get("Plans", []):
        yield from _nodes(child)


async def test_a_large_project_is_read_in_one_statement(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _fill(db_session, pid, articles=25_000, per_run=25_000)
    await _fill(db_session, await make_project(db_session), articles=1_000, per_run=50_000)
    # Read before the planner has statistics, as right after an import: a join between two sets
    # of the project's size would run for minutes here.
    unanalyzed = await read_within(db_session, "10s", lambda: identified_by_source(db_session, pid))
    for table in ("articles", "article_sync_runs", "article_sync_events", "search_runs"):
        await db_session.execute(text(f"ANALYZE public.{table}"))

    with _statements(db_session) as seen:
        rows = await identified_by_source(db_session, pid)
    assert {r.source: r.count for r in rows} == {
        "pubmed": 25_000,
        "central": 25_000,
        "embase": 25_000,
        "ris": 25_000,
    }
    assert rows == unanalyzed
    assert len(seen) == 1
    assert rows == await read_within(
        db_session, "2s", lambda: identified_by_source(db_session, pid)
    )

    with _statements(db_session) as counted:
        await prisma_counts(db_session, pid)
    assert len(counted) == PRISMA_STATEMENTS

    statement, parameters = seen[0]
    connection = await db_session.connection()
    explained = await connection.exec_driver_sql(
        f"EXPLAIN (ANALYZE, FORMAT JSON) {statement}", parameters
    )
    raw = explained.scalar_one()
    [plan] = json.loads(raw) if isinstance(raw, str) else raw
    looped = [
        node
        for node in _nodes(plan["Plan"])
        if node.get("Parent Relationship") == "SubPlan" and node["Actual Loops"] > 1
    ]
    assert looped == []
