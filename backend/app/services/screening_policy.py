"""The history of who decides in a project, and what it asks of an answer."""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime
from itertools import pairwise
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.screening import Decides, ScreeningPhase, ScreeningPolicyChange
from app.schemas.screening_ai import MatchShows

# Answers a record needs under each choice; ``none`` asks for no answer.
# Under ``ai_only``: the records that the AI leaves to people, or whose decision they change.
REQUIRED: dict[Decides, int] = {"one_person": 1, "two_people": 2, "ai_only": 1}


@dataclass(frozen=True, slots=True)
class PolicyChoice:
    id: UUID | None  # None: a previewed choice, not stored
    decides: Decides
    created_at: datetime
    ai_match: bool = False
    line: int | None = None
    match_shows: MatchShows = "after"


@dataclass(frozen=True, slots=True)
class PhasePolicy:
    history: tuple[PolicyChoice, ...]  # oldest first

    @property
    def latest(self) -> PolicyChoice | None:
        return self.history[-1] if self.history else None

    @property
    def current(self) -> Decides | None:
        return self.latest.decides if self.latest else None

    @property
    def ai_match(self) -> bool:
        """The AI also reads every record of the phase."""
        return self.latest is not None and self.latest.ai_match

    @property
    def ai_first(self) -> bool:
        """One person decides and is shown what the AI found before they answer."""
        return self.latest is not None and self.latest.match_shows == "before"

    def ai_first_at(self, moment: datetime) -> bool:
        """Whether AI first was the choice in force at ``moment``."""
        before = [choice.match_shows for choice in self.history if choice.created_at <= moment]
        return before[-1:] == ["before"]

    @property
    def decided_anew(self) -> tuple[datetime, ...]:
        """When another choice of who decides replaced the one before. A row that changes only
        the AI, its line or when it shows is none."""
        return tuple(
            choice.created_at
            for before, choice in pairwise(self.history)
            if choice.decides != before.decides
        )

    @property
    def required(self) -> int | None:
        """Answers a record needs now; ``None`` while the phase has no screening."""
        return None if self.current is None else REQUIRED.get(self.current)

    def needed_since(self, answered_at: datetime) -> int:
        """The fewest answers asked by the choice in force at ``answered_at`` or any later one.

        An answer older than the first choice falls under the first; with no choice, one.
        """
        in_force = max(sum(c.created_at <= answered_at for c in self.history) - 1, 0)
        return min(
            (REQUIRED[c.decides] for c in self.history[in_force:] if c.decides in REQUIRED),
            default=1,
        )


@dataclass(frozen=True, slots=True)
class ProjectPolicy:
    title_abstract: PhasePolicy
    full_text: PhasePolicy

    @property
    def configured(self) -> bool:
        return self.title_abstract.current is not None

    @property
    def has_full_text(self) -> bool:
        return self.full_text.current not in (None, "none")

    @property
    def gives_included(self) -> ScreeningPhase:
        """The phase whose include outcomes are the included set."""
        return FULL_TEXT if self.has_full_text else TITLE_ABSTRACT

    def phase(self, phase: ScreeningPhase) -> PhasePolicy:
        return self.title_abstract if phase == TITLE_ABSTRACT else self.full_text

    def changed(self, change: ScreeningPolicyChange, at: datetime) -> ProjectPolicy:
        """This history as it would read had ``change`` been saved ``at``."""

        def add(policy: PhasePolicy, decides: Decides) -> PhasePolicy:
            if policy.current == decides:
                return policy
            return replace(policy, history=(*policy.history, PolicyChoice(None, decides, at)))

        return ProjectPolicy(
            add(self.title_abstract, change.title_abstract),
            add(self.full_text, change.full_text),
        )


async def load_policy(db: AsyncSession, project_id: UUID) -> ProjectPolicy:
    rows = await ScreeningPolicyRepository(db).rows(project_id=project_id)

    def of(phase: ScreeningPhase) -> PhasePolicy:
        return PhasePolicy(
            tuple(
                PolicyChoice(
                    row.id,
                    row.decides,  # type: ignore[arg-type]  # CHECKed
                    row.created_at,
                    ai_match=row.ai_match,
                    line=row.line,
                    match_shows=row.match_shows,  # type: ignore[arg-type]  # CHECKed
                )
                for row in rows
                if row.phase == phase
            )
        )

    return ProjectPolicy(of(TITLE_ABSTRACT), of(FULL_TEXT))


async def screening_began_at(db: AsyncSession, project_id: UUID) -> datetime | None:
    """The earlier of the first choice and the first answer, else ``None``."""
    repository = ScreeningPolicyRepository(db)
    rows = await repository.rows(project_id=project_id)
    moments = [rows[0].created_at] if rows else []
    answered = await repository.first_answer_at(project_id=project_id)
    if answered is not None:
        moments.append(answered)
    return min(moments, default=None)
