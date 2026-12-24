"""RIS import through the canonical article path.

The browser parses the file; this service writes the records. Per project it
serializes with the PubMed import's advisory lock (so neither writer can pass
the dedupe check for the same identity while the other is inserting), reads the
identities of the whole batch once and inserts the new records with one flush,
in one transaction. When the database refuses that flush, the records are
written one savepoint each, so a refused row never takes its neighbours down.
A record with a field over its cap (flagged by the schema, never truncated) or
without a title is reported per row. A record matching an article of the project,
or an earlier record of the batch, by PMID, DOI or landing URL
(``IdentityIndex``, the order of the PubMed lookup) is skipped and the stored
row is left as it is.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models.article import Article
from app.repositories.article_repository import ArticleRepository, IdentityIndex
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportFailure,
    RisImportFailureReason,
    RisImportResult,
)
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_source_normalization import http_url, normalize_doi, normalize_url
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK

logger = get_logger(__name__)

_NOT_DUMPED = {"title", "pmid", "doi", "url_landing", "url_pdf", "ris_fields"}


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


def _identity(record: RisArticleRecord) -> tuple[str | None, str | None, str | None]:
    """The record's PMID, DOI and landing URL as they are stored and matched."""
    return _clean(record.pmid), normalize_doi(record.doi), normalize_url(record.url_landing)


@dataclass(slots=True)
class RowOutcome:
    status: Literal["inserted", "skipped", "failed"]
    article_id: UUID | None  # the new or the matched article
    reason: RisImportFailureReason | None  # only when failed


def _decide(
    project_id: UUID, record: RisArticleRecord, index: IdentityIndex
) -> tuple[RowOutcome, Article | None]:
    """What becomes of one record, and the article to insert when it is new."""
    if record.over_cap_fields:
        return RowOutcome("failed", None, "FIELD_TOO_LONG"), None
    title = record.title.strip()
    if not title:
        return RowOutcome("failed", None, "MISSING_TITLE"), None
    pmid, doi, url = _identity(record)
    match = index.find(pmid=pmid, doi=doi, url_landing=url)
    if match is not None:
        return RowOutcome("skipped", match, None), None
    article = Article(
        id=uuid4(),
        project_id=project_id,
        title=title,
        pmid=pmid,
        doi=doi,
        url_landing=url,
        url_pdf=http_url(record.url_pdf),
        ingestion_source="RIS",
        source_payload={"ris_fields": record.ris_fields},
        **record.model_dump(exclude=_NOT_DUMPED),
    )
    return RowOutcome("inserted", article.id, None), article


class ArticleRisImportService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._articles = ArticleRepository(db)

    async def import_records(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> RisImportResult:
        await take_advisory_xact_lock(self.db, project_id, PUBMED_IMPORT_LOCK)
        outcomes = await self._write(project_id, records)
        await self.db.commit()
        return RisImportResult(
            created=sum(o.status == "inserted" for o in outcomes),
            skipped=sum(o.status == "skipped" for o in outcomes),
            failed=[
                RisImportFailure(
                    index=position,
                    title=record.title.strip(),
                    reason=outcome.reason,
                    fields=record.over_cap_fields,
                )
                for position, (record, outcome) in enumerate(zip(records, outcomes, strict=True))
                if outcome.reason is not None
            ],
        )

    async def _write(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> list[RowOutcome]:
        """One outcome per record; the new ones are flushed, not committed."""
        index = await self._identity_index(project_id, records)
        outcomes: list[RowOutcome] = []
        new: list[Article] = []
        for record in records:
            outcome, article = _decide(project_id, record, index)
            outcomes.append(outcome)
            if article is not None:
                new.append(article)
                index.add(
                    article.id,
                    pmid=article.pmid,
                    doi=article.doi,
                    url_landing=article.url_landing,
                )
        try:
            async with self.db.begin_nested():
                self.db.add_all(new)
                await self.db.flush()
        except SQLAlchemyError:
            logger.warning("ris_import_batch_retried", project_id=str(project_id), exc_info=True)
            return await self._write_row_by_row(project_id, records)
        return outcomes

    async def _write_row_by_row(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> list[RowOutcome]:
        """A key enters the index only once its article is stored, so a repeat of a
        refused row is not matched to an article that does not exist."""
        index = await self._identity_index(project_id, records)
        outcomes: list[RowOutcome] = []
        for record in records:
            outcome, article = _decide(project_id, record, index)
            if article is not None:
                try:
                    async with self.db.begin_nested():
                        await self._articles.create(article)
                except SQLAlchemyError:
                    logger.warning(
                        "ris_import_row_failed", project_id=str(project_id), exc_info=True
                    )
                    outcome = RowOutcome("failed", None, "INSERT_FAILED")
                else:
                    index.add(
                        article.id,
                        pmid=article.pmid,
                        doi=article.doi,
                        url_landing=article.url_landing,
                    )
            outcomes.append(outcome)
        return outcomes

    async def _identity_index(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> IdentityIndex:
        keys = [_identity(record) for record in records]
        return await self._articles.identity_index(
            project_id,
            pmids={pmid for pmid, _, _ in keys if pmid},
            dois={doi for _, doi, _ in keys if doi},
            urls={url for _, _, url in keys if url},
        )
