"""Duplicates (spec §8.3): the read (open and resolved pairs) and the verdicts write."""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import ArticleDuplicatePair
from app.repositories.duplicate_repository import (
    CandidateSource,
    DuplicateRepository,
    LatestVerdict,
)
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.duplicates import (
    DuplicatePair,
    DuplicatesRead,
    DuplicateTier,
    DuplicateVerdictCreate,
    DuplicateVerdictsResult,
    MatchLabel,
)
from app.services.article_read_service import owned_articles
from app.services.duplicate_check_service import CLOSING, DuplicateCheckService, enroll_kept
from app.services.duplicate_rules import (
    BASIS,
    Finding,
    FoundPair,
    classify,
    suggest_kept,
    waiting_pairs,
)
from app.services.profile_names import profile_names
from app.services.screening_config_service import ProjectNotFoundError
from app.services.screening_errors import ScreeningStateError

# The least a recorded basis says of a pair.
_LABEL_OF: dict[str, MatchLabel] = {"pmid": "pmid", "doi": "doi_only", "title": "similar_title"}


class DuplicateService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = DuplicateRepository(db)

    async def read(self, project_id: UUID) -> DuplicatesRead:
        # The check first: once it reads done, the pairs read after it are the ones it left.
        check = await DuplicateCheckService(self.db).read(project_id)
        stored = await self.repo.stored_pairs(project_id=project_id)
        latest = await self.repo.latest_verdicts(project_id=project_id)
        resolved = sorted(
            (v for v in latest if v.verdict in CLOSING),
            key=lambda v: (v.created_at, str(v.article_id), str(v.kept_article_id)),
            reverse=True,
        )
        closed = {_ends(v) for v in resolved}
        waiting, sources = await self._waiting(project_id, stored, closed)
        ids = list(frozenset().union(*closed, *(_ends(p) for p in waiting)))
        sides = await self.repo.compare_fields(project_id=project_id, article_ids=ids)
        authors = {v.decided_by for v in resolved if v.decided_by}
        names = await profile_names(self.db, authors) if authors else {}

        open_read: list[DuplicatePair] = []
        for p in waiting:
            open_read.append(
                DuplicatePair(
                    article_id=p.article_id,
                    kept_article_id=p.kept_article_id,
                    tier=_tier(p.finding),
                    basis=BASIS[p.finding.label],
                    match_label=p.finding.label,
                    removed=sides[p.article_id],
                    kept=sides[p.kept_article_id],
                )
            )
        resolved_read: list[DuplicatePair] = []
        for v in resolved:
            found = classify(sources[v.article_id], sources[v.kept_article_id])
            resolved_read.append(
                DuplicatePair.model_validate(
                    {
                        "article_id": v.article_id,
                        "kept_article_id": v.kept_article_id,
                        "tier": _tier(found) if found else None,
                        "basis": v.basis,
                        "match_label": found.label if found else None,
                        "removed": sides[v.article_id],
                        "kept": sides[v.kept_article_id],
                        "verdict": v.verdict,
                        "rule": v.rule,
                        "decided_by_name": names.get(v.decided_by) if v.decided_by else None,
                        "created_at": v.created_at,
                    }
                )
            )
        return DuplicatesRead(check=check, open=open_read, resolved=resolved_read)

    async def _waiting(
        self,
        project_id: UUID,
        stored: Sequence[ArticleDuplicatePair],
        closed: set[frozenset[UUID]],
    ) -> tuple[list[FoundPair], dict[UUID, CandidateSource]]:
        """The pairs that wait for a person now, as the next check would store them, and the
        records of every ``stored`` and ``closed`` pair.

        The keeper is asked again: a record answered since the check is the one to keep.
        """
        # A removed record's keeper is among them: its removal is a closed pair.
        ids = list(frozenset().union(*closed, *(_ends(p) for p in stored)))
        sources = {
            s.article_id: s
            for s in await self.repo.article_sources(project_id=project_id, article_ids=ids)
        }
        waiting = waiting_pairs(
            sources,
            [FoundPair(p.article_id, p.kept_article_id, _stored_finding(p)) for p in stored],
            removed_into=await self.repo.removed_into(project_id=project_id),
            closed=closed,
        )
        return waiting, sources

    async def write_verdicts(
        self, project_id: UUID, user_id: UUID, items: Sequence[DuplicateVerdictCreate]
    ) -> DuplicateVerdictsResult:
        """Apply the rulings in order, under the project lock; any refusal raises (no partial write).

        Each item reads the state this batch's earlier rows left (every insert
        is flushed). A ``duplicate`` whose removed side is already removed and a
        ``cleared`` on a pair with no open ruling are skipped, not counted. A ruling
        deletes no waiting pair (the read filters); ``cleared`` stores the pair again when
        no check left it waiting, as after a rule removed it.
        """
        if await ProjectRepository(self.db).lock_for_update(project_id) is None:
            raise ProjectNotFoundError
        ids = await owned_articles(
            self.db,
            project_id=project_id,
            article_ids=[i for item in items for i in (item.article_id, item.kept_article_id)],
        )
        sources = {
            s.article_id: s
            for s in await self.repo.article_sources(project_id=project_id, article_ids=ids)
        }
        pairs = await self.repo.stored_pairs(project_id=project_id)
        latest_verdicts = await self.repo.latest_verdicts(project_id=project_id)
        closed = {_ends(v) for v in latest_verdicts if v.verdict in CLOSING}
        waiting, _ = await self._waiting(project_id, pairs, closed)
        stored = {_ends(p): _stored_finding(p) for p in pairs}
        shown = {_ends(p): p.finding for p in waiting}
        written = enrolled_kept = 0
        for item in items:
            copy, kept = sources[item.article_id], sources[item.kept_article_id]
            # A pair may wait through a removed copy, its own records sharing nothing.
            ends = _ends(item)
            finding = classify(copy, kept) or shown.get(ends) or stored.get(ends)
            if item.verdict == "cleared":
                latest = await self.repo.latest_pair_verdict(
                    project_id=project_id,
                    article_id=item.article_id,
                    other_article_id=item.kept_article_id,
                )
                if latest is None or latest.verdict not in CLOSING:
                    continue
                basis = latest.basis
                finding = finding or _ruled_finding(latest)
                if finding is not None and ends not in stored:
                    kept_id = suggest_kept(copy, kept)
                    await self.repo.add_waiting(
                        ArticleDuplicatePair(
                            project_id=project_id,
                            article_id=next(iter(ends - {kept_id})),
                            kept_article_id=kept_id,
                            certain=finding.certain,
                            label=finding.label,
                            score=finding.score,
                        )
                    )
                    stored[ends] = finding
            else:
                basis = "manual" if finding is None else BASIS[finding.label]
            if item.verdict == "duplicate":
                if not await self._may_remove(project_id, item):
                    continue
                enrolled_kept += await enroll_kept(
                    self.db,
                    project_id=project_id,
                    pairs=[(item.article_id, item.kept_article_id)],
                    enrolled_by=user_id,
                )
            await self.repo.add_verdict(
                project_id=project_id,
                article_id=item.article_id,
                kept_article_id=item.kept_article_id,
                verdict=item.verdict,
                basis=basis,
                decided_by=user_id,
            )
            written += 1
        return DuplicateVerdictsResult(written=written, enrolled_kept=enrolled_kept)

    async def _may_remove(self, project_id: UUID, item: DuplicateVerdictCreate) -> bool:
        """False when the removed side is already removed; raises on a refused removal."""
        removed = await ScreeningRepository(self.db).removed_among(
            project_id=project_id, article_ids=[item.article_id, item.kept_article_id]
        )
        if item.article_id in removed:
            return False
        if item.kept_article_id in removed:
            raise ScreeningStateError(
                ApiErrorCode.DUPLICATE_KEPT_IS_REMOVED,
                "The record to keep was already removed as a duplicate.",
            )
        if await self.repo.has_refusing_work(project_id=project_id, article_ids=[item.article_id]):
            raise ScreeningStateError(
                ApiErrorCode.DUPLICATE_HAS_REVIEW_WORK,
                "The record to remove has full-text or extraction work.",
            )
        return True


def _ends(
    pair: LatestVerdict | ArticleDuplicatePair | FoundPair | DuplicateVerdictCreate,
) -> frozenset[UUID]:
    return frozenset({pair.article_id, pair.kept_article_id})


def _stored_finding(pair: ArticleDuplicatePair) -> Finding:
    return Finding(pair.certain, cast(MatchLabel, pair.label), pair.score)


def _tier(finding: Finding) -> DuplicateTier:
    return "exact" if finding.certain else "possible"


def _ruled_finding(verdict: LatestVerdict) -> Finding | None:
    """Why a ruled pair was one, when its records alone no longer say; ``None`` for ``manual``."""
    if verdict.rule is not None:
        return Finding(True, cast(MatchLabel, verdict.rule), verdict.score or 0.0)
    label = _LABEL_OF.get(verdict.basis)
    return None if label is None else Finding(False, label, 0.0)
