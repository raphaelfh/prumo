"""PRISMA identification and screening counts, computed on read.

Nothing here is stored: every figure comes from articles, sync events,
assignments, decisions and rulings. Outcomes come from ``assignment_states``,
never a second derivation. The payload goes to every member, reviewers
included, so a pending record and one in conflict must count identically.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.models.search_run import SearchRun
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.prisma import (
    PrismaCountsRead,
    PrismaExternalGroup,
    PrismaReasonCount,
)
from app.services import study_service
from app.services.external_selection_service import never_enrolled_groups
from app.services.prisma_invariants import invariant_violations
from app.services.screening_outcome import AssignmentState, is_include
from app.services.screening_review_service import assignment_states, full_text_candidates
from app.services.screening_settings import reviewer_count_of
from app.services.search.identified import identified_by_source

PUBMED = "pubmed"
# Events that mean the PMID was found: ``unchanged`` matched an article it had
# nothing to fill on.
_FOUND_STATUSES = ("inserted", "updated", "unchanged")


@dataclass(frozen=True)
class ScreeningBox:
    screened: int
    decided: int
    excluded: int
    excluded_by_reason: dict[str, int]
    excluded_reasons_differ: int
    excluded_without_reason: int
    sought_for_retrieval: int


def screening_box(states: Sequence[AssignmentState]) -> ScreeningBox:
    """Count the screening box; only a state WITH an outcome counts beyond ``screened``.

    A pending and a conflict state have no outcome, so they contribute
    identically (to ``screened`` only).
    """
    by_reason: Counter[str] = Counter()
    decided = excluded = differ = without_reason = sought = 0
    for state in states:
        outcome = state.outcome
        if outcome is None:
            continue
        decided += 1
        if outcome.decision == "exclude":
            excluded += 1
            if outcome.reasons_differ:
                differ += 1
            elif outcome.exclusion_reason:
                by_reason[outcome.exclusion_reason] += 1
            else:
                without_reason += 1
        else:
            sought += 1
    return ScreeningBox(
        screened=len(states),
        decided=decided,
        excluded=excluded,
        excluded_by_reason=dict(by_reason),
        excluded_reasons_differ=differ,
        excluded_without_reason=without_reason,
        sought_for_retrieval=sought,
    )


@dataclass(frozen=True)
class ReportsBox:
    not_retrieved: int
    assessed: int
    excluded_by_reason: dict[str, int]
    included: int
    without_outcome: int


def reports_box(states: Sequence[AssignmentState]) -> ReportsBox:
    """Count the full-text reports box; ``assessed`` is the include and exclude outcomes.

    A pending and a conflict state have no outcome and count identically, as
    ``without_outcome``.
    """
    by_reason: Counter[str] = Counter()
    not_retrieved = included = without_outcome = 0
    for state in states:
        outcome = state.outcome
        if outcome is None:
            without_outcome += 1
        elif outcome.decision == "not_retrieved":
            not_retrieved += 1
        elif is_include(state):
            included += 1
        elif outcome.exclusion_reason:
            by_reason[outcome.exclusion_reason] += 1
    return ReportsBox(
        not_retrieved=not_retrieved,
        assessed=included + sum(by_reason.values()),
        excluded_by_reason=dict(by_reason),
        included=included,
        without_outcome=without_outcome,
    )


def _reason_counts(by_reason: dict[str, int]) -> list[PrismaReasonCount]:
    return [
        PrismaReasonCount(reason=reason, count=count)
        for reason, count in sorted(by_reason.items(), key=lambda i: (-i[1], i[0]))
    ]


async def _records_not_found(db: AsyncSession, project_id: UUID) -> int:
    """Distinct PMIDs of the project's PubMed imports that never found an article.

    Status-based: deleting an article later does not turn its PMID into one. The
    imports of a withdrawn search do not count, neither as found nor as not found.
    """
    pmid = ArticleSyncEvent.event_payload["pmid"].astext
    per_pmid = (
        select(pmid.label("pmid"))
        .select_from(ArticleSyncEvent)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .outerjoin(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.source == PUBMED,
            SearchRun.withdrawn_at.is_(None),
            pmid.is_not(None),
        )
        .group_by(pmid)
        .having(func.bool_and(ArticleSyncEvent.status.not_in(_FOUND_STATUSES)))
        .subquery()
    )
    return int((await db.execute(select(func.count()).select_from(per_pmid))).scalar_one())


async def _reports_fields(
    db: AsyncSession,
    project_id: UUID,
    project_settings: Mapping[str, Any] | None,
    ta_reviewer_count: int | None,
) -> dict[str, Any]:
    """The ``reports_*`` payload fields and the in-progress flag; all ``None`` with full text off."""
    ft_reviewer_count = reviewer_count_of(project_settings, FULL_TEXT)
    if ft_reviewer_count is None:
        return {
            "reports_not_retrieved": None,
            "reports_assessed": None,
            "reports_excluded_by_reason": None,
            "reports_included": None,
            "full_text_in_progress": None,
        }
    snapshots = await assignment_states(
        db, project_id=project_id, phase=FULL_TEXT, reviewer_count=ft_reviewer_count
    )
    box = reports_box([snapshot.state for snapshot in snapshots.values()])
    ready = await full_text_candidates(
        db, project_id=project_id, ta_reviewer_count=ta_reviewer_count
    )
    return {
        "reports_not_retrieved": box.not_retrieved,
        "reports_assessed": box.assessed,
        "reports_excluded_by_reason": _reason_counts(box.excluded_by_reason),
        "reports_included": box.included,
        "full_text_in_progress": box.without_outcome > 0 or len(ready) > 0,
    }


async def prisma_counts(db: AsyncSession, project_id: UUID) -> PrismaCountsRead:
    """The project's PRISMA identification and screening counts.

    ``identified`` counts every project article (enrolled, removed duplicate or
    not enrolled), so ``identified_total == duplicates_removed + other_removed
    + externally_selected + screened`` and
    ``screened_decided == excluded + sought_for_retrieval``. ``identified_by_source``
    counts every project article at least once, so identified >= total always and
    ``duplicates_removed`` is never negative; it is not clamped, so a break of
    that rule shows.
    """
    screening = ScreeningRepository(db)
    enrolled = await screening.count_enrolled(project_id=project_id, phase=TITLE_ABSTRACT)
    total = await screening.count_project_articles(project_id=project_id)
    removed = await screening.count_removed(project_id=project_id)

    identified = await identified_by_source(db, project_id)
    identified_total = sum(item.count for item in identified)

    project = await ProjectRepository(db).get_by_id(project_id)
    project_settings = project.settings if project else None
    ta_reviewer_count = reviewer_count_of(project_settings, TITLE_ABSTRACT)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, reviewer_count=ta_reviewer_count
    )
    ta_states = [snapshot.state for snapshot in snapshots.values()]
    box = screening_box(ta_states)
    ta_decisions = Counter(state.outcome.decision for state in ta_states if state.outcome)
    reports = await _reports_fields(db, project_id, project_settings, ta_reviewer_count)
    groups = await never_enrolled_groups(db, project_id)
    externally_selected = sum(count for _, _, count in groups)

    figure = await study_service.studies_figure(db, project_id, project_settings)

    read = PrismaCountsRead(
        identified=identified,
        identified_total=identified_total,
        duplicates_removed=identified_total - total + removed,
        records_not_found=await _records_not_found(db, project_id),
        other_removed=total - enrolled - removed - externally_selected,
        externally_selected=externally_selected,
        externally_selected_groups=[
            PrismaExternalGroup(source=source, selected_on=on, count=count)
            for source, on, count in groups
        ],
        screened=box.screened,
        screened_decided=box.decided,
        excluded=box.excluded,
        excluded_by_reason=_reason_counts(box.excluded_by_reason),
        excluded_reasons_differ=box.excluded_reasons_differ,
        excluded_without_reason=box.excluded_without_reason,
        sought_for_retrieval=box.sought_for_retrieval,
        ta_included=ta_decisions["include"],
        ta_maybe=ta_decisions["maybe"],
        studies_included=figure.studies_included,
        studies_reconciled_at=figure.reconciled_at,
        studies_reconciled_reports=figure.reports_at_verification,
        studies_current_reports=figure.reports_now,
        invariant_violations=[],
        **reports,
    )
    return read.model_copy(update={"invariant_violations": invariant_violations(read)})
