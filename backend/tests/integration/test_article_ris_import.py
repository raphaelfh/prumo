"""RIS import service on real Postgres: dedupe, per-row failure isolation, one read per batch,
and a file sent in batches that are safe to send again."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import delete, event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.error_handler import NotFoundError
from app.core.error_handler import ValidationError as AppValidationError
from app.models.article import Article
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.repositories.article_repository import ArticleRepository, ArticleSyncRunRepository
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportFile,
    RisImportRequest,
    RisImportResult,
)
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.search.record_ids import IdentityIndex, known_titles
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import SHA, Factory
from tests.integration.helpers.ris_import import count_rows as _count
from tests.integration.helpers.ris_import import ris_batch as _batch
from tests.integration.helpers.ris_import import ris_events as _events
from tests.integration.helpers.ris_import import ris_record as _record
from tests.integration.helpers.ris_import import send_batch as _send
from tests.integration.helpers.shared_fixtures import throwaway_project

P = SEED.primary_project
U = SEED.primary_profile


async def _import(db: AsyncSession, records: list[RisArticleRecord]) -> RisImportResult:
    return await ArticleRisImportService(db).import_batch(P, U, _batch(records))


def _records(start: int, stop: int, **fields: Any) -> list[RisArticleRecord]:
    return [_record(f"r{n}", **fields) for n in range(start, stop)]


async def _existing(db: AsyncSession, project_id: UUID = P, **fields: Any) -> Article:
    fields.setdefault("title", "Already here")
    article = Article(project_id=project_id, **fields)
    db.add(article)
    await db.flush()
    return article


async def _ris_count(db: AsyncSession, project_id: UUID = P) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(Article)
            .where(Article.project_id == project_id, Article.ingestion_source == "RIS")
        )
    ).scalar_one()


async def test_new_records_are_created_with_provenance(db_session: AsyncSession) -> None:
    result = await _import(
        db_session,
        [_record("One", doi="10.1/ONE", authors=["Doe, J"]), _record("Two", pmid="999")],
    )

    assert (result.created, result.skipped, result.failed) == (2, 0, [])
    row = (
        await db_session.execute(
            select(Article).where(Article.project_id == P, Article.title == "One")
        )
    ).scalar_one()
    assert row.ingestion_source == "RIS"
    assert row.doi == "10.1/one"  # normalised like every other source
    assert row.authors == ["Doe, J"]
    assert row.source_payload == {"ris_fields": {"TI": ["One"]}}


async def test_match_on_pmid_doi_or_link_is_skipped_and_untouched(db_session: AsyncSession) -> None:
    by_pmid = await _existing(db_session, pmid="111", title="Keep me")
    await _existing(db_session, doi="10.1/x")
    await _existing(db_session, url_landing="https://example.org/p", title="Third")

    result = await _import(
        db_session,
        [
            _record("new title", pmid="111"),
            _record("other", doi="https://doi.org/10.1/X"),  # prefix and case differ
            _record("third", url_landing="https://example.org/p/"),  # trailing slash differs
            _record("fresh", doi="10.1/fresh"),
        ],
    )

    assert (result.created, result.skipped, result.failed) == (1, 3, [])
    await db_session.refresh(by_pmid)
    assert by_pmid.title == "Keep me"


async def test_duplicate_inside_one_request_is_skipped(db_session: AsyncSession) -> None:
    result = await _import(
        db_session, [_record("a", doi="10.1/same"), _record("b", doi="10.1/SAME")]
    )

    assert (result.created, result.skipped) == (1, 1)
    assert await _ris_count(db_session) == 1


async def test_the_same_identifier_in_another_project_is_not_a_duplicate(
    db_session: AsyncSession,
) -> None:
    await _existing(db_session, SEED.secondary_project, doi="10.1/shared")

    result = await _import(db_session, [_record(doi="10.1/shared")])

    assert (result.created, result.skipped) == (1, 0)


async def test_blank_title_fails_with_its_index_and_the_rest_persist(
    db_session: AsyncSession,
) -> None:
    result = await _import(db_session, [_record("ok one"), _record("   "), _record("ok two")])

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "MISSING_TITLE")]
    assert await _ris_count(db_session) == 2


async def test_a_database_error_on_one_row_is_isolated(db_session: AsyncSession) -> None:
    # 2**40 overflows the INTEGER column: the INSERT itself fails.
    result = await _import(
        db_session,
        [_record("ok one"), _record("overflow", publication_year=2**40), _record("ok two")],
    )

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "INSERT_FAILED")]
    # The session survived the savepoint rollback.
    assert await _ris_count(db_session) == 2


async def test_a_repeat_of_a_refused_row_is_not_already_there(db_session: AsyncSession) -> None:
    result = await _import(
        db_session,
        [
            _record("refused", doi="10.1/again", publication_year=2**40),
            _record("accepted", doi="10.1/again"),
            _record("accepted repeat", doi="10.1/again"),
        ],
    )

    assert (result.created, result.skipped) == (1, 1)
    assert [(f.index, f.reason) for f in result.failed] == [(0, "INSERT_FAILED")]
    assert await _ris_count(db_session) == 1


async def test_the_batch_match_agrees_with_the_canonical_lookup(db_session: AsyncSession) -> None:
    older, newer = datetime(2020, 1, 1, tzinfo=UTC), datetime(2021, 1, 1, tzinfo=UTC)
    await _existing(db_session, pmid="700", created_at=newer)
    await _existing(db_session, pmid="700", created_at=older)
    await _existing(db_session, doi="HTTPS://doi.org/10.1/X")
    await _existing(db_session, pmid="800", created_at=newer)
    await _existing(db_session, doi="10.1/split", created_at=older)
    keys: list[dict[str, str | None]] = [
        {"pmid": "700", "doi": None},
        {"pmid": None, "doi": "10.1/x"},
        {"pmid": "800", "doi": "10.1/split"},
        {"pmid": "999", "doi": "10.1/split"},
    ]
    repo = ArticleRepository(db_session)

    articles = await repo.sharing_an_identifier(
        P,
        pmids=[k["pmid"] for k in keys if k["pmid"]],
        dois=[k["doi"] for k in keys if k["doi"]],
        urls=[],
    )
    index = IdentityIndex(articles, known_titles(articles, []))

    for key in keys:
        canonical = await repo.get_by_canonical_identity(P, **key)
        assert canonical is not None, key
        assert index.find(_record("Another title", **key)) == canonical.id, key


async def test_statement_count_does_not_grow_with_the_batch(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async def statements(size: int) -> int:
        seen: list[str] = []

        def record(*args: Any) -> None:
            seen.append(args[2])

        records = [
            _record(f"r{n}", pmid=str(n), doi=f"10.1/{n}", url_landing=f"https://example.org/{n}")
            for n in range(size)
        ]
        async with throwaway_project(session_factory) as project_id, session_factory() as session:
            engine = session.get_bind()
            event.listen(engine, "before_cursor_execute", record)
            try:
                result = await ArticleRisImportService(session).import_batch(
                    project_id, U, _batch(records)
                )
            finally:
                event.remove(engine, "before_cursor_execute", record)
        assert result.created == size
        return len(seen)

    assert await statements(10) == await statements(500)


@pytest.mark.parametrize(
    "field",
    [
        {"title": "x" * 5_001},
        {"ris_fields": {f"T{n}": ["v"] for n in range(201)}},
        {"ris_fields": {"TI": ["x" * 100_001]}},
    ],
    ids=["title", "tags", "tag-value"],
)
def test_the_title_and_the_raw_tags_over_their_caps_refuse_the_record(
    field: dict[str, Any],
) -> None:
    record = RisArticleRecord.model_validate({"title": "t", "ris_fields": {}, **field})

    assert (record.refused_fields, record.left_out_fields) == ([next(iter(field))], [])


SCALAR_CAPS = {
    "abstract": 100_000,
    "language": 100,
    "journal_title": 2_000,
    "journal_issn": 100,
    "journal_publisher": 2_000,
    "volume": 100,
    "issue": 100,
    "pages": 100,
    "article_type": 100,
    "doi": 500,
    "pmid": 50,
    "url_landing": 2_000,
    "url_pdf": 2_000,
}


@pytest.mark.parametrize(("name", "cap"), SCALAR_CAPS.items(), ids=list(SCALAR_CAPS))
def test_any_other_field_over_its_cap_is_left_out(name: str, cap: int) -> None:
    tags = {"XX": ["y" * (cap + 1)]} if cap < 100_000 else {}
    payload = {"title": "t", "volume": "7", "ris_fields": tags, name: "x" * (cap + 1)}

    record = RisArticleRecord.model_validate(payload)

    assert (record.refused_fields, record.left_out_fields) == ([], [name])
    assert getattr(record, name) is None
    assert name == "volume" or record.volume == "7"
    assert record.ris_fields == tags
    whole = RisArticleRecord.model_validate({**payload, name: "x" * cap})
    assert whole.left_out_fields == [] and len(getattr(whole, name)) == cap


@pytest.mark.parametrize("name", ["authors", "keywords"])
@pytest.mark.parametrize(
    ("items", "kept"),
    [
        (["a", "x" * 501, "b", "y" * 502], ["a", "b"]),
        (["x" * 501], None),
        (["a"] * 5_001, None),
    ],
    ids=["some-items", "every-item", "too-many"],
)
def test_a_list_loses_only_its_items_over_their_cap(
    name: str, items: list[str], kept: list[str] | None
) -> None:
    record = RisArticleRecord.model_validate({"title": "t", "ris_fields": {}, name: items})

    assert (getattr(record, name), record.left_out_fields) == (kept, [name])


def test_a_wrong_type_behind_a_long_item_is_still_a_validation_error() -> None:
    with pytest.raises(ValidationError):
        RisArticleRecord.model_validate(
            {"title": "t", "ris_fields": {}, "keywords": ["x" * 501, 3]}
        )


def test_a_fault_other_than_a_cap_is_still_a_validation_error() -> None:
    with pytest.raises(ValidationError):
        RisArticleRecord.model_validate({"title": "t", "ris_fields": {}, "project_id": "smuggled"})
    with pytest.raises(ValidationError):
        RisArticleRecord.model_validate({"title": 3, "ris_fields": {}})


async def test_a_lost_answer_then_continue_writes_every_record_once(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        first = await _send(session_factory, pid, _batch(_records(0, 500), total=2_500))
        run_id = first.sync_run_id

        def later(start: int, stop: int) -> RisImportRequest:
            return _batch(_records(start, stop), first=start, run_id=run_id)

        await _send(session_factory, pid, later(500, 700))  # the answer is lost
        kept = [first]
        for start in range(500, 2_500, 500):
            kept.append(await _send(session_factory, pid, later(start, start + 500)))

        async with session_factory() as session:
            titles = (
                await session.execute(select(Article.title).where(Article.project_id == pid))
            ).scalars()
            titles = list(titles)
            run = (
                await session.execute(
                    select(ArticleSyncRun).where(ArticleSyncRun.project_id == pid)
                )
            ).scalar_one()
        assert len(titles) == 2_500 and len(set(titles)) == 2_500
        events = await _events(session_factory, pid)
        assert sorted(e.event_payload["position"] for e in events) == list(range(2_500))
        assert sum(r.created for r in kept) == 2_500  # the resent batch reports all its 500
        assert (run.source, run.status, run.total_received, run.persisted) == (
            "ris",
            "completed",
            2_500,
            2_500,
        )
        assert (run.file_name, run.file_sha256) == ("search.ris", SHA)
        assert list(run.failure_summary["file"]) == ["import_id"]
        assert run.completed_at is not None


async def test_a_one_batch_file_whose_answer_was_lost_is_not_imported_twice(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        body = _batch(_records(0, 300))

        first = await _send(session_factory, pid, body)
        second = await _send(session_factory, pid, body)

        assert second == first and first.created == 300
        assert await _count(session_factory, Article, pid) == 300


async def test_the_same_file_picked_again_goes_on_in_its_unfinished_run(
    session_factory: Factory,
) -> None:
    async with throwaway_project(session_factory) as pid:
        first = await _send(session_factory, pid, _batch(_records(0, 500), total=1_000))
        second = await _send(session_factory, pid, _batch(_records(0, 500), total=1_000))

        assert second.sync_run_id == first.sync_run_id
        assert await _count(session_factory, Article, pid) == 500


@pytest.mark.parametrize("other", [{"sha": "b" * 64}, {"total": 5}])
async def test_an_import_id_sent_with_another_file_opens_a_new_run(
    session_factory: Factory, other: dict[str, Any]
) -> None:
    async with throwaway_project(session_factory) as pid:
        import_id = uuid4()
        first = await _send(
            session_factory, pid, _batch(_records(0, 2), total=4, import_id=import_id)
        )

        second = await _send(
            session_factory,
            pid,
            _batch(_records(2, 4), import_id=import_id, **{"total": 4, **other}),
        )

        assert second.sync_run_id != first.sync_run_id
        assert await _count(session_factory, Article, pid) == 4


async def test_a_resend_keeps_when_the_run_was_completed(session_factory: Factory) -> None:
    async def completed_at() -> datetime | None:
        async with session_factory() as session:
            return (
                await session.execute(
                    select(ArticleSyncRun.completed_at).where(ArticleSyncRun.project_id == pid)
                )
            ).scalar_one()

    async with throwaway_project(session_factory) as pid:
        body = _batch(_records(0, 3))
        await _send(session_factory, pid, body)
        first = await completed_at()

        await _send(session_factory, pid, body)

        assert first is not None
        assert await completed_at() == first


async def test_a_finished_file_imported_again_opens_a_new_run(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        records = [_record(f"r{n}", doi=f"10.1/{n}") for n in range(20)]

        first = await _send(session_factory, pid, _batch(records))
        second = await _send(session_factory, pid, _batch(records))

        assert second.sync_run_id != first.sync_run_id
        assert (second.created, second.skipped) == (0, 20)


async def test_the_same_batch_twice_at_once_writes_once(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        body = _batch(_records(0, 500))

        a, b = await asyncio.gather(
            _send(session_factory, pid, body), _send(session_factory, pid, body)
        )

        assert a == b
        assert await _count(session_factory, Article, pid) == 500
        assert await _count(session_factory, ArticleSyncRun, pid) == 1


async def test_a_refusal_is_reported_again_after_a_resend(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        first = await _send(session_factory, pid, _batch(_records(0, 3), total=7))
        body = _batch(
            [
                _record("ok"),
                _record("   "),
                # over a cap: only validation builds it, as for a parsed request
                RisArticleRecord.model_validate(
                    {"title": "long" * 2_000, "abstract": "x" * 100_001, "ris_fields": {}}
                ),
                _record("t\x00" + "y" * 300, publication_year=2**40),
            ],
            first=3,
            run_id=first.sync_run_id,
        )

        once = await _send(session_factory, pid, body)
        again = await _send(session_factory, pid, body)

        assert once == again
        assert [(f.index, f.reason, f.fields) for f in once.failed] == [
            (4, "MISSING_TITLE", []),
            (5, "FIELD_TOO_LONG", ["title"]),
            (6, "INSERT_FAILED", []),
        ]
        assert once.failed[2].title == ("t" + "y" * 300)[:200]
        assert await _count(session_factory, ArticleSyncEvent, pid) == 7
        async with session_factory() as session:
            run = (
                await session.execute(
                    select(ArticleSyncRun).where(ArticleSyncRun.project_id == pid)
                )
            ).scalar_one()
        assert (run.status, run.persisted, run.skipped, run.failed) == ("completed", 4, 0, 3)


async def test_a_record_without_its_long_fields_is_named_again_after_a_resend(
    session_factory: Factory,
) -> None:
    long = RisArticleRecord.model_validate(
        {
            "title": "long",
            "doi": "10.1/long",
            "pages": "p" * 101,
            "keywords": ["k", "x" * 501],
            "ris_fields": {"SP": ["p" * 101]},
        }
    )
    async with throwaway_project(session_factory) as pid:
        body = _batch([_record("ok"), long, long])

        once = await _send(session_factory, pid, body)
        again = await _send(session_factory, pid, body)

        assert once == again
        # The repeat is a copy: nothing of it is stored, so nothing is left out.
        assert (once.created, once.skipped, once.failed) == (2, 1, [])
        assert [(r.index, r.title, r.fields) for r in once.left_out] == [
            (1, "long", ["keywords", "pages"])
        ]
        async with session_factory() as session:
            row = (
                await session.execute(
                    select(Article).where(Article.project_id == pid, Article.title == "long")
                )
            ).scalar_one()
        assert (row.pages, row.keywords) == (None, ["k"])
        assert row.source_payload == {"ris_fields": {"SP": ["p" * 101]}}


async def test_a_record_refused_before_for_a_secondary_field_comes_in(
    session_factory: Factory,
) -> None:
    """In an unfinished import too, where its refusal is already written."""
    long = RisArticleRecord.model_validate({"title": "long", "pages": "p" * 101, "ris_fields": {}})
    async with throwaway_project(session_factory) as pid:
        await _send(session_factory, pid, _batch([long], total=2))
        async with session_factory() as session:
            await session.execute(delete(Article).where(Article.project_id == pid))
            await session.execute(
                update(ArticleSyncEvent)
                .where(ArticleSyncEvent.project_id == pid)
                .values(
                    status="failed",
                    error_code="FIELD_TOO_LONG",
                    event_payload={"position": 0, "title": "long", "fields": ["pages"]},
                )
            )
            await session.commit()

        answer = await _send(session_factory, pid, _batch([long], total=2))

        assert (answer.created, answer.failed) == (1, [])
        [written] = await _events(session_factory, pid)
        assert (written.status, written.error_code) == ("inserted", None)


@pytest.mark.parametrize("foreign", ["requester", "project", "pubmed_run", "missing"])
async def test_a_batch_joins_only_its_own_ris_run(session_factory: Factory, foreign: str) -> None:
    async with (
        throwaway_project(session_factory) as pid,
        throwaway_project(session_factory) as other,
    ):
        own = await _send(session_factory, pid, _batch(_records(0, 1), total=2))
        target, requester, run_id = pid, U, own.sync_run_id
        if foreign == "requester":
            requester = uuid4()
        elif foreign == "project":
            target = other
        elif foreign == "missing":
            run_id = uuid4()
        else:
            async with session_factory() as session:
                run = await ArticleSyncRunRepository(session).create_run(
                    project_id=pid,
                    requested_by_user_id=U,
                    source="pubmed",
                    source_collection_key=None,
                )
                await session.commit()
                run_id = run.id

        with pytest.raises(NotFoundError):
            await _send(
                session_factory,
                target,
                _batch(_records(1, 2), first=1, run_id=run_id),
                requester=requester,
            )

        assert await _count(session_factory, Article, pid) == 1
        assert await _count(session_factory, Article, other) == 0
        assert await _count(session_factory, ArticleSyncEvent, pid) == 1


async def test_a_batch_past_the_end_of_the_file_is_refused(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        first = await _send(session_factory, pid, _batch(_records(0, 2), total=3))

        with pytest.raises(AppValidationError):
            await _send(
                session_factory,
                pid,
                _batch(_records(2, 4), first=2, run_id=first.sync_run_id),
            )

        assert await _count(session_factory, Article, pid) == 2
        assert await _count(session_factory, ArticleSyncEvent, pid) == 2


@pytest.mark.parametrize("field", ["title", "doi", "pmid", "url_landing"])
async def test_a_nul_refuses_that_record_only(session_factory: Factory, field: str) -> None:
    values = {
        "title": "bad\x00title",
        "doi": "10.1/\x00x",
        "pmid": "1\x002",
        "url_landing": "https://example.org/\x00",
    }
    async with throwaway_project(session_factory) as pid:
        fields = {"title": "bad", field: values[field]}
        body = _batch([_record(**fields), _record("good")])

        result = await _send(session_factory, pid, body)

        assert result.created == 1
        assert [(f.index, f.reason) for f in result.failed] == [(0, "INSERT_FAILED")]


async def test_a_record_whose_article_was_deleted_comes_back(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await _send(session_factory, pid, _batch(_records(0, 500), total=1_000))
        async with session_factory() as session:
            await session.execute(
                delete(Article).where(Article.project_id == pid, Article.title.in_(["r3", "r400"]))
            )
            await session.commit()

        again = await _send(session_factory, pid, _batch(_records(0, 500), total=1_000))

        assert (again.created, again.skipped, again.failed) == (500, 0, [])
        assert await _count(session_factory, Article, pid) == 500
        events = await _events(session_factory, pid)
        assert len(events) == 500 and all(e.article_id is not None for e in events)


async def test_a_resumed_batch_with_deleted_articles_and_a_refused_row(
    session_factory: Factory,
) -> None:
    """The row-by-row fallback on a resumed run, on a session set up like the app's."""
    async with throwaway_project(session_factory) as pid:
        first = await _send(session_factory, pid, _batch(_records(0, 4), total=6))
        async with session_factory() as session:
            await session.execute(
                delete(Article).where(Article.project_id == pid, Article.title.in_(["r1", "r3"]))
            )
            await session.commit()
        body = _batch(
            [*_records(0, 4), _record("refused", publication_year=2**40), _record("r5")], total=6
        )

        async with session_factory(autoflush=False) as session:
            again = await ArticleRisImportService(session).import_batch(pid, U, body)

        assert again.sync_run_id == first.sync_run_id
        assert (again.created, again.skipped) == (5, 0)
        assert [(f.index, f.reason) for f in again.failed] == [(4, "INSERT_FAILED")]
        assert await _count(session_factory, Article, pid) == 5
        events = await _events(session_factory, pid)
        assert sorted(e.event_payload["position"] for e in events) == list(range(6))
        assert [e.event_payload["position"] for e in events if e.article_id is None] == [4]


def test_the_first_batch_shape() -> None:
    record = _record()
    file = RisImportFile(name="a.ris", sha256=SHA, total_records=1, import_id=uuid4())

    for bad in (
        {"first_index": 0},
        {"first_index": 0, "file": file, "sync_run_id": uuid4()},
        {"first_index": 1, "file": file},
        {"first_index": 0, "file": file, "records": [record, record]},
    ):
        with pytest.raises(ValidationError):
            RisImportRequest.model_validate({"records": [record], **bad})
