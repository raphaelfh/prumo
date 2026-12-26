"""ClinicalTrials.gov import by study number.

The loop, its locks and its error codes are ``queued_import_service``'s; here
is what the register says of one number. A study is matched only by that
number, held by an article of the project under the register through any
channel, a withdrawn search included; never by title or link, since a paper
with the same link is another record. No text the register or its client gave
goes into a log: counts and the exception type only.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models.article import Article
from app.repositories.article_repository import has_all
from app.repositories.record_id_repository import RecordIdRepository
from app.services.clinicaltrials_client import (
    IDS_PER_FETCH,
    ClinicalTrialsClient,
    RegisterFetchError,
    Study,
)
from app.services.queued_import_service import QueuedImportService
from app.services.search.record_ids import title_key

logger = get_logger(__name__)

_SOURCE = "clinicaltrials"
_FILL_FIELDS = (
    "abstract",
    "publication_year",
    "publication_month",
    "publication_day",
    "url_landing",
)
_STUDY_URL = "https://clinicaltrials.gov/study/"


@dataclass(frozen=True, slots=True)
class RegisterMatch:
    """The project's article that holds a number."""

    article: Article
    record_id: str  # the id it holds in the register, suffixed or not
    title_key: str | None  # of the title the source gave with it
    was_complete: bool = False  # before the fetch, so the number was not asked for

    @property
    def is_complete(self) -> bool:
        """Nothing left to take: every fill field, and the title the source gave."""
        return self.title_key is not None and has_all(self.article, _FILL_FIELDS)


def _article_fields(study: Study) -> dict[str, Any]:
    posted = [int(part) for part in (study.first_posted or "").split("-") if part]
    year, month, day = (*posted, None, None, None)[:3]
    return {
        "title": study.title,
        "abstract": study.summary,
        "publication_year": year,
        "publication_month": month,
        "publication_day": day,
        "url_landing": f"{_STUDY_URL}{study.nct}",
        "ingestion_source": _SOURCE,
    }


class RegisterImportService(QueuedImportService[ClinicalTrialsClient, Study, RegisterMatch]):
    source = _SOURCE
    unavailable_code = "REGISTER_UNAVAILABLE"
    fetch_error = RegisterFetchError

    def __init__(self, db: AsyncSession) -> None:
        super().__init__(db)
        self._record_ids = RecordIdRepository(db)

    async def run_import(
        self,
        *,
        project_id: UUID,
        sync_run_id: UUID,
        ids: Sequence[str],
        client: ClinicalTrialsClient,
        batch_size: int = IDS_PER_FETCH,
    ) -> str | None:
        return await self._import(
            project_id=project_id,
            sync_run_id=sync_run_id,
            ids=ids,
            client=client,
            batch_size=batch_size,
        )

    async def fetch(self, client: ClinicalTrialsClient, ids: Sequence[str]) -> Mapping[str, Study]:
        return await client.studies(ids)

    async def _matches(self, project_id: UUID, ids: Sequence[str]) -> dict[str, RegisterMatch]:
        """Each number's match as it is stored now: the oldest article that holds it."""
        held = await self._record_ids.held(
            project_id=project_id, source=_SOURCE, label="", bases=ids
        )
        articles = {
            article.id: article
            for article in await self._articles.get_by_ids(
                list({one.article_id for one in held}), project_id, fresh=True
            )
        }
        matches: dict[str, RegisterMatch] = {}
        # Oldest event first, so a later title key replaces an earlier one.
        for one in held:
            article = articles.get(one.article_id)
            if article is None:
                continue
            nct = one.record_id.split("#", 1)[0]
            match = matches.get(nct)
            if match is None or (article.created_at, article.id) < (
                match.article.created_at,
                match.article.id,
            ):
                matches[nct] = RegisterMatch(article, one.record_id, one.event_title_key)
            elif match.article.id == article.id and one.event_title_key is not None:
                matches[nct] = RegisterMatch(article, match.record_id, one.event_title_key)
        return matches

    async def already_complete(
        self, project_id: UUID, ids: Sequence[str]
    ) -> Mapping[str, RegisterMatch]:
        matches = await self._matches(project_id, ids)
        return {nct: match for nct, match in matches.items() if match.is_complete}

    async def matches_under_lock(
        self, project_id: UUID, ids: Sequence[str], complete: Mapping[str, RegisterMatch]
    ) -> Mapping[str, RegisterMatch]:
        """Read again: an article can be deleted, moved or emptied while the register answers.

        A number left out of the request keeps a match only if it is complete still.
        """
        matches = await self._matches(project_id, ids)
        for nct in complete:
            match = matches.get(nct)
            if match is not None and match.is_complete:
                matches[nct] = RegisterMatch(
                    match.article, match.record_id, match.title_key, was_complete=True
                )
            else:
                matches.pop(nct, None)
        return matches

    async def write_one(
        self,
        project_id: UUID,
        sync_run_id: UUID,
        record_id: str,
        records: Mapping[str, Study] | None,
        *,
        repeats: int,
        match: RegisterMatch | None,
    ) -> None:
        article_id: UUID | None = None
        error_code: str | None = None
        key: str | None = None
        held_id = record_id
        study = records.get(record_id) if records is not None else None
        if match is not None and match.was_complete:
            event_status, article_id = "unchanged", match.article.id
            key, held_id = match.title_key, match.record_id
        elif records is None:
            event_status, error_code = "failed", self.unavailable_code
        elif study is None:
            event_status = "not_found"
        elif study.title is None:
            event_status, error_code = "failed", "PARSE_ERROR"
        else:
            article, event_status = await self._articles.fill_or_create(
                match.article if match else None,
                project_id=project_id,
                payload=_article_fields(study),
                fill_fields=_FILL_FIELDS,
            )
            article_id, key = article.id, title_key(study.title)
            if match is not None:
                held_id = match.record_id

        await self._write_events(
            project_id,
            sync_run_id,
            status=event_status,
            repeats=repeats,
            article_id=article_id,
            error_code=error_code,
            event_payload={"nct": record_id} | ({"title_key": key} if key else {}),
            source_record_id=held_id,
        )

    def _log_fetch_failed(self, sync_run_id: UUID, ids: Sequence[str], exc: Exception) -> None:
        logger.warning(
            "register_import.fetch_failed",
            sync_run_id=str(sync_run_id),
            count=len(ids),
            error_type=type(exc).__name__,
        )

    def _log_unavailable(self, sync_run_id: UUID, failed_batches: int, exc: Exception) -> None:
        logger.error(
            "register_import.unavailable",
            sync_run_id=str(sync_run_id),
            failed_batches=failed_batches,
            error_type=type(exc).__name__,
        )
