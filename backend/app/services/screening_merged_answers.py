"""What the removed copies of a record were answered, and which ruling settled it.

A removed copy leaves screening, but its answer was given to the same report. When it is on the
other side of the kept record's outcome, that record needs a second look
(``screening_assignment_states``) until it is ruled on while the copy is merged into it. A ruling
that settled it goes with its record: when that one is removed in turn, only the ruling speaks.

Nothing here is served: a caller learns only that a record needs a second look.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT, ScreeningArbitration, ScreeningDecision
from app.repositories.duplicate_repository import DuplicateRepository, PairVerdict
from app.repositories.row_lookup import by_index
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.screening import ScreeningPhase
from app.services.duplicate_rules import live_record
from app.services.screening_outcome import HOLD, CurrentRuling, Outcome


@dataclass(frozen=True, slots=True)
class MergedAnswer:
    """One answer of a removed copy, or the ruling the copy speaks through."""

    decision: str
    exclusion_reason: str | None
    created_at: datetime
    steps: tuple[tuple[tuple[datetime, bool], ...], ...]
    """The way from the copy to the kept record. Each step is the history of its pair, oldest
    first: when, and whether that verdict removed this side into the other."""


# (kept article, phase) -> the answers of the copies it stands for.
MergedAnswers = dict[tuple[UUID, ScreeningPhase], tuple[MergedAnswer, ...]]


def differs(outcome: Outcome, answer: MergedAnswer, phase: ScreeningPhase) -> bool:
    """The answer is on the other side of the outcome, the sides being those of ``derive_state``:
    at title/abstract Exclude against Include or Maybe; at full text another decision, or
    Exclude for another reason."""
    if phase == TITLE_ABSTRACT:
        return (outcome.decision == "exclude") != (answer.decision == "exclude")
    return outcome.decision != answer.decision or (
        answer.decision == "exclude" and outcome.exclusion_reason != answer.exclusion_reason
    )


def ruled_while_merged(
    ruling: CurrentRuling | ScreeningArbitration | None, answer: MergedAnswer
) -> bool:
    """THE test of a settled difference: the ruling is not older than the answer, and when it was
    made every step from the copy to the kept record was a current removal. Comparing dates
    alone would ask again after a Restore and its Undo."""
    if ruling is None or answer.created_at > ruling.created_at:
        return False

    def merged(step: tuple[tuple[datetime, bool], ...]) -> bool:
        stood = [removed for at, removed in step if at <= ruling.created_at]
        return bool(stood) and stood[-1]

    return all(merged(step) for step in answer.steps)


def _way(copy: UUID, into: dict[UUID, UUID]) -> list[tuple[UUID, UUID]]:
    """The removals from a copy to the record that stands for it today."""
    way = []
    while copy in into:
        way.append((copy, into[copy]))
        copy = into[copy]
    return way


async def load_merged_answers(db: AsyncSession, project_id: UUID) -> MergedAnswers:
    """What the copies removed in the project say, by the record that stands for each today.

    One light read when no person removed an answered copy: a rule never removes one
    (``duplicate_repository.protected``).
    """
    duplicates, screening = DuplicateRepository(db), ScreeningRepository(db)
    async with by_index(db):
        removed = await duplicates.removed_by_person(project_id=project_id)
        if not removed:
            return {}
        copies = await screening.answered_assignments(
            project_id=project_id, article_ids=list(removed)
        )
    if not copies:
        return {}
    into = await duplicates.removed_into(project_id=project_id)
    async with by_index(db):
        return await _said_of_the_kept(duplicates, screening, project_id, copies, into)


async def _said_of_the_kept(
    duplicates: DuplicateRepository,
    screening: ScreeningRepository,
    project_id: UUID,
    copies: dict[UUID, tuple[UUID, ScreeningPhase]],
    into: dict[UUID, UUID],
) -> MergedAnswers:
    """What the answered ``copies`` say, by the record that stands for each."""
    ways = {
        article: _way(article, into)
        for article, _ in copies.values()
        if live_record(article, into) is not None
    }
    passed = {record for way in ways.values() for step in way for record in step}
    history: dict[frozenset[UUID], list[PairVerdict]] = defaultdict(list)
    for verdict in await duplicates.pair_history(project_id=project_id, article_ids=list(passed)):
        history[frozenset({verdict.article_id, verdict.kept_article_id})].append(verdict)

    said: dict[UUID, list[ScreeningDecision | ScreeningArbitration]] = defaultdict(list)
    rulings = await screening.latest_rulings(project_id=project_id, assignment_ids=list(copies))
    ruled = {copies[assignment_id]: ruling for assignment_id, ruling in rulings.items()}
    for assignment_id, ruling in rulings.items():
        said[assignment_id].append(ruling)
    for answer, _ in await screening.current_decisions(
        project_id=project_id, assignment_ids=list(copies), hold=HOLD
    ):
        if answer.assignment_id not in rulings:
            said[answer.assignment_id].append(answer)

    merged: dict[tuple[UUID, ScreeningPhase], list[MergedAnswer]] = defaultdict(list)
    for assignment_id, (article, phase) in copies.items():
        way = ways.get(article)
        if not way:
            continue
        steps = tuple(
            tuple(
                (v.created_at, v.verdict == "duplicate" and v.article_id == copy)
                for v in history[frozenset({copy, kept})]
            )
            for copy, kept in way
        )
        for row in said[assignment_id]:
            told = MergedAnswer(row.decision, row.exclusion_reason, row.created_at, steps)
            if not any(
                ruled_while_merged(ruled.get((record, phase)), replace(told, steps=steps[:n]))
                for n, (record, _) in enumerate(way)
                if n
            ):
                merged[way[-1][1], phase].append(told)
    return {key: tuple(answers) for key, answers in merged.items()}


def copies_need_second_look(
    outcome: Outcome,
    ruling: CurrentRuling | None,
    merged: Sequence[MergedAnswer],
    phase: ScreeningPhase,
    *,
    answered_at_full_text: bool,
) -> bool:
    """A copy differs from the outcome and no ruling settled it. At title/abstract it stops
    counting once the record has a full-text answer: nobody can rule there from then on."""
    if phase != FULL_TEXT and answered_at_full_text:
        return False
    return any(differs(outcome, a, phase) and not ruled_while_merged(ruling, a) for a in merged)
