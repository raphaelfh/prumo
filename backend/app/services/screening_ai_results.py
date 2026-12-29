"""Who is served an AI result, and what it holds.

``may_see`` is THE rule, and ``check_open`` its first question. ``readings_of`` is the
only reader of the result rows for a record, and its callers ask it only for records that passed
``may_see``, or for a figure that names no record. ``screening_ai_show`` makes the replies.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import RunRow, ScreeningAiRepository
from app.schemas.screening import ScreeningPhase
from app.schemas.screening_ai import (
    NotScoredWhy,
    OutdatedBy,
)
from app.schemas.screening_match import CheckedFinding, FindingVerdict, MatchCriterion, MatchSide
from app.services.screening_ai_checks import shown_side, speaks_against
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
)
from app.services.screening_outcome import caller_status
from app.services.screening_policy import PhasePolicy
from app.services.screening_settings import ScreeningRoles


async def check_open(db: AsyncSession, project_id: UUID) -> bool:
    """Whether a random check is open: until it ends, everything the AI found is hidden from
    everybody, in every phase.

    A reply that sends an AI result takes the project row for share before it asks, and keeps it
    until its mark is committed. A start holds that row for update, so it sees the mark, or the
    reply sees the check.
    """
    return await ScreeningAiOnlyRepository(db).is_open(project_id)


def may_see(
    snapshot: AssignmentSnapshot,
    choice: PhasePolicy,
    roles: ScreeningRoles,
    person_id: UUID,
    *,
    checking: bool,
    answered: bool,
    asked: bool = False,
    missed: bool = False,
) -> bool:
    """THE rule: whether an AI result of the title/abstract record may be served to the person.

    ``checking``: a random check is open, so nobody sees any. ``missed``: a finished check found
    that people kept the record and the AI would not have; whoever can review sees that one
    while the record has an outcome. So they see every record that the AI alone decided.

    ``answered``: they ever answered it, withdrawn or not. ``asked``: they pressed Show now
    on it, which counts only while one person decides. Under AI first whoever can review sees
    it, answered or not. Nobody sees one while the record is held, or while the AI is off; a
    manager is nobody special.
    """
    if checking:
        return False
    if not choice.ai_match or not roles.can_review or snapshot.state.phase == "held":
        return False
    if snapshot.ai is not None or (missed and snapshot.state.outcome is not None):
        return True
    if choice.required == 1:
        return choice.ai_first or answered or asked
    status = caller_status(
        snapshot.state,
        seated=snapshot.seats(person_id),
        is_arbitrator=roles.can_arbitrate,
        can_review=roles.can_review,
    )
    return answered and status in ("decided", "conflict")


# --- the rows -------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Reading:
    """One row of a record: what the AI found, or why it found nothing."""

    id: UUID
    assignment_id: UUID
    at: datetime
    outcome: str
    input_hash: str
    match: int | None
    side: MatchSide | None  # as the model named it: never served, ``suggested`` is
    run: RunRow
    findings: tuple[tuple[CheckedFinding, MatchCriterion], ...]  # without their quotes

    @property
    def against(self) -> list[str]:
        """The criteria that speak against the record."""
        return [c.text for f, c in self.findings if speaks_against(f, c)]

    def grounds(self, stored: Sequence[dict[str, Any]]) -> tuple[str, str]:
        """The first criterion that speaks against the record, and the words found for it, of a
        row that has one; ``stored``: its findings with their quotes."""
        return next(
            (criterion.text, finding.quotes[0].text)
            for words, (_, criterion) in zip(stored, self.findings, strict=True)
            if speaks_against(finding := CheckedFinding.model_validate(words), criterion)
        )

    @property
    def unclear(self) -> list[str]:
        return [c.text for f, c in self.findings if f.verdict == "unclear"]

    @property
    def nothing_against(self) -> bool:
        """No criterion speaks against the record, and none did before its quote was lost."""
        return self.outcome == "read" and not any(
            speaks_against(f, c)
            or (f.said is not None and speaks_against(f.model_copy(update={"verdict": f.said}), c))
            for f, c in self.findings
        )

    @property
    def lost(self) -> bool:
        """A verdict lost its quotes, so the reading as a whole says neither."""
        return any(f.lost for f, _ in self.findings)

    @property
    def suggested(self) -> MatchSide | None:
        """The side AI first shows, which its findings and match never contradict."""
        if self.side is None or self.match is None:
            return None
        return shown_side(
            self.side, [f for f, _ in self.findings], [c for _, c in self.findings], self.match
        )


async def readings_of(
    db: AsyncSession, project_id: UUID, phase: ScreeningPhase, assignment_ids: Sequence[UUID]
) -> dict[UUID, list[Reading]]:
    """Every row of these records under any identity, oldest first."""
    repo = ScreeningAiRepository(db)
    runs = {run.id: run for run in await repo.runs_of_phase(project_id, phase)}
    criteria = {
        run.id: [MatchCriterion.model_validate(c) for c in run.criteria] for run in runs.values()
    }
    found: dict[UUID, list[Reading]] = defaultdict(list)
    for row in await repo.results(project_id, phase, assignment_ids):
        if row.run_id not in runs:
            continue  # begun after the read above
        verdicts = cast("list[FindingVerdict]", row.verdicts or [])
        said = cast("list[FindingVerdict | None]", row.said or [])
        asked = criteria[row.run_id] if row.outcome == "read" else []
        found[row.assignment_id].append(
            Reading(
                id=row.id,
                assignment_id=row.assignment_id,
                at=row.created_at,
                outcome=row.outcome,
                input_hash=row.input_hash,
                match=row.match,
                side=cast("MatchSide | None", row.side),
                run=runs[row.run_id],
                findings=tuple(
                    (
                        CheckedFinding(id=c.id, verdict=v, quotes=[], lost=s is not None, said=s),
                        c,
                    )
                    for c, v, s in zip(asked, verdicts, said, strict=True)
                ),
            )
        )
    return found


@dataclass(frozen=True, slots=True)
class Standing:
    """What a record's rows say today, and the one that says it."""

    state: Literal["not_read", "not_scored", "outdated", "shown"]
    reading: Reading | None = None
    outdated_by: OutdatedBy | None = None

    @property
    def why_not_scored(self) -> NotScoredWhy | None:
        if self.state != "not_scored" or self.reading is None:
            return None
        return cast("NotScoredWhy", self.reading.outcome)


def standing(readings: Sequence[Reading], *, identity: str | None, text: str | None) -> Standing:
    """THE reading of today: asked what would be asked now, of the text the record has now."""
    today = [r for r in readings if r.run.identity == identity and r.input_hash == text]
    read = [r for r in readings if r.outcome == "read"]
    if current := [r for r in today if r.outcome == "read"]:
        return Standing("shown", current[-1])
    if today:
        return Standing("not_scored", today[-1])
    if read:
        by: OutdatedBy = "text" if read[-1].run.identity == identity else "criteria"
        return Standing("outdated", read[-1], by)
    return Standing("not_read")
