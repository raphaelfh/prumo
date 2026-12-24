"""Record ids of a RIS import on real Postgres: what is kept, and which row is a record already here."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, event, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.repositories.record_id_repository import RecordIdRepository
from app.schemas.article_import import RisArticleRecord, RisImportResult
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.search.record_ids import record_id
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import (
    SHA,
    Factory,
    count_rows,
    ris_batch,
    ris_events,
    ris_record,
    send_batch,
)
from tests.integration.helpers.screening_fixtures import move_article
from tests.integration.helpers.search_events import add_run
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

OTHER_SHA = "b" * 64
#: Statements of one batch before record ids.
BASE_STATEMENTS = 15


def _embase(number: str, title: str = "An Embase study", **fields: Any) -> RisArticleRecord:
    tags = {"UR": ["https://www.embase.com/record"], "U2": [number]}
    return ris_record(title, tags=tags, **fields)


def _lilacs(number: str, title: str) -> RisArticleRecord:
    return ris_record(title, tags={"DP": ["http://bvsalud.org"], "ID": [number]})


async def _import_file(
    factory: Factory,
    project_id: UUID,
    records: list[RisArticleRecord],
    *,
    sha: str = SHA,
    total: int | None = None,
    size: int = 500,
) -> list[RisImportResult]:
    """A whole file under a new import, in batches of ``size``: one answer per batch."""
    body = ris_batch(records[:size], total=total or len(records), sha=sha)
    answers = [await send_batch(factory, project_id, body)]
    for first in range(size, len(records), size):
        later = ris_batch(records[first : first + size], first=first, run_id=answers[0].sync_run_id)
        answers.append(await send_batch(factory, project_id, later))
    return answers


async def _ids(factory: Factory, project_id: UUID, run_id: UUID) -> list[str | None]:
    """The run's record ids in the order of the file."""
    events = [e for e in await ris_events(factory, project_id) if e.sync_run_id == run_id]
    return [
        e.source_record_id
        for e in sorted(events, key=lambda e: (e.event_payload or {})["position"])
    ]


async def _run_sql(factory: Factory, *statements: Any) -> None:
    async with factory() as session:
        for statement in statements:
            await session.execute(statement)
        await session.commit()


def _forget_ids(project_id: UUID) -> Any:
    """The events as slice `ris` wrote them: no record id, no title key."""
    return (
        update(ArticleSyncEvent)
        .where(ArticleSyncEvent.project_id == project_id)
        .values(
            source_record_id=None,
            event_payload=ArticleSyncEvent.event_payload.op("-")("title_key"),
        )
    )


async def test_exact_events_of_a_file(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as session:
            session.add_all(
                Article(project_id=pid, title=f"Here {n}", doi=f"10.1/{n}") for n in range(3)
            )
            await session.commit()
        records = [
            _embase("L0", "Zero", doi="10.1/0"),
            _embase("L1", "One", doi="10.1/1"),
            _embase("L2", "Two", doi="10.1/2"),
            _embase("L3", "Three"),
            _embase("L4", "Four"),
            _embase("L3", "Three"),  # the repeat, in the second batch
            _embase("L6", "  "),
            _embase("L7", "Seven"),
            _embase("L8", "Eight"),
            _embase("L9", "Nine"),
        ]

        answers = await _import_file(session_factory, pid, records, size=5)

        events = sorted(
            await ris_events(session_factory, pid), key=lambda e: e.event_payload["position"]
        )
        assert [e.status for e in events] == [
            *["skipped"] * 3,
            *["inserted"] * 2,
            "duplicate_in_request",
            "failed",
            *["inserted"] * 3,
        ]
        assert [e.source_record_id for e in events] == [
            *["L0", "L1", "L2", "L3", "L4", "L3", None, "L7", "L8", "L9"]
        ]
        assert events[5].article_id == events[3].article_id
        assert ["title_key" in e.event_payload for e in events] == [n != 6 for n in range(10)]
        assert sum(a.created for a in answers) == 5
        assert sum(a.skipped for a in answers) == 4
        assert sum(len(a.failed) for a in answers) == 1
        async with session_factory() as session:
            run = await session.get(ArticleSyncRun, answers[0].sync_run_id)
        assert run is not None
        assert (run.status, run.persisted, run.skipped, run.failed) == ("completed", 5, 4, 1)


async def test_a_repeat_in_one_batch_is_a_duplicate_too(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        [answer] = await _import_file(session_factory, pid, [_embase("L1"), _embase("L1")])

        assert (answer.created, answer.skipped) == (1, 1)
        statuses = {e.status for e in await ris_events(session_factory, pid)}
        assert statuses == {"inserted", "duplicate_in_request"}


async def test_the_same_id_with_another_title_is_another_article(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        [one] = await _import_file(session_factory, pid, [_lilacs("7", "One title")])
        [two] = await _import_file(
            session_factory, pid, [_lilacs("7", "Another title")], sha=OTHER_SHA
        )

        assert (one.created, two.created) == (1, 1)
        assert await _ids(session_factory, pid, one.sync_run_id) == ["7"]
        assert await _ids(session_factory, pid, two.sync_run_id) == ["7#2"]


@pytest.mark.parametrize("size", [20, 10])
async def test_a_tenth_record_with_one_number_is_recognised(
    session_factory: Factory, size: int
) -> None:
    records = [_lilacs("7", f"Title {n}") for n in range(10)]
    tenth = records[9]
    async with throwaway_project(session_factory) as pid:
        # Its repeat is in the same batch, then in the next one.
        first = await _import_file(session_factory, pid, [*records, tenth], size=size)

        assert (sum(a.created for a in first), sum(a.skipped for a in first)) == (10, 1)
        ids = await _ids(session_factory, pid, first[0].sync_run_id)
        assert ids[:9] == ["7", *(f"7#{n}" for n in range(2, 10))]
        assert ids[9] == ids[10] and (ids[9] or "").startswith("fp:")
        events = await ris_events(session_factory, pid)
        assert [
            (e.event_payload or {})["position"]
            for e in events
            if e.status == "duplicate_in_request"
        ] == [10]

        [again] = await _import_file(session_factory, pid, [tenth], sha=OTHER_SHA)

        assert (again.created, again.skipped) == (0, 1)
        assert await _ids(session_factory, pid, again.sync_run_id) == [ids[9]]
        assert await count_rows(session_factory, Article, pid) == 10


@pytest.mark.parametrize("size", [2, 1])
async def test_two_editorials_in_one_file_are_two_articles(
    session_factory: Factory, size: int
) -> None:
    records = [ris_record("Editorial"), ris_record("Editorial")]
    base = record_id(records[0], "ris")
    async with throwaway_project(session_factory) as pid:
        first = await _import_file(session_factory, pid, records, size=size)

        assert await count_rows(session_factory, Article, pid) == 2
        assert await _ids(session_factory, pid, first[0].sync_run_id) == [base, f"{base}#2"]

        # Another file with both and one more: the two are matched, each to its own article.
        again = await _import_file(
            session_factory, pid, [*records, records[0]], sha=OTHER_SHA, size=size
        )

        assert sum(a.created for a in again) == 1
        matched = {
            e.article_id
            for e in await ris_events(session_factory, pid)
            if e.sync_run_id == again[0].sync_run_id
        }
        assert len(matched) == 3


async def test_batches_out_of_order_lose_no_editorial(session_factory: Factory) -> None:
    editorial = ris_record("Editorial")
    async with throwaway_project(session_factory) as pid:
        for sha, created in ((SHA, 4), (OTHER_SHA, 0)):
            start = ris_batch([ris_record("First")], total=4, sha=sha)
            answers = [await send_batch(session_factory, pid, start)]
            for first in (3, 1, 2):
                later = ris_batch([editorial], first=first, run_id=answers[0].sync_run_id)
                answers.append(await send_batch(session_factory, pid, later))

            assert sum(a.created for a in answers) == created
            assert await count_rows(session_factory, Article, pid) == 4
            ids = await _ids(session_factory, pid, answers[0].sync_run_id)
            assert len(set(ids)) == 4
            matched = {
                e.article_id
                for e in await ris_events(session_factory, pid)
                if e.sync_run_id == answers[0].sync_run_id
            }
            assert len(matched) == 4


@pytest.mark.parametrize("stored", [{"pmid": "5"}, {"doi": "10.1/own"}])
async def test_a_row_is_compared_with_the_article_not_with_the_row_that_matched_it(
    session_factory: Factory, stored: dict[str, str]
) -> None:
    url = "https://example.org/a"
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as session:
            session.add(Article(project_id=pid, title="Own", url_landing=url, **stored))
            await session.commit()
        contradicts = {"pmid": "6"} if "pmid" in stored else {"doi": "10.1/other"}

        [answer] = await _import_file(
            session_factory,
            pid,
            [_embase("L1", url_landing=url), _embase("L1", **contradicts)],
        )

        assert (answer.created, answer.skipped) == (1, 1)
        assert await _ids(session_factory, pid, answer.sync_run_id) == ["L1", "L1#2"]


async def test_a_deleted_editorial_comes_back_under_its_own_id(session_factory: Factory) -> None:
    records = [ris_record("Editorial") for _ in range(3)]
    base = record_id(records[0], "ris")
    async with throwaway_project(session_factory) as pid:
        [first] = await _import_file(session_factory, pid, records, total=4)
        second_article = next(
            e.article_id
            for e in await ris_events(session_factory, pid)
            if e.event_payload["position"] == 1
        )
        await _run_sql(session_factory, delete(Article).where(Article.id == second_article))

        [again] = await _import_file(session_factory, pid, records, total=4)

        assert again.sync_run_id == first.sync_run_id
        assert await count_rows(session_factory, Article, pid) == 3
        assert await _ids(session_factory, pid, first.sync_run_id) == [
            base,
            f"{base}#2",
            f"{base}#3",
        ]


async def test_the_same_file_again_creates_nothing(session_factory: Factory) -> None:
    records = [ris_record("Editorial"), ris_record("Editorial"), ris_record("A letter")]
    async with throwaway_project(session_factory) as pid:

        async def nothing_new() -> None:
            answers = await _import_file(session_factory, pid, records, size=2)
            assert [(a.created, a.skipped) for a in answers] == [(0, 2), (0, 1)]
            assert await count_rows(session_factory, Article, pid) == 3

        await _import_file(session_factory, pid, records, size=2)
        await nothing_new()

        await _run_sql(session_factory, _forget_ids(pid))
        await nothing_new()

        file = {"name": "search.ris", "sha256": SHA, "import_id": str(uuid4())}
        await _run_sql(
            session_factory,
            _forget_ids(pid),
            update(ArticleSyncRun)
            .where(ArticleSyncRun.project_id == pid)
            .values(file_name=None, file_sha256=None, failure_summary={"file": file}),
        )
        await nothing_new()


async def test_positions_are_not_trusted_when_the_record_count_differs(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_file(session_factory, pid, [ris_record("A", doi="10.1/a"), ris_record("B")])
        await _run_sql(session_factory, _forget_ids(pid))

        [answer] = await _import_file(
            session_factory,
            pid,
            [ris_record("C"), ris_record("B"), ris_record("A", doi="10.1/a")],
        )

        # The DOI still answers; nothing else can.
        assert (answer.created, answer.skipped) == (2, 1)


async def test_an_edited_title_is_still_the_same_record(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _import_file(session_factory, pid, [_embase("L1", "As Embase gave it")])
        await _run_sql(
            session_factory,
            update(Article).where(Article.project_id == pid).values(title="Edited in prumo"),
        )

        [answer] = await _import_file(
            session_factory, pid, [_embase("L1", "As Embase gave it")], sha=OTHER_SHA
        )

        assert (answer.created, answer.skipped) == (0, 1)
        assert await count_rows(session_factory, Article, pid) == 1


async def test_a_deleted_article_is_imported_again(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        for sha in (SHA, SHA, OTHER_SHA):
            await _run_sql(session_factory, delete(Article).where(Article.project_id == pid))

            [answer] = await _import_file(session_factory, pid, [_embase("L1")], sha=sha)

            assert answer.created == 1
            assert await _ids(session_factory, pid, answer.sync_run_id) == ["L1"]


async def test_a_moved_article_is_not_seen_here(session_factory: Factory) -> None:
    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as elsewhere,
    ):
        [first] = await _import_file(session_factory, pid, [_embase("L1")])
        [moved] = [e.article_id for e in await ris_events(session_factory, pid)]
        assert moved is not None
        async with session_factory() as session:
            await move_article(session, moved, elsewhere)
            await session.commit()

        [other_file] = await _import_file(session_factory, pid, [_embase("L1")], sha=OTHER_SHA)
        [first_file] = await _import_file(session_factory, pid, [_embase("L1")])

        assert (other_file.created, first_file.created) == (1, 0)
        assert await count_rows(session_factory, Article, pid) == 1
        assert await _ids(session_factory, pid, other_file.sync_run_id) == ["L1"]
        later = [
            e for e in await ris_events(session_factory, pid) if e.sync_run_id != first.sync_run_id
        ]
        assert len(later) == 2 and moved not in {e.article_id for e in later}


async def test_a_row_that_the_database_refuses_leaves_no_id(session_factory: Factory) -> None:
    refused = ris_record("Editorial", authors=["Doe, J"], url_pdf=None, publication_month=2**40)
    accepted = ris_record("Editorial", authors=["Doe, J"])
    base = record_id(accepted, "ris")
    records = [
        refused,
        accepted,
        accepted,
        _embase("L1", publication_month=2**40),
        _embase("L1"),
    ]
    async with throwaway_project(session_factory) as pid:
        [answer] = await _import_file(session_factory, pid, records)

        assert [(f.index, f.reason) for f in answer.failed] == [
            (0, "INSERT_FAILED"),
            (3, "INSERT_FAILED"),
        ]
        assert answer.created == 3
        assert await _ids(session_factory, pid, answer.sync_run_id) == [
            None,
            base,
            f"{base}#2",
            None,
            "L1",
        ]


async def test_a_nul_in_the_sites_number_does_not_refuse_the_batch(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        [answer] = await _import_file(session_factory, pid, [_embase("L\x001"), _embase("L2")])

        assert answer.created == 1
        assert [(f.index, f.reason) for f in answer.failed] == [(0, "INSERT_FAILED")]


async def test_a_batch_adds_at_most_three_statements(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async def statements(size: int) -> int:
        seen: list[str] = []

        def record(*args: Any) -> None:
            seen.append(args[2])

        # Half with the site's number, half told apart by their fingerprint only.
        records = [_embase(f"L{n}", f"r{n}") if n % 2 else ris_record("r") for n in range(size)]
        async with throwaway_project(session_factory) as pid, session_factory() as session:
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

    assert await statements(10) == await statements(500) <= BASE_STATEMENTS + 3


async def test_the_id_lookup_uses_its_index(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    run_id = await add_run(db_session, project_id, "ris")
    article = Article(project_id=project_id, title="Held")
    db_session.add(article)
    await db_session.flush()
    await db_session.execute(
        text(
            "INSERT INTO public.article_sync_events (id, project_id, sync_run_id, article_id,"
            " status, source_record_id, event_payload, processed_at)"
            " SELECT gen_random_uuid(), :pid, :run, :article, 'inserted', 'L' || n,"
            " jsonb_build_object('position', n, 'title_key', left(md5(n::text), 16)), now()"
            " FROM generate_series(1, 100000) AS n"
        ),
        {"pid": project_id, "run": run_id, "article": article.id},
    )
    await db_session.execute(text("ANALYZE public.article_sync_events"))
    ran: list[tuple[str, Any]] = []

    def record(*args: Any) -> None:
        ran.append((args[2], args[3]))

    engine = db_session.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        held = await RecordIdRepository(db_session).held(
            project_id=project_id, source="ris", label="", bases=[f"L{n}" for n in range(1, 501)]
        )
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert len(held) == 500
    [(statement, parameters)] = ran
    connection = await db_session.connection()
    plan = await connection.exec_driver_sql(f"EXPLAIN {statement}", parameters)
    assert "ix_article_sync_events_project_record" in "\n".join(plan.scalars())


async def test_ids_of_another_source_are_not_held(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    article = Article(project_id=project_id, title="Held", doi="HTTPS://doi.org/10.1/X")
    db_session.add(article)
    await db_session.flush()
    for channel, record in (("ris", "L1"), ("ris", "L1#9"), ("ris", "L1#10"), ("pubmed", "L1")):
        db_session.add(
            ArticleSyncEvent(
                project_id=project_id,
                sync_run_id=await add_run(db_session, project_id, channel),
                article_id=article.id,
                status="inserted",
                source_record_id=record,
                event_payload={"title_key": channel},
                processed_at=(await db_session.execute(select(text("now()")))).scalar_one(),
            )
        )
    await db_session.flush()

    held = await RecordIdRepository(db_session).held(
        project_id=project_id, source="ris", label="", bases=["L1"]
    )

    assert {(h.record_id, h.event_title_key, h.doi) for h in held} == {
        ("L1", "ris", "10.1/x"),
        ("L1#9", "ris", "10.1/x"),
    }
