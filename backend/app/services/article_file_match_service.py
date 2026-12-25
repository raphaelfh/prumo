"""Match picked PDFs to full-text reports by exact DOI or PMID (spec 5.5). Reads only, no commit."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT
from app.repositories.screening_repository import IdentityRow, ScreeningRepository
from app.schemas.article_file_match import (
    FileMatchCandidate,
    FileMatchItem,
    FileMatchResult,
    FileMatchStatus,
    MatchFilesResult,
)
from app.services.article_source_normalization import normalize_doi
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy

_DOI_URL_PREFIXES = ("http://dx.doi.org/", "https://dx.doi.org/", "http://doi.org/")


def _doi_key(value: str | None) -> str | None:
    """Lower-cased DOI without whitespace or a ``doi:`` / ``doi.org`` URL prefix."""
    cleaned = (value or "").strip().lower()
    for prefix in _DOI_URL_PREFIXES:
        cleaned = cleaned.removeprefix(prefix)
    return (normalize_doi(cleaned) or "").strip() or None


def _pmid(value: str | None) -> str | None:
    cleaned = (value or "").strip()
    return cleaned if cleaned.isdigit() else None


class ArticleFileMatchService:
    def __init__(self, db: AsyncSession) -> None:
        self._db = db
        self._screening = ScreeningRepository(db)

    async def match(self, project_id: UUID, files: Sequence[FileMatchItem]) -> MatchFilesResult:
        wanted = [(_doi_key(f.doi), _pmid(f.pmid)) for f in files]
        full_text = await assignment_states(
            self._db,
            project_id=project_id,
            phase=FULL_TEXT,
            policy=await load_policy(self._db, project_id),
        )
        rows = await self._screening.full_text_identity_rows(
            project_id=project_id,
            assignment_ids=list(full_text),
            doi_keys=sorted({doi for doi, _ in wanted if doi}),
            pmids=sorted({pmid for _, pmid in wanted if pmid}),
        )
        position = {row.article_id: n for n, row in enumerate(rows)}
        by_doi: dict[str, list[IdentityRow]] = defaultdict(list)
        by_pmid: dict[str, list[IdentityRow]] = defaultdict(list)
        for row in rows:
            if row.doi_key:
                by_doi[row.doi_key].append(row)
            if row.pmid:
                by_pmid[row.pmid].append(row)
        results = []
        for index, (item, (doi, pmid)) in enumerate(zip(files, wanted, strict=True)):
            hits = {
                r.article_id: r for r in (by_doi.get(doi or "", []) + by_pmid.get(pmid or "", []))
            }
            candidates = [
                FileMatchCandidate(article_id=r.article_id, title=r.title, has_main=r.has_main)
                for r in sorted(hits.values(), key=lambda r: position[r.article_id])
            ]
            status: FileMatchStatus = (
                "unmatched"
                if not candidates
                else "matched"
                if len(candidates) == 1
                else "ambiguous"
            )
            results.append(
                FileMatchResult(
                    index=index, filename=item.filename, status=status, candidates=candidates
                )
            )
        return MatchFilesResult(results=results)
