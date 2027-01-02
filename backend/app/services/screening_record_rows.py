"""The rows of the records list, built from states already loaded; no database access.

Of another reviewer only the outcome leaves here, and their answer and name on a row the
caller reads as ``conflict``.
"""

from __future__ import annotations

from uuid import UUID

from app.repositories.screening_repository import RecordSource
from app.schemas.screening import (
    ScreeningAiDecisionRead,
    ScreeningPhase,
    ScreeningRecordRow,
    ScreeningRecordStatus,
    ScreeningSecondLook,
    ScreeningSecondLookAnswer,
    ScreeningSecondLookReason,
)
from app.services.screening_assignment_states import AssignmentSnapshot
from app.services.screening_outcome import Outcome, record_status
from app.services.screening_settings import ScreeningRoles


def status_for(
    snapshot: AssignmentSnapshot, viewer_id: UUID, roles: ScreeningRoles
) -> ScreeningRecordStatus:
    return record_status(
        snapshot.state,
        seated=snapshot.seats(viewer_id),
        is_arbitrator=roles.can_arbitrate,
        can_review=roles.can_review,
    )


def _second_look(
    snapshot: AssignmentSnapshot, viewer_id: UUID, names: dict[UUID, str | None]
) -> ScreeningSecondLook:
    """Why a record the caller reads as ``conflict`` needs a second look, and its answers."""
    given = {d.decision for d in snapshot.decisions}
    why: ScreeningSecondLookReason = "people_differ"
    if snapshot.copies_differ:
        why = "copies_differ"
    elif snapshot.ruling is not None or ("maybe" in given and "exclude" not in given):
        why = "maybe"  # with no full-text step, a Maybe (a ruled one too) settles nothing
    return ScreeningSecondLook(
        why=why,
        answers=[
            ScreeningSecondLookAnswer(
                reviewer_name=names.get(d.reviewer_id),
                mine=d.reviewer_id == viewer_id,
                decision=d.decision,
                exclusion_reason=d.exclusion_reason,
            )
            for d in snapshot.decisions
        ],
    )


def record_row(
    rank: int,
    phase: ScreeningPhase,
    source: RecordSource,
    snapshot: AssignmentSnapshot,
    viewer_id: UUID,
    roles: ScreeningRoles,
    held: set[UUID],
    selected: set[UUID],
    names: dict[UUID, str | None],
    ta: tuple[Outcome, int] | None = None,
    my_place: int | None = None,
    checking: bool = False,
    form_answers: bool = False,
) -> ScreeningRecordRow:
    """One records-list row; of another reviewer only the outcome leaves here, and their
    answer and name on a row the caller reads as ``conflict``.

    ``ta`` is a full-text row's title/abstract outcome and the number of answers that
    decided it, else ``None``. ``held`` are the copies that wait outside the queue,
    ``selected`` the records an external selection keeps out of it. ``my_place`` comes from the
    caller's own order, never from another person's. ``checking``: a random check is open, so
    the row says that the AI decided the record and not why.
    """
    mine = next((d for d in snapshot.decisions if d.reviewer_id == viewer_id), None)
    outcome = snapshot.state.outcome
    ta_outcome, ta_reviewer_count = ta if ta is not None else (None, None)
    status = status_for(snapshot, viewer_id, roles)
    return ScreeningRecordRow(
        article_id=source.article_id,
        assignment_id=source.assignment_id,
        phase=phase,
        queue_rank=rank,
        my_place=my_place,
        title=source.title,
        first_author=source.authors[0] if source.authors else None,
        publication_year=source.publication_year,
        journal_title=source.journal_title,
        pmid=source.pmid,
        doi=source.doi,
        ingestion_source=source.ingestion_source,
        has_pdf=source.has_pdf,
        status=status,
        my_decision=mine.decision if mine is not None else None,
        my_exclusion_reason=mine.exclusion_reason if mine is not None else None,
        outcome=outcome.decision if outcome is not None else None,
        outcome_exclusion_reason=outcome.exclusion_reason if outcome is not None else None,
        outcome_kind=outcome.kind if outcome is not None else None,
        ta_outcome=ta_outcome.decision if ta_outcome is not None else None,
        ta_outcome_kind=ta_outcome.kind if ta_outcome is not None else None,
        ta_reviewer_count=ta_reviewer_count,
        held_as_duplicate=status == "to_screen" and source.article_id in held,
        selected_elsewhere=source.article_id in selected,
        my_answered_at=mine.created_at if mine is not None else None,
        second_look=_second_look(snapshot, viewer_id, names) if status == "conflict" else None,
        ai_decision=(
            ScreeningAiDecisionRead(
                decision=snapshot.ai.decision,
                criterion=None if checking else snapshot.ai.criterion,
            )
            if snapshot.ai is not None
            else None
        ),
        form_answers=form_answers,
    )


def merge_phases(
    title_abstract: list[ScreeningRecordRow], full_text: list[ScreeningRecordRow]
) -> list[ScreeningRecordRow]:
    """One row per article in title/abstract order, the full-text row replacing the
    title/abstract one; ``queue_rank`` re-ranked to the merged position."""
    by_article = {row.article_id: row for row in full_text}
    # A full-text row with no title/abstract counterpart exists only through read skew.
    merged = [by_article.pop(row.article_id, row) for row in title_abstract]
    merged.extend(by_article.values())
    return [row.model_copy(update={"queue_rank": rank}) for rank, row in enumerate(merged)]
