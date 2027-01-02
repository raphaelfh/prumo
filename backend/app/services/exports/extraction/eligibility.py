"""Which articles an export mode keeps and why it drops the rest (FR-013/014).

One implementation per mode, shared by the build path (descriptors) and the
preview (counts), so the two can never disagree about eligibility.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_workflow import ExtractionReviewerDecision, ExtractionReviewerState
from app.services.current_run import CurrentRunResolver

#: How a file names a reason. Before consensus it says one thing, true for whoever reads the file:
#: how far each article got is in the worklist, which shows each person their own part, and the
#: export dialog counts by that (``HITLExportDialog``).
OMIT_REASON_LABELS: Final[Mapping[str, str]] = {
    "outside_scope": "Outside the chosen articles",
    "no_run": "Not finished yet",
    "pending": "Not finished yet",
    "extract": "Not finished yet",
    "consensus": "Finished, not published yet",
    "cancelled": "Cancelled",
    "no_decisions_from_reviewer": "No answers from this person",
}


@dataclass(frozen=True, slots=True)
class Eligibility:
    """The candidates a mode keeps, why it drops the rest, and the runs it looked at."""

    kept: list[UUID]
    omitted: list[tuple[UUID, str]]
    runs_by_article: Mapping[UUID, ExtractionRun]


async def eligible_consensus(
    db: AsyncSession, *, template_id: UUID, project_id: UUID, candidate_ids: list[UUID]
) -> Eligibility:
    """Finalized articles only; the rest are omitted with their stage (FR-013).

    Each article's current run (``CurrentRunResolver``) on the exported
    template; a run's kind is its template's (composite FK), so the QA
    appraisal export (§7) takes the same finalized-run path.
    """
    if not candidate_ids:
        return Eligibility([], [], {})

    runs_by_article = await CurrentRunResolver(db).current_by_article(
        project_id=project_id, template_id=template_id, article_ids=candidate_ids
    )
    omitted: list[tuple[UUID, str]] = []
    kept: list[UUID] = []
    for aid in candidate_ids:
        run = runs_by_article.get(aid)
        if run is None:
            omitted.append((aid, "no_run"))
            continue
        if run.stage != ExtractionRunStage.FINALIZED.value:
            omitted.append((aid, run.stage))
            continue
        kept.append(aid)
    return Eligibility(kept, omitted, runs_by_article)


async def eligible_single_user(
    db: AsyncSession,
    *,
    template_id: UUID,
    project_id: UUID,
    candidate_ids: list[UUID],
    reviewer_id: UUID,
) -> Eligibility:
    """Articles where the target reviewer has ≥ 1 non-reject decision (FR-014).

    Single-user mode tolerates any non-terminal Run stage (the reviewer
    may have started before consensus). ``cancelled`` runs and articles
    with no decisions from this reviewer, opened or not, are omitted.
    """
    if not candidate_ids:
        return Eligibility([], [], {})

    runs_by_article = await CurrentRunResolver(db).current_by_article(
        project_id=project_id, template_id=template_id, article_ids=candidate_ids
    )

    # Eligibility: at least one non-reject reviewer decision for this
    # reviewer on this run.
    eligible_run_rows = (
        await db.execute(
            select(ExtractionReviewerState.run_id)
            .join(
                ExtractionReviewerDecision,
                ExtractionReviewerState.current_decision_id == ExtractionReviewerDecision.id,
            )
            .where(
                ExtractionReviewerState.reviewer_id == reviewer_id,
                ExtractionReviewerState.run_id.in_([r.id for r in runs_by_article.values()]),
                ExtractionReviewerDecision.decision != "reject",
            )
            .distinct()
        )
    ).all()
    eligible_run_ids: set[UUID] = {row[0] for row in eligible_run_rows}

    omitted: list[tuple[UUID, str]] = []
    kept_article_ids: list[UUID] = []
    for aid in candidate_ids:
        run = runs_by_article.get(aid)
        if run is not None and run.stage == ExtractionRunStage.CANCELLED.value:
            omitted.append((aid, "cancelled"))
            continue
        if run is None or run.id not in eligible_run_ids:
            omitted.append((aid, "no_decisions_from_reviewer"))
            continue
        kept_article_ids.append(aid)

    return Eligibility(kept_article_ids, omitted, runs_by_article)


async def eligible_all_users(
    db: AsyncSession, *, template_id: UUID, project_id: UUID, candidate_ids: list[UUID]
) -> Eligibility:
    """Consensus + finalized articles for All-users mode; earlier
    and cancelled runs are omitted with their stage."""
    if not candidate_ids:
        return Eligibility([], [], {})

    runs_by_article = await CurrentRunResolver(db).current_by_article(
        project_id=project_id, template_id=template_id, article_ids=candidate_ids
    )

    omitted: list[tuple[UUID, str]] = []
    kept_article_ids: list[UUID] = []
    for aid in candidate_ids:
        run = runs_by_article.get(aid)
        if run is None:
            omitted.append((aid, "no_run"))
            continue
        if run.stage in (
            ExtractionRunStage.CANCELLED.value,
            ExtractionRunStage.PENDING.value,
            ExtractionRunStage.EXTRACT.value,
        ):
            # All-users wants cross-reviewer activity; pre-consensus extract
            # runs have none worth exporting.
            omitted.append((aid, run.stage))
            continue
        kept_article_ids.append(aid)

    return Eligibility(kept_article_ids, omitted, runs_by_article)
