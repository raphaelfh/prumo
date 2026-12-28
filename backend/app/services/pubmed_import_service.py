"""PubMed import by PMID through the canonical article path.

The loop, its locks and its error codes are ``queued_import_service``'s; here
is what PubMed says of one PMID. An article that has every fill field is
complete, so its PMID is not asked for.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from collections.abc import Mapping, Sequence
from uuid import UUID

from app.core.config import settings
from app.core.error_handler import AppError
from app.core.logging import get_logger
from app.schemas.common import ApiErrorCode
from app.schemas.pubmed_import import PubmedDryRunRead
from app.services.article_source_normalization import (
    PUBMED_FILL_FIELDS,
    normalize_pubmed_record,
)
from app.services.pubmed_client import EFETCH_BATCH_SIZE, PubMedClient, PubMedFetchError
from app.services.queued_import_service import QueuedImportService, ensure_queue_ready

logger = get_logger(__name__)


class NcbiEmailMissingError(AppError):
    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.NCBI_EMAIL_NOT_CONFIGURED.value,
            message="PubMed is not configured on this server.",
            status_code=503,
        )


async def ensure_import_can_start() -> None:
    """503 when PubMed is not configured, then when the queue does not answer."""
    if not (settings.NCBI_EMAIL or "").strip():
        raise NcbiEmailMissingError()
    await ensure_queue_ready()


class PubmedImportService(QueuedImportService[PubMedClient, ET.Element, UUID]):
    """A match is the id of the PMID's article when it had nothing left to fill."""

    source = "pubmed"
    unavailable_code = "NCBI_UNAVAILABLE"
    fetch_error = PubMedFetchError

    async def _ensure_can_start(self) -> None:
        await ensure_import_can_start()

    async def dry_run(self, project_id: UUID, pmids: Sequence[str]) -> PubmedDryRunRead:
        """Count what an import would do; reads the project's articles, writes nothing."""
        distinct = list(dict.fromkeys(pmids))
        already = len(await self._articles.existing_pmids(project_id, distinct))
        return PubmedDryRunRead(
            kind="dry_run",
            received=len(pmids),
            distinct=len(distinct),
            duplicate_in_request=len(pmids) - len(distinct),
            already_in_project=already,
            new=len(distinct) - already,
        )

    async def run_import(
        self,
        *,
        project_id: UUID,
        sync_run_id: UUID,
        pmids: Sequence[str],
        client: PubMedClient,
        batch_size: int = EFETCH_BATCH_SIZE,
    ) -> str | None:
        return await self._import(
            project_id=project_id,
            sync_run_id=sync_run_id,
            ids=pmids,
            client=client,
            batch_size=batch_size,
        )

    async def fetch(self, client: PubMedClient, ids: Sequence[str]) -> Mapping[str, ET.Element]:
        return await client.efetch(ids)

    async def already_complete(self, project_id: UUID, ids: Sequence[str]) -> Mapping[str, UUID]:
        return await self._articles.complete_pmid_matches(project_id, ids, PUBMED_FILL_FIELDS)

    async def write_one(
        self,
        project_id: UUID,
        sync_run_id: UUID,
        record_id: str,
        records: Mapping[str, ET.Element] | None,
        *,
        repeats: int,
        match: UUID | None,
    ) -> None:
        article_id: UUID | None = None
        error_code: str | None = None
        record = records.get(record_id) if records is not None else None
        if match is not None:
            event_status, article_id = "unchanged", match
        elif records is None:
            event_status, error_code = "failed", self.unavailable_code
        elif record is None:
            event_status = "not_found"
        else:
            try:
                canonical = normalize_pubmed_record(record=record)
            except Exception:
                logger.warning(
                    "pubmed_parse_failed",
                    sync_run_id=str(sync_run_id),
                    pmid=record_id,
                    exc_info=True,
                )
                event_status, error_code = "failed", "PARSE_ERROR"
            else:
                article, event_status = await self._articles.fill_only_upsert(
                    project_id=project_id,
                    payload=canonical.article_fields,
                    canonical_identity=canonical.canonical_identity,
                    fill_fields=PUBMED_FILL_FIELDS,
                )
                article_id = article.id

        await self._write_events(
            project_id,
            sync_run_id,
            status=event_status,
            repeats=repeats,
            article_id=article_id,
            error_code=error_code,
            event_payload={"pmid": record_id},
            source_record_id=record_id,
        )

    def _log_fetch_failed(self, sync_run_id: UUID, ids: Sequence[str], exc: Exception) -> None:
        logger.warning(
            "pubmed_efetch_failed",
            sync_run_id=str(sync_run_id),
            pmids=ids,
            error_type=type(exc).__name__,
            reason=str(exc),
        )

    def _log_unavailable(self, sync_run_id: UUID, failed_batches: int, exc: Exception) -> None:
        logger.error(
            "pubmed_import_ncbi_unavailable",
            sync_run_id=str(sync_run_id),
            failed_batches=failed_batches,
            error_type=type(exc).__name__,
            reason=str(exc),
        )
