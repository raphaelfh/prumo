"""RIS import service on real Postgres: dedupe, per-row failure isolation, chunked commits."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.schemas.article_import import RisArticleRecord
from app.services import article_ris_import_service as service_module
from app.services.article_ris_import_service import ArticleRisImportService
from tests.integration.conftest import SEED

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


async def test_chunks_commit_independently(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "CHUNK_SIZE", 2)
    commits: list[int] = []

    async def spy() -> None:
        # The SAVEPOINT-isolated session cannot open a row savepoint after a real
        # commit, so the spy counts the commit and flushes instead.
        commits.append(1)
        await db_session.flush()

    monkeypatch.setattr(db_session, "commit", spy)

    result = await ArticleRisImportService(db_session).import_records(
        P, [_record(f"chunked {n}") for n in range(5)]
    )

    assert result.created == 5
    assert len(commits) == 3  # 2 + 2 + 1


@pytest.mark.parametrize(
    "field",
    [
        {"authors": ["a"] * 201},
        {"authors": ["x" * 501]},
        {"keywords": ["k"] * 201},
        {"keywords": ["x" * 501]},
        {"ris_fields": {f"T{n}": ["v"] for n in range(101)}},
        {"ris_fields": {"TI": ["x" * 5001]}},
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
