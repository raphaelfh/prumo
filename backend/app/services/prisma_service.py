"""PRISMA identification and screening counts, computed on read.

Nothing here is stored: every figure comes from articles, sync events,
assignments, decisions and rulings. Outcomes come from ``assignment_states``,
never a second derivation. The payload goes to every member, reviewers
included, so a pending record and one in conflict must count identically.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.models.search_run import SearchRun
from app.repositories.article_repository import asked_id
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.prisma import (
    PrismaCountsRead,
    PrismaExternalGroup,
    PrismaReasonCount,
    PrismaSourceCount,
)
from app.services import study_service
from app.services.external_selection_service import (
    SelectedOutside,
    active_ids,
    selected_outside,
    unanswered_count,
)
from app.services.prisma_invariants import invariant_violations
from app.services.screening_assignment_states import assignment_states
from app.services.screening_outcome import AssignmentState, is_include
from app.services.screening_policy import ProjectPolicy, load_policy, screening_began_at
from app.services.screening_review_service import included_article_ids
from app.services.search.identified import identified_by_source

PUBMED = "pubmed"
# Events that mean the PMID was found: ``unchanged`` matched an article it had
# nothing to fill on.
_FOUND_STATUSES = ("inserted", "updated", "unchanged")


@dataclass(frozen=True)
class ScreeningBox:
    decided: int
    excluded: int
    excluded_by_automation: int
    kept_by_automation: int
    excluded_by_reason: dict[str, int]
    excluded_reasons_differ: int
    excluded_without_reason: int
    sought_for_retrieval: int


def screening_box(states: Sequence[AssignmentState]) -> ScreeningBox:
    """Count the outcomes of the screening box; only a state WITH an outcome counts.

    A pending and a conflict state have no outcome, so they contribute nothing alike. What the
    AI excluded alone has no reason of a person: it is counted apart, as PRISMA 2020 asks.
    """
    by_reason: Counter[str] = Counter()
    decided = excluded = differ = without_reason = sought = 0
    by_automation: Counter[str] = Counter()
    for state in states:
        outcome = state.outcome
        if outcome is None:
            continue
        decided += 1
        if outcome.kind == "ai":
            by_automation[outcome.decision] += 1
        if outcome.decision == "exclude":
            excluded += 1
            if outcome.kind == "ai":
                continue
            if outcome.reasons_differ:
                differ += 1
            elif outcome.exclusion_reason:
                by_reason[outcome.exclusion_reason] += 1
            else:
                without_reason += 1
        else:
            sought += 1
    return ScreeningBox(
        decided=decided,
        excluded=excluded,
        excluded_by_automation=by_automation["exclude"],
        kept_by_automation=by_automation["include"],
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
    events = (
        select(asked_id().label("pmid"), ArticleSyncEvent.status)
        .select_from(ArticleSyncEvent)
        .join(ArticleSyncRun, ArticleSyncRun.id == ArticleSyncEvent.sync_run_id)
        .outerjoin(SearchRun, SearchRun.id == ArticleSyncRun.search_run_id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.source == PUBMED,
            SearchRun.withdrawn_at.is_(None),
        )
        .subquery()
    )
    # Grouped outside: the id is an expression, and Postgres cannot tell its two copies are one.
    per_pmid = (
        select(events.c.pmid)
        .where(events.c.pmid.is_not(None))
        .group_by(events.c.pmid)
        .having(func.bool_and(events.c.status.not_in(_FOUND_STATUSES)))
        .subquery()
    )
    return int((await db.execute(select(func.count()).select_from(per_pmid))).scalar_one())


async def _reports_fields(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy
) -> dict[str, Any]:
    """The ``reports_*`` payload fields and the in-progress flag; all ``None`` with full text off."""
    if not policy.has_full_text:
        return {
            "reports_not_retrieved": None,
            "reports_assessed": None,
            "reports_excluded_by_reason": None,
            "reports_included": None,
            "full_text_in_progress": None,
        }
    snapshots = await assignment_states(db, project_id=project_id, phase=FULL_TEXT, policy=policy)
    box = reports_box([snapshot.state for snapshot in snapshots.values()])
    return {
        "reports_not_retrieved": box.not_retrieved,
        "reports_assessed": box.assessed,
        "reports_excluded_by_reason": _reason_counts(box.excluded_by_reason),
        "reports_included": box.included,
        "full_text_in_progress": box.without_outcome > 0,
    }


@dataclass(frozen=True, slots=True)
class Identification:
    """THE identification figures, also of the Overview: ``identified_total`` is what the
    searches and imports found, ``removed`` the copies removed after they came in, and
    ``duplicates_removed`` those with the ones that an import merged."""

    by_source: list[PrismaSourceCount]
    identified_total: int
    total: int
    """Every article of the project, removed copies included."""
    removed: int

    @property
    def duplicates_removed(self) -> int:
        return self.identified_total - self.total + self.removed


async def identification(db: AsyncSession, project_id: UUID) -> Identification:
    screening = ScreeningRepository(db)
    total = await screening.count_project_articles(project_id=project_id)
    removed = await screening.count_removed(project_id=project_id)
    by_source = await identified_by_source(db, project_id)
    return Identification(by_source, sum(item.count for item in by_source), total, removed)


async def prisma_counts(db: AsyncSession, project_id: UUID) -> PrismaCountsRead:
    """The project's PRISMA identification and screening counts.

    ``identified`` counts every project article (with a record, removed duplicate or
    without), so ``identified_total == duplicates_removed + other_removed
    + externally_selected + screened + not_yet_screened``, where ``screened`` are the
    records with an answer, a ruling or an outcome of the AI alone, ``not_yet_screened`` is 0 until screening began, and
    ``screened_decided == excluded + sought_for_retrieval``. ``identified_by_source``
    counts every project article at least once, so identified >= total always and
    ``duplicates_removed`` is never negative; it is not clamped, so a break of
    that rule shows.
    """
    found = await identification(db, project_id)

    project = await ProjectRepository(db).get_by_id(project_id)
    project_settings = project.settings if project else None
    policy = await load_policy(db, project_id)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy
    )
    screened = {aid for aid, snap in snapshots.items() if snap.decisions or snap.ruling or snap.ai}
    selected = set(await active_ids(db, project_id))
    not_yet_screened = sum(
        1
        for aid, snap in snapshots.items()
        if aid not in screened and snap.article_id not in selected
    )
    began = await screening_began_at(db, project_id) is not None
    if not began:
        not_yet_screened = 0  # it does not screen, so nothing waits for it
    ta_states = [snapshot.state for snapshot in snapshots.values()]
    box = screening_box(ta_states)
    ta_decisions = Counter(state.outcome.decision for state in ta_states if state.outcome)
    reports = await _reports_fields(db, project_id, policy)
    kept_by_ai = [snap.article_id for snap in snapshots.values() if snap.ai is not None]
    externally_selected = await unanswered_count(db, project_id, but=kept_by_ai)
    outside = SelectedOutside()
    if selected:
        included = await included_article_ids(db, project_id, policy=policy)
        outside = await selected_outside(db, project_id, included=included.ids)

    figure = await study_service.studies_figure(db, project_id, project_settings)

    read = PrismaCountsRead(
        identified=found.by_source,
        identified_total=found.identified_total,
        duplicates_removed=found.duplicates_removed,
        records_not_found=await _records_not_found(db, project_id),
        other_removed=found.total
        - len(screened)
        - not_yet_screened
        - found.removed
        - externally_selected,
        externally_selected=externally_selected,
        selected_outside=len(outside.ids),
        selected_outside_groups=[
            PrismaExternalGroup(source=source, selected_on=on, count=count)
            for source, on, count in outside.groups
        ],
        screening_began=began,
        screened=len(screened),
        not_yet_screened=not_yet_screened,
        screened_decided=box.decided,
        excluded=box.excluded,
        excluded_by_automation=box.excluded_by_automation,
        kept_by_automation=box.kept_by_automation,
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
