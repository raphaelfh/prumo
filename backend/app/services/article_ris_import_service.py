"""RIS import through the canonical article path.

The browser parses the file; this service writes the records. Per project it
serializes with the PubMed import's advisory lock (so neither writer can pass
the dedupe check for the same identity while the other is inserting), then
walks the records in chunks of ``CHUNK_SIZE``: one transaction per chunk, one
savepoint per row so a row the database refuses never takes its neighbours
down. A record with a field over its cap (flagged by the schema, never truncated) or
without a title is reported per row and skipped; a file with no importable record
at all is a 422 that names every row. A record matching an article of the project by PMID, DOI or landing URL
(``ArticleRepository.get_by_canonical_identity``, the PubMed lookup) is
skipped and the stored row is left as it is.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.core.logging import get_logger
from app.models.article import Article
from app.repositories.article_repository import ArticleRepository
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportFailure,
    RisImportResult,
)
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_source_normalization import normalize_doi, normalize_url
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK

logger = get_logger(__name__)

CHUNK_SIZE = 100

_IDENTITY_FIELDS = {"title", "pmid", "doi", "url_landing", "ris_fields"}


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


class ArticleRisImportService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._articles = ArticleRepository(db)

    async def import_records(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> RisImportResult:
        created = skipped = 0
        failed: list[RisImportFailure] = []
        for start in range(0, len(records), CHUNK_SIZE):
            await take_advisory_xact_lock(self.db, project_id, PUBMED_IMPORT_LOCK)
            for offset, record in enumerate(records[start : start + CHUNK_SIZE]):
                outcome = await self._write_one(project_id, record)
                if outcome == "created":
                    created += 1
                elif outcome == "skipped":
                    skipped += 1
                else:
                    failed.append(
                        RisImportFailure(
                            index=start + offset,
                            title=record.title.strip(),
                            reason=outcome,
                            fields=record.over_cap_fields,
                        )
                    )
            await self.db.commit()
        if failed and created == 0 and skipped == 0:
            raise ValidationError(
                "No record in the file could be imported",
                details={"failed": [f.model_dump() for f in failed]},
            )
        return RisImportResult(created=created, skipped=skipped, failed=failed)

    async def _write_one(
        self, project_id: UUID, record: RisArticleRecord
    ) -> Literal["created", "skipped", "MISSING_TITLE", "FIELD_TOO_LONG", "INSERT_FAILED"]:
        if record.over_cap_fields:
            return "FIELD_TOO_LONG"
        title = record.title.strip()
        if not title:
            return "MISSING_TITLE"
        pmid, doi, url = (
            _clean(record.pmid),
            normalize_doi(record.doi),
            normalize_url(record.url_landing),
        )
        existing = await self._articles.get_by_canonical_identity(
            project_id, pmid=pmid, doi=doi, url_landing=url
        )
        if existing is not None:
            return "skipped"
        fields = record.model_dump(exclude=_IDENTITY_FIELDS)
        article = Article(
            project_id=project_id,
            title=title,
            pmid=pmid,
            doi=doi,
            url_landing=url,
            ingestion_source="RIS",
            source_payload={"ris_fields": record.ris_fields},
            **fields,
        )
        try:
            async with self.db.begin_nested():
                await self._articles.create(article)
        except SQLAlchemyError:
            logger.warning("ris_import_row_failed", project_id=str(project_id), exc_info=True)
            return "INSERT_FAILED"
        return "created"
