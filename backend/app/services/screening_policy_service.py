"""Reading, previewing and setting who decides. A save adds rows and never changes one."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.external_selection import MAX_SELECTION_IDS, ExternalSelectionWrite
from app.schemas.llm_target import LlmTarget
from app.schemas.screening import (
    Decides,
    ScreeningPhase,
    ScreeningPhaseChoice,
    ScreeningPhasePreview,
    ScreeningPolicyChange,
    ScreeningPolicyPreview,
    ScreeningPolicyRead,
    ScreeningPolicyWrite,
)
from app.schemas.screening_ai import MatchShows, ScreeningAiLineWrite
from app.services.external_selection_service import select_articles
from app.services.screening_ai_line import line_by_hand, line_now
from app.services.screening_ai_reading import (
    end_open_consent,
    give_consent,
    identity_now,
    refuse_phase,
)
from app.services.screening_ai_results import check_open
from app.services.screening_assignment_states import load_assignments
from app.services.screening_errors import ScreeningStateError, check_open_error
from app.services.screening_policy import REQUIRED, PhasePolicy, ProjectPolicy, load_policy
from app.services.screening_review_service import included_among

_PHASES: tuple[ScreeningPhase, ...] = (TITLE_ABSTRACT, FULL_TEXT)
_WAITING = ("pending", "held")
_TITLES_SHOWN = 50
_MARK_SOURCE = "Chosen before screening in prumo"


def _choice(policy: PhasePolicy) -> ScreeningPhaseChoice | None:
    latest = policy.latest
    if latest is None:
        return None
    assert latest.id is not None  # stored rows only, never a previewed one
    return ScreeningPhaseChoice(
        id=latest.id,
        decides=latest.decides,
        ai_match=latest.ai_match,
        line=latest.line,
        match_shows=latest.match_shows,
    )


def _ai_choice(policy: ProjectPolicy, body: ScreeningPolicyWrite) -> tuple[bool, MatchShows]:
    """Whether the AI also reads title and abstract after the save, and when it shows: as stored
    where the body says nothing of it. Before the answer only while one person decides."""
    stored: MatchShows = "before" if policy.title_abstract.ai_first else "after"
    asked = body.title_abstract_ai
    if asked is None:
        match, shows = policy.title_abstract.ai_match, stored
    else:
        match, shows = asked.match, asked.shows or stored
    if (
        asked is not None
        and asked.match
        and asked.consent is None
        and not policy.title_abstract.ai_match
    ):
        raise ValidationError(
            "The AI reads only what a manager consented to.", field="title_abstract_ai.consent"
        )
    return match, shows if match and body.title_abstract == "one_person" else "after"


class ScreeningPolicyService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.projects = ProjectRepository(db)
        self.members = ProjectMemberRepository(db)
        self.policies = ScreeningPolicyRepository(db)
        self.screening = ScreeningRepository(db)

    async def preview(
        self, project_id: UUID, change: ScreeningPolicyChange
    ) -> ScreeningPolicyPreview:
        return await self._preview(project_id, await load_policy(self.db, project_id), change)

    async def _preview(
        self, project_id: UUID, policy: ProjectPolicy, change: ScreeningPolicyChange
    ) -> ScreeningPolicyPreview:
        """What saving ``change`` over ``policy`` would do, derived as the save would be.

        No figure or title depends on what a colleague answered: a record that stops waiting
        counts, and is listed, whatever its answers say. The first save starts screening: it
        moves the articles that already have data, whatever is chosen.
        """
        after = policy.changed(change, await self.screening.clock())
        loaded = await load_assignments(
            self.db, project_id=project_id, phase=FULL_TEXT, every_phase=True
        )
        states_before = {p: loaded.states(p, policy) for p in _PHASES}
        states_after = {p: loaded.states(p, after) for p in _PHASES}
        phases: dict[ScreeningPhase, ScreeningPhasePreview] = {}
        stop_waiting: dict[ScreeningPhase, set[UUID]] = {}
        for phase in _PHASES:
            decided = {a for a, s in states_before[phase].items() if s.state.outcome}
            still = {a for a, s in states_after[phase].items() if s.state.outcome}
            two_to_one = (policy.phase(phase).required, after.phase(phase).required) == (2, 1)
            stop_waiting[phase] = {
                s.article_id
                for s in states_before[phase].values()
                if two_to_one and s.state.phase in _WAITING and s.decisions
            }
            phases[phase] = ScreeningPhasePreview(
                decided_stay=len(decided & still),
                reopen=len(decided - still),
                stop_waiting=len(stop_waiting[phase]),
            )
        if policy.configured:
            moving = included_among(states_before[policy.gives_included]) ^ included_among(
                states_after[after.gives_included]
            )
            moving |= stop_waiting[after.gives_included]
            titles = await self.policies.titles_with_extraction(
                project_id=project_id, article_ids=list(moving)
            )
        else:
            leaving = await self.policies.leaving_at_start(project_id=project_id)
            titles = [title for _, title in leaving]
        return ScreeningPolicyPreview(
            title_abstract=phases[TITLE_ABSTRACT],
            full_text=phases[FULL_TEXT],
            affected=len(titles),
            affected_titles=titles[:_TITLES_SHOWN],
        )

    async def read(self, project_id: UUID) -> ScreeningPolicyRead:
        policy = await load_policy(self.db, project_id)
        ai_needs_it = await self._ai_needs_full_text(project_id, policy)
        return ScreeningPolicyRead(
            title_abstract=_choice(policy.title_abstract),
            full_text=_choice(policy.full_text),
            reviewer_capable=await self.members.count_reviewer_capable(project_id),
            can_remove_full_text=not (
                ai_needs_it or await self.policies.has_full_text_work(project_id=project_id)
            ),
            ai_needs_full_text=ai_needs_it,
        )

    async def _ai_needs_full_text(self, project_id: UUID, policy: ProjectPolicy) -> bool:
        """The AI decides alone, or something it kept is not taken back: people read the reports."""
        return policy.title_abstract.current == "ai_only" or (
            await ScreeningAiOnlyRepository(self.db).keeps_any(project_id)
        )

    async def set(
        self,
        project_id: UUID,
        user_id: UUID,
        body: ScreeningPolicyWrite,
        engine: LlmTarget | None = None,
    ) -> ScreeningPolicyRead:
        """One row for each phase that changes. The project row is held ``FOR UPDATE``, so
        no answer is in flight and a second save sees this one's rows. The first save may
        also select outside prumo the articles that leave the scope. ``engine`` is the one the
        AI kickoff gate let through; a body with a consent needs it."""
        await self.projects.lock_for_update(project_id)
        policy = await load_policy(self.db, project_id)
        seen = (body.expected_title_abstract_id, body.expected_full_text_id)
        current = (_choice(policy.title_abstract), _choice(policy.full_text))
        if seen != tuple(choice.id if choice else None for choice in current):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_POLICY_CHANGED, "Who decides changed since you opened it."
            )
        if body.mark_selected and policy.configured:
            raise ValidationError(
                "Articles are marked as selected only when screening starts.",
                field="mark_selected",
            )
        ai_match, shows = _ai_choice(policy, body)
        if body.title_abstract == "ai_only":
            if policy.title_abstract.current != "ai_only":
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_AI_CHECK_NOT_READY,
                    "The AI decides alone only after a manager accepts a random check.",
                    details={"why": "not_accepted"},
                )
            if not ai_match:
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_CONFIG_FROZEN,
                    "The AI decides alone here, so it goes on reading. Choose people first.",
                )
        wanted: dict[ScreeningPhase, Decides] = {
            TITLE_ABSTRACT: body.title_abstract,
            FULL_TEXT: body.full_text,
        }
        changes = {p: d for p, d in wanted.items() if d != policy.phase(p).current}
        now = policy.title_abstract
        other = TITLE_ABSTRACT in changes or ai_match != now.ai_match
        shown_anew = other or (shows == "before") != now.ai_first
        if (shown_anew or changes.get(FULL_TEXT) == "none") and await check_open(
            self.db, project_id
        ):
            raise check_open_error(
                "Who decides on title and abstract, the AI match and the full-text step cannot "
                "change during the random check."
            )
        if body.title_abstract_ai is not None and body.title_abstract_ai.consent is not None:
            assert engine is not None  # the endpoint's gate
            # Against the state the offer was read in: before this save changes anything.
            await give_consent(
                self.db,
                project_id=project_id,
                phase=TITLE_ABSTRACT,
                person_id=user_id,
                engine=engine,
                seen=body.title_abstract_ai.consent,
            )
        elif not ai_match:
            await end_open_consent(
                self.db, project_id=project_id, phase=TITLE_ABSTRACT, why="turned_off"
            )
        if (
            any(REQUIRED.get(d) == 2 for d in changes.values())
            and await self.members.count_reviewer_capable(project_id) < 2
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_TOO_FEW_REVIEWERS,
                "Two people need two members who can screen.",
            )
        if changes.get(FULL_TEXT) == "none" and await self._ai_needs_full_text(project_id, policy):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_CONFIG_FROZEN,
                "People read at full text what the AI kept. Take back the AI's decisions first.",
            )
        if changes.get(FULL_TEXT) == "none" and await self.policies.has_full_text_work(
            project_id=project_id
        ):
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_CONFIG_FROZEN,
                "Full text already has answers, so the step stays.",
            )
        if body.mark_selected:
            # Before the count: an article whose deletion is under way is not in it.
            await DuplicateRepository(self.db).lock_articles(project_id=project_id)
        if changes:
            affected = (await self._preview(project_id, policy, body)).affected
            if affected and body.confirmed_affected != affected:
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_CONFIRM_NEEDED,
                    "Articles with extraction or quality data may enter or leave the included "
                    "list. Confirm the change.",
                    details={"affected": affected},
                )
        if TITLE_ABSTRACT in changes:
            # For good: after another choice the AI decides alone only on a new check.
            await ScreeningAiOnlyRepository(self.db).stop(project_id, why="choice")
        if shown_anew:
            line = None
            if not other:  # else the change starts or ends the one-person AI match it is of
                identity = await identity_now(self.db, project_id, TITLE_ABSTRACT)
                line = await line_by_hand(self.db, project_id, policy, identity)
            await self.policies.add(
                project_id=project_id,
                phase=TITLE_ABSTRACT,
                decides=body.title_abstract,
                set_by=user_id,
                ai_match=ai_match,
                line=line,
                match_shows=shows,
            )
        if FULL_TEXT in changes:
            await self.policies.add(
                project_id=project_id, phase=FULL_TEXT, decides=body.full_text, set_by=user_id
            )
        if body.mark_selected:
            await self._mark_selected(project_id, user_id)
        return await self.read(project_id)

    async def set_line(self, project_id: UUID, user_id: UUID, body: ScreeningAiLineWrite) -> None:
        """The line of the AI match by hand, as one more row; ``None`` goes back to the suggested
        one. The line that counts already stores nothing."""
        refuse_phase(body.phase)
        await self.projects.lock_for_update(project_id)
        policy = await load_policy(self.db, project_id)
        latest = policy.title_abstract.latest
        if latest is None or latest.id != body.expected_policy_id:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_POLICY_CHANGED, "Who decides changed since you opened it."
            )
        if await check_open(self.db, project_id):
            raise check_open_error("The line cannot be moved during the random check.")
        identity = await identity_now(self.db, project_id, TITLE_ABSTRACT)
        line = await line_now(self.db, project_id, policy, identity)
        if line is None:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_NOT_IN_PHASE,
                "There is a line only while the AI reads and one person decides.",
            )
        if body.value is not None:
            repo = ScreeningAiRepository(self.db)
            consent = await repo.newest_consent(project_id, TITLE_ABSTRACT)
            if identity is None or consent is None or consent.identity != identity:
                raise ScreeningStateError(
                    ApiErrorCode.SCREENING_AI_OFFER_CHANGED,
                    "What the AI is asked has changed. Let it read again before you set a line.",
                )
        if body.value == (line.value if line.by_hand else None):
            return
        await self.policies.add(
            project_id=project_id,
            phase=TITLE_ABSTRACT,
            decides=latest.decides,
            set_by=user_id,
            ai_match=True,
            line=body.value,
            match_shows=latest.match_shows,
        )

    async def _mark_selected(self, project_id: UUID, user_id: UUID) -> None:
        """Select the articles that leave: the ones just confirmed, as nothing can start work on
        another or take a selection back while the project is held, nor delete one while its
        key is."""
        leaving = await self.policies.leaving_at_start(project_id=project_id)
        ids = [article_id for article_id, _ in leaving]
        for start in range(0, len(ids), MAX_SELECTION_IDS):
            body = ExternalSelectionWrite(
                article_ids=ids[start : start + MAX_SELECTION_IDS], source=_MARK_SOURCE
            )
            await select_articles(self.db, project_id, user_id, body)
