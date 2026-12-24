"""RIS import service on real Postgres: dedupe, per-row failure isolation, one read per batch."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article import Article
from app.repositories.article_repository import ArticleRepository
from app.schemas.article_import import RisArticleRecord
from app.services.article_ris_import_service import ArticleRisImportService
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import throwaway_project

P = SEED.primary_project


def _record(title: str = "A RIS study", **fields: Any) -> RisArticleRecord:
    return RisArticleRecord(title=title, ris_fields={"TI": [title]}, **fields)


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
    result = await ArticleRisImportService(db_session).import_records(
        P,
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


async def test_match_on_pmid_doi_or_url_is_skipped_and_untouched(db_session: AsyncSession) -> None:
    by_pmid = await _existing(db_session, pmid="111", title="Keep me")
    await _existing(db_session, doi="10.1/x")
    await _existing(db_session, url_landing="https://example.org/p")

    result = await ArticleRisImportService(db_session).import_records(
        P,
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
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("a", doi="10.1/same"), _record("b", doi="10.1/SAME")]
    )

    assert (result.created, result.skipped) == (1, 1)
    assert await _ris_count(db_session) == 1


async def test_the_same_identifier_in_another_project_is_not_a_duplicate(
    db_session: AsyncSession,
) -> None:
    await _existing(db_session, SEED.secondary_project, doi="10.1/shared")

    result = await ArticleRisImportService(db_session).import_records(
        P, [_record(doi="10.1/shared")]
    )

    assert (result.created, result.skipped) == (1, 0)


async def test_blank_title_fails_with_its_index_and_the_rest_persist(
    db_session: AsyncSession,
) -> None:
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("ok one"), _record("   "), _record("ok two")]
    )

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "MISSING_TITLE")]
    assert await _ris_count(db_session) == 2


async def test_a_database_error_on_one_row_is_isolated(db_session: AsyncSession) -> None:
    # 2**40 overflows the INTEGER column: the INSERT itself fails.
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("ok one"), _record("overflow", publication_year=2**40), _record("ok two")]
    )

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "INSERT_FAILED")]
    # The session survived the savepoint rollback.
    assert await _ris_count(db_session) == 2


async def test_a_repeat_of_a_refused_row_is_not_already_there(db_session: AsyncSession) -> None:
    result = await ArticleRisImportService(db_session).import_records(
        P,
        [
            _record("refused", doi="10.1/again", publication_year=2**40),
            _record("accepted", doi="10.1/again"),
        ],
    )

    assert (result.created, result.skipped) == (1, 0)
    assert [(f.index, f.reason) for f in result.failed] == [(0, "INSERT_FAILED")]
    assert await _ris_count(db_session) == 1


async def test_the_batch_match_agrees_with_the_canonical_lookup(db_session: AsyncSession) -> None:
    older, newer = datetime(2020, 1, 1, tzinfo=UTC), datetime(2021, 1, 1, tzinfo=UTC)
    await _existing(db_session, pmid="700", created_at=newer)
    await _existing(db_session, pmid="700", created_at=older)
    await _existing(db_session, doi="HTTPS://doi.org/10.1/X")
    await _existing(db_session, url_landing="https://example.org/u")
    await _existing(db_session, pmid="800", created_at=newer)
    await _existing(db_session, doi="10.1/split", created_at=older)
    keys: list[dict[str, str | None]] = [
        {"pmid": "700", "doi": None, "url_landing": None},
        {"pmid": None, "doi": "10.1/x", "url_landing": None},
        {"pmid": None, "doi": None, "url_landing": "https://example.org/u"},
        {"pmid": "800", "doi": "10.1/split", "url_landing": None},
        {"pmid": "999", "doi": "10.1/split", "url_landing": None},
    ]
    repo = ArticleRepository(db_session)

    index = await repo.identity_index(
        P,
        pmids=[k["pmid"] for k in keys if k["pmid"]],
        dois=[k["doi"] for k in keys if k["doi"]],
        urls=[k["url_landing"] for k in keys if k["url_landing"]],
    )

    for key in keys:
        canonical = await repo.get_by_canonical_identity(P, **key)
        assert canonical is not None, key
        assert index.find(**key) == canonical.id, key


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
                result = await ArticleRisImportService(session).import_records(project_id, records)
            finally:
                event.remove(engine, "before_cursor_execute", record)
        assert result.created == size
        return len(seen)

    assert await statements(10) == await statements(500)


@pytest.mark.parametrize(
    "field",
    [
        {"authors": ["a"] * 5_001},
        {"authors": ["x" * 501]},
        {"keywords": ["k"] * 5_001},
        {"keywords": ["x" * 501]},
        {"ris_fields": {f"T{n}": ["v"] for n in range(201)}},
        {"ris_fields": {"TI": ["x" * 100_001]}},
    ],
)
def test_free_field_caps_are_enforced(field: dict[str, Any]) -> None:
    payload: dict[str, Any] = {"title": "t", "ris_fields": {}, **field}

    record = RisArticleRecord.model_validate(payload)

    assert record.over_cap_fields == [next(iter(field))]


def test_a_fault_other_than_a_cap_is_still_a_validation_error() -> None:
    with pytest.raises(ValidationError):
        RisArticleRecord.model_validate({"title": "t", "ris_fields": {}, "project_id": "smuggled"})
    with pytest.raises(ValidationError):
        RisArticleRecord.model_validate({"title": 3, "ris_fields": {}})
