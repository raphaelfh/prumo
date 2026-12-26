"""A landing link joins two records only when they are one study, and the way back for the
records that earlier imports joined by their link alone."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import event, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.schemas.article_import import RisArticleRecord
from app.schemas.search_run import ImportSearch
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.prisma_service import prisma_counts
from app.services.search.identified import identified_by_source
from app.services.search.record_ids import title_key
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    SHA,
    Factory,
    bvs_medline_record,
    count_rows,
    embase_record,
    forget_ids,
    import_file,
    lilacs_record,
    ris_batch,
    ris_events,
    ris_record,
    run_sql,
    send_batch,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

LINK = "https://example.org/congress.pdf"
STUDY_PAGE = "https://clinicaltrials.gov/study/NCT00000001"
LILACS = ImportSearch.model_validate({"source": "lilacs", "searched_on": "2026-03-01"})
PUBMED = ImportSearch.model_validate({"source": "pubmed", "searched_on": "2026-03-01"})


def _linked(title: str, **fields: Any) -> RisArticleRecord:
    return ris_record(title, url_landing=LINK, **fields)


def _with_link(record: RisArticleRecord) -> RisArticleRecord:
    return record.model_copy(update={"url_landing": LINK})


async def _articles(factory: Factory, project_id: UUID) -> dict[str, UUID]:
    async with factory() as session:
        rows = await session.execute(
            select(Article.title, Article.id).where(Article.project_id == project_id)
        )
        return dict(rows.tuples().all())


async def _add(factory: Factory, project_id: UUID, **fields: Any) -> UUID:
    async with factory() as session:
        article = Article(project_id=project_id, **{"url_landing": LINK, **fields})
        session.add(article)
        await session.commit()
        return article.id


async def _event_of(factory: Factory, project_id: UUID, run_id: UUID, position: int) -> Any:
    [found] = [
        e
        for e in await ris_events(factory, project_id)
        if e.sync_run_id == run_id and (e.event_payload or {})["position"] == position
    ]
    return found


async def _figures(factory: Factory, project_id: UUID) -> tuple[dict[str, int], int]:
    """Identified per source, and the duplicates removed."""
    async with factory() as session:
        counts = {r.source: r.count for r in await identified_by_source(session, project_id)}
        return counts, (await prisma_counts(session, project_id)).duplicates_removed


async def _join_as_before(factory: Factory, project_id: UUID) -> None:
    """The history the old rule left: the file's second record was a copy of its first."""
    article_at = {
        e.event_payload["position"]: e.article_id for e in await ris_events(factory, project_id)
    }
    await run_sql(
        factory,
        update(ArticleSyncEvent)
        .where(ArticleSyncEvent.article_id == article_at[1])
        .values(
            article_id=article_at[0],
            status="skipped",
            event_payload=ArticleSyncEvent.event_payload.op("-")("titles_compared"),
        ),
        text("DELETE FROM public.articles WHERE id = :a").bindparams(a=article_at[1]),
    )


# ------------------------------------ the rule ------------------------------------


@pytest.mark.parametrize("size", [3, 1], ids=["one-batch", "across-batches"])
async def test_records_that_share_only_a_link_are_all_imported(
    session_factory: Factory, size: int
) -> None:
    async with throwaway_project(session_factory) as pid:
        records = [_linked(f"Abstract {n}") for n in range(3)]

        answers = await import_file(session_factory, pid, records, size=size)

        assert (sum(a.created for a in answers), sum(a.skipped for a in answers)) == (3, 0)


@pytest.mark.parametrize("size", [2, 1], ids=["one-batch", "across-batches"])
@pytest.mark.parametrize(
    ("one", "other"),
    [
        ({"pmid": "1"}, {"pmid": "2"}),
        ({"doi": "10.1/a"}, {"doi": "10.1/b"}),
        ({"publication_year": 2019}, {"publication_year": 2020}),
        ({"authors": ["Silva, Maria"]}, {"authors": ["Souza, Maria"]}),
        ({"volume": "12"}, {"volume": "13"}),
        ({"issue": "1"}, {"issue": "2"}),
        ({"pages": "1-2"}, {"pages": "3-4"}),
    ],
    ids=["pmid", "doi", "year", "author", "volume", "issue", "start-page"],
)
async def test_an_equal_title_does_not_join_what_something_contradicts(
    session_factory: Factory, one: dict[str, Any], other: dict[str, Any], size: int
) -> None:
    async with throwaway_project(session_factory) as pid:
        records = [_linked("One title", **one), _linked("One title", **other)]

        answers = await import_file(session_factory, pid, records, size=size)

        assert sum(a.created for a in answers) == 2


@pytest.mark.parametrize("size", [2, 1], ids=["one-batch", "across-batches"])
@pytest.mark.parametrize(
    ("one", "other"),
    [
        ({}, {}),
        ({"pmid": "1", "publication_year": 2019}, {"doi": "10.1/b", "authors": ["Silva, M"]}),
        ({"authors": ["Müller-Lüdenscheidt, K"]}, {"authors": ["MULLER LUDENSCHEIDT, Karl"]}),
        ({"volume": "Vol. 12", "issue": "n. 03"}, {"volume": "12", "issue": "3"}),
    ],
    ids=["nothing-else", "one-side-only", "author-spelling", "volume-spelling"],
)
async def test_an_equal_title_joins_when_nothing_contradicts(
    session_factory: Factory, one: dict[str, Any], other: dict[str, Any], size: int
) -> None:
    async with throwaway_project(session_factory) as pid:
        records = [_linked("One title", **one), _linked("ONE title.", pages="7", **other)]

        answers = await import_file(session_factory, pid, records, size=size)

        assert (sum(a.created for a in answers), sum(a.skipped for a in answers)) == (1, 1)


async def test_the_page_of_a_registered_study_joins_whatever_the_title(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        await _add(session_factory, pid, title="Official title", url_landing=STUDY_PAGE)

        [answer] = await import_file(
            session_factory, pid, [ris_record("Brief title", url_landing=STUDY_PAGE)]
        )

        assert (answer.created, answer.skipped) == (0, 1)


async def test_the_first_article_of_a_link_that_agrees_wins(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _add(session_factory, pid, title="First")
        await _add(session_factory, pid, title="Second", publication_year=1999)
        wanted = await _add(session_factory, pid, title="Second", publication_year=2020)
        await _add(session_factory, pid, title="Second", publication_year=2020)

        [answer] = await import_file(
            session_factory, pid, [_linked("Second", publication_year=2020)]
        )

        assert answer.skipped == 1
        assert (await _event_of(session_factory, pid, answer.sync_run_id, 0)).article_id == wanted


async def test_a_title_its_events_keep_is_a_known_title(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [_linked("As the source gave it")])
        await run_sql(
            session_factory,
            update(Article).where(Article.project_id == pid).values(title="Edited in prumo"),
        )

        [answer] = await import_file(
            session_factory, pid, [_linked("As the source gave it", pages="9")], sha=OTHER_SHA
        )

        assert (answer.created, answer.skipped) == (0, 1)


@pytest.mark.parametrize("size", [3, 1], ids=["one-batch", "across-batches"])
async def test_the_title_of_a_record_matched_by_its_doi_is_known(
    session_factory: Factory, size: int
) -> None:
    async with throwaway_project(session_factory) as pid:
        records = [
            _linked("Um título", doi="10.1/a"),
            ris_record("A title", doi="10.1/a"),
            _linked("A title"),
        ]

        answers = await import_file(session_factory, pid, records, size=size)

        assert (sum(a.created for a in answers), sum(a.skipped for a in answers)) == (1, 2)


# ----------------------------------- the way back -----------------------------------


@pytest.mark.parametrize("size", [2, 1], ids=["one-batch", "across-batches"])
@pytest.mark.parametrize("keys", [True, False], ids=["keys", "slice-ris"])
@pytest.mark.parametrize(
    ("kept", "lost"),
    [
        (ris_record("Kept"), ris_record("Lost")),
        (lilacs_record("lil-1", "Kept"), lilacs_record("lil-2", "Lost")),
        (lilacs_record("lil-1", "Kept"), ris_record("Lost")),
        (ris_record("Kept"), lilacs_record("lil-2", "Lost")),
    ],
    ids=["weak", "strong", "strong-weak", "weak-strong"],
)
async def test_the_same_file_again_brings_in_the_lost_study_once(
    session_factory: Factory,
    kept: RisArticleRecord,
    lost: RisArticleRecord,
    keys: bool,
    size: int,
) -> None:
    records = [_with_link(kept), _with_link(lost)]
    async with throwaway_project(session_factory) as pid:
        first = await import_file(session_factory, pid, records, search=LILACS)
        await _join_as_before(session_factory, pid)
        if not keys:
            await run_sql(session_factory, forget_ids(pid))
        else:
            assert await _figures(session_factory, pid) == ({"lilacs": 2}, 1)

        for created in (1, 0):
            answers = await import_file(session_factory, pid, records, size=size, search=LILACS)

            assert sum(a.created for a in answers) == created
            assert sum(a.skipped for a in answers) == 2 - created
            assert await count_rows(session_factory, Article, pid) == 2
            assert await _figures(session_factory, pid) == ({"lilacs": 2}, 0)
        # The first import tells the truth now too.
        ids = await _articles(session_factory, pid)
        moved = await _event_of(session_factory, pid, first[0].sync_run_id, 1)
        assert moved.article_id == ids["Lost"]


async def test_a_lost_study_with_a_repeat_in_the_file_comes_back_once(
    session_factory: Factory,
) -> None:
    lost = _with_link(lilacs_record("lil-2", "Lost"))
    records = [_with_link(lilacs_record("lil-1", "Kept")), lost, lost]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records, search=LILACS)
        await _join_as_before(session_factory, pid)

        [answer] = await import_file(session_factory, pid, records, search=LILACS)

        assert (answer.created, answer.skipped) == (1, 2)
        assert await _figures(session_factory, pid) == ({"lilacs": 2}, 0)


async def test_another_file_with_the_records_id_brings_it_in_too(session_factory: Factory) -> None:
    records = [
        _with_link(lilacs_record("lil-1", "Kept")),
        _with_link(lilacs_record("lil-2", "Lost")),
    ]
    async with throwaway_project(session_factory) as pid:
        first = await import_file(session_factory, pid, records, search=LILACS)
        await _join_as_before(session_factory, pid)

        [answer] = await import_file(
            session_factory, pid, records[1:], sha=OTHER_SHA, search=LILACS
        )

        assert (answer.created, answer.skipped) == (1, 0)
        assert await _figures(session_factory, pid) == ({"lilacs": 2}, 0)
        ids = await _articles(session_factory, pid)
        moved = await _event_of(session_factory, pid, first[0].sync_run_id, 1)
        assert (moved.article_id, moved.source_record_id) == (ids["Lost"], "lil-2")


@pytest.mark.parametrize("sha", [SHA, OTHER_SHA], ids=["same-file", "other-file"])
@pytest.mark.parametrize("size", [2, 1], ids=["one-batch", "across-batches"])
@pytest.mark.parametrize("strong", [False, True], ids=["weak", "strong"])
@pytest.mark.parametrize(
    ("kept", "lost"),
    [
        ({"publication_year": 2001}, {"publication_year": 2002}),
        ({"authors": ["Silva, Maria"]}, {"authors": ["Souza, Maria"]}),
        ({"volume": "12"}, {"volume": "13"}),
        ({"issue": "1"}, {"issue": "2"}),
        ({"pages": "1-2"}, {"pages": "3-4"}),
    ],
    ids=["year", "author", "volume", "issue", "start-page"],
)
async def test_a_lost_study_with_the_same_title_comes_back_once(
    session_factory: Factory,
    kept: dict[str, Any],
    lost: dict[str, Any],
    strong: bool,
    size: int,
    sha: str,
) -> None:
    """The old join holds the lost record's own id and a title that both have."""
    records = [
        _with_link(
            lilacs_record(f"lil-{n}", "Editorial", **fields)
            if strong
            else ris_record("Editorial", **fields)
        )
        for n, fields in enumerate((kept, lost))
    ]
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, records, search=LILACS)
        await _join_as_before(session_factory, pid)
        assert await _figures(session_factory, pid) == ({"lilacs": 2}, 1)

        for created in (1, 0):
            answers = await import_file(
                session_factory, pid, records, size=size, sha=sha, search=LILACS
            )

            assert sum(a.created for a in answers) == created
            assert sum(a.skipped for a in answers) == 2 - created
            assert await count_rows(session_factory, Article, pid) == 2
            assert await _figures(session_factory, pid) == ({"lilacs": 2}, 0)
        # Each record has one article in every import, the first one too.
        events = await ris_events(session_factory, pid)
        by_position = [
            {e.article_id for e in events if e.event_payload["position"] == n} for n in (0, 1)
        ]
        assert [len(ids) for ids in by_position] == [1, 1]
        assert by_position[0].isdisjoint(by_position[1])


@pytest.mark.parametrize("size", [3, 1], ids=["one-batch", "across-batches"])
async def test_a_second_record_of_a_lost_studys_number_goes_with_it(
    session_factory: Factory, size: int
) -> None:
    """The old rule joined the lost study by its link, then this one by its number and title.
    Its link is another one, and it says too little to contradict the wrong article."""
    records = [
        _with_link(lilacs_record("lil-1", "Editorial", publication_year=2001)),
        _with_link(lilacs_record("lil-2", "Editorial", publication_year=2002)),
        lilacs_record("lil-2", "Editorial", url_landing="https://example.org/other"),
    ]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records, search=LILACS)
        fresh = await _figures(session_factory, pid)
        await _join_as_before(session_factory, pid)

        for created in (1, 0):
            answers = await import_file(session_factory, pid, records, size=size, search=LILACS)

            assert sum(a.created for a in answers) == created
            assert await _figures(session_factory, pid) == fresh
        events = await ris_events(session_factory, pid)
        kept, lost, second = (
            {e.article_id for e in events if e.event_payload["position"] == n} for n in range(3)
        )
        assert (len(kept), len(lost)) == (1, 1)
        assert second == lost != kept


async def test_two_links_of_one_number_and_title_stay_one_article(
    session_factory: Factory,
) -> None:
    """The article's own number, not the title alone, keeps this join: a new import makes it too."""
    records = [
        lilacs_record("lil-1", "Same", url_landing=f"https://example.org/{n}") for n in range(2)
    ]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records, search=LILACS)
        await run_sql(
            session_factory,
            update(ArticleSyncEvent)
            .where(ArticleSyncEvent.project_id == pid)
            .values(event_payload=ArticleSyncEvent.event_payload.op("-")("titles_compared")),
        )

        [answer] = await import_file(session_factory, pid, records, search=LILACS)

        assert (answer.created, answer.skipped) == (0, 2)


@pytest.mark.parametrize("joined", [False, True], ids=["new-file", "file-joined-before"])
async def test_a_link_an_older_parser_stored_as_pages_contradicts_nothing(
    session_factory: Factory, joined: bool
) -> None:
    """LILACS writes links in SP. The parser that kept them gave the same record other pages."""
    old, new = (
        _with_link(lilacs_record("lil-1", "Same", publication_year=2020, pages=pages))
        for pages in ("https://bvs.example/a.pdf-12", "12")
    )
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [old])
        if joined:  # by the old rule, so in doubt
            await import_file(session_factory, pid, [old], sha=OTHER_SHA, search=LILACS)
            await run_sql(
                session_factory,
                update(ArticleSyncEvent)
                .where(ArticleSyncEvent.project_id == pid)
                .values(event_payload=ArticleSyncEvent.event_payload.op("-")("titles_compared")),
            )
        [article_id] = (await _articles(session_factory, pid)).values()

        [answer] = await import_file(session_factory, pid, [new], sha=OTHER_SHA, search=LILACS)

        assert (answer.created, answer.skipped) == (0, 1)
        assert {e.article_id for e in await ris_events(session_factory, pid)} == {article_id}


@pytest.mark.parametrize("joined", [False, True], ids=["new-file", "file-joined-before"])
async def test_character_references_an_older_parser_stored_contradict_nothing(
    session_factory: Factory, joined: bool
) -> None:
    """In the first author and in the title: this parser decodes both."""
    old, new = (
        _linked(title, authors=[author], publication_year=2020)
        for title, author in (
            ("Caf&eacute; &amp; sleep", "M&uuml;ller, K"),
            ("Café & sleep", "Müller, K"),
        )
    )
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [old])
        if joined:  # by the old rule, so in doubt
            await import_file(session_factory, pid, [old], sha=OTHER_SHA)
            await run_sql(
                session_factory,
                update(ArticleSyncEvent)
                .where(ArticleSyncEvent.project_id == pid)
                .values(event_payload=ArticleSyncEvent.event_payload.op("-")("titles_compared")),
            )
        [article_id] = (await _articles(session_factory, pid)).values()

        [answer] = await import_file(session_factory, pid, [new], sha=OTHER_SHA)

        assert (answer.created, answer.skipped) == (0, 1)
        assert {e.article_id for e in await ris_events(session_factory, pid)} == {article_id}


async def test_without_a_search_the_way_back_adds_to_the_identified(
    session_factory: Factory,
) -> None:
    """Such a file counts the articles it holds, so the old join was never a duplicate."""
    records = [_linked("Kept"), _linked("Lost")]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records)
        fresh = await _figures(session_factory, pid)
        await _join_as_before(session_factory, pid)
        before = await _figures(session_factory, pid)

        await import_file(session_factory, pid, records)

        after = await _figures(session_factory, pid)
        assert (before, after) == (({"ris": 1}, 0), ({"ris": 2}, 0))
        assert after == fresh


async def test_a_file_whose_numbers_change_with_its_source_brings_it_in(
    session_factory: Factory,
) -> None:
    """The events held the site's number and get the PMID, which must not go to the wrong article."""
    records = [_with_link(ris_record("Kept")), _with_link(bvs_medline_record("100", "Lost"))]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records)
        await _join_as_before(session_factory, pid)

        [answer] = await import_file(session_factory, pid, records, search=PUBMED)

        assert (answer.created, answer.skipped) == (1, 1)
        ids = await _articles(session_factory, pid)
        lost = [
            e for e in await ris_events(session_factory, pid) if e.event_payload["position"] == 1
        ]
        assert {(e.article_id, e.source_record_id) for e in lost} == {(ids["Lost"], "100")}
        assert await _figures(session_factory, pid) == ({"pubmed": 2}, 0)


@pytest.mark.parametrize(
    ("kept", "copy"),
    [
        (_linked("Same"), _linked("same.", pages="3")),
        (_linked("Kept", doi="10.1/a"), _linked("Other title", doi="10.1/a")),
        (_linked("Kept", pmid="5"), ris_record("Other title", pmid="5")),
        (embase_record("L1", "Same"), embase_record("L1", "Same", publication_year=2020)),
    ],
    ids=["link-and-title", "doi", "pmid", "record-id"],
)
async def test_a_record_rightly_joined_before_stays_joined(
    session_factory: Factory, kept: RisArticleRecord, copy: RisArticleRecord
) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [kept, copy], search=LILACS)
        await run_sql(
            session_factory,
            update(ArticleSyncEvent)
            .where(ArticleSyncEvent.project_id == pid)
            .values(event_payload=ArticleSyncEvent.event_payload.op("-")("titles_compared")),
        )
        before = await _figures(session_factory, pid)

        [answer] = await import_file(session_factory, pid, [kept, copy], search=LILACS)

        assert (answer.created, answer.skipped) == (0, 2)
        assert await _figures(session_factory, pid) == before


async def test_a_join_of_this_rule_outlives_an_edit_of_the_title(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _add(session_factory, pid, title="Same")
        await import_file(session_factory, pid, [_linked("Same")])
        await run_sql(
            session_factory,
            update(Article).where(Article.project_id == pid).values(title="Edited in prumo"),
        )

        [answer] = await import_file(session_factory, pid, [_linked("Same")])

        assert (answer.created, answer.skipped) == (0, 1)


async def test_an_unfinished_import_brings_in_what_it_had_lost(session_factory: Factory) -> None:
    """Its events were written by the old rule: they are looked at again, not passed over."""
    records = [_linked("Kept"), _linked("Lost"), _linked("Same", pages="1"), _linked("Same")]
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, records, total=5, search=LILACS)
        await _join_as_before(session_factory, pid)

        body = ris_batch(records, total=5)
        again = await send_batch(session_factory, pid, body)
        once_more = await send_batch(session_factory, pid, body)

        assert again == once_more
        assert again.sync_run_id == first.sync_run_id
        assert (again.created, again.skipped) == (3, 1)
        assert await count_rows(session_factory, ArticleSyncEvent, pid) == 4
        assert await count_rows(session_factory, Article, pid) == 3
        assert await _figures(session_factory, pid) == ({"lilacs": 4}, 1)
        async with session_factory() as session:
            run = await session.get(ArticleSyncRun, first.sync_run_id)
        assert run is not None
        assert (run.persisted, run.skipped) == (3, 1)


async def test_the_way_back_also_works_row_by_row(session_factory: Factory) -> None:
    records = [_linked("Kept"), _linked("Lost"), _linked("Refused", publication_year=2**40)]
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, records)
        await _join_as_before(session_factory, pid)

        [answer] = await import_file(session_factory, pid, records)

        assert (answer.created, answer.skipped, len(answer.failed)) == (1, 1, 1)
        assert len({e.article_id for e in await ris_events(session_factory, pid)}) == 3


async def test_the_titles_cost_one_read_whatever_the_batch(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async def statements(size: int, link: str | None) -> int:
        seen: list[str] = []

        def record(*args: Any) -> None:
            seen.append(args[2])

        records = [ris_record(f"r{n}", url_landing=link) for n in range(size)]
        async with throwaway_project(session_factory) as pid, session_factory() as session:
            session.add(Article(project_id=pid, title="Here", url_landing=LINK))
            await session.commit()
            engine = session.get_bind()
            event.listen(engine, "before_cursor_execute", record)
            try:
                result = await ArticleRisImportService(session).import_batch(
                    pid, SEED.primary_profile, ris_batch(records)
                )
            finally:
                event.remove(engine, "before_cursor_execute", record)
        assert result.created == size
        return len(seen)

    without = await statements(10, None)
    assert await statements(10, LINK) == await statements(500, LINK) == without + 1


async def test_a_repeat_in_a_search_run_keeps_its_title_known(session_factory: Factory) -> None:
    """Only a file could join by a link: the events of a run are never in doubt."""
    async with throwaway_project(session_factory) as pid:
        article_id = await _add(session_factory, pid, title="Edited")
        async with session_factory() as session:
            run = ArticleSyncRun(
                project_id=pid,
                requested_by_user_id=SEED.primary_profile,
                source="pubmed",
                status="completed",
                started_at=datetime.now(UTC),
            )
            session.add(run)
            await session.flush()
            session.add(
                ArticleSyncEvent(
                    project_id=pid,
                    sync_run_id=run.id,
                    article_id=article_id,
                    status="duplicate_in_request",
                    processed_at=datetime.now(UTC),
                    event_payload={"title_key": title_key("As the source gave it")},
                )
            )
            await session.commit()

        [answer] = await import_file(session_factory, pid, [_linked("As the source gave it")])

        assert (answer.created, answer.skipped) == (0, 1)
