"""The project Overview: one caller-scoped projection over screening, scope and extraction progress.

Every screening figure goes through ``assignment_states``, ``caller_status`` and
``held_copies``, the rules the records list uses, so no figure tells a caller more than
``GET .../screening/records`` tells the same role: a conflict shows only to an arbitrator or a
reviewer who answered it, only as ``conflicts_for_you``. The references are the PRISMA
identification figures (``prisma_service.identification``). Team and personal figures are separate
fields, never summed. The read succeeds or fails whole: nothing is returned partially.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from functools import partial
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_versioning import TemplateKind
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.extraction_reviewer_ready_repository import (
    ExtractionReviewerReadyRepository,
)
from app.repositories.extraction_template_version_repository import (
    ExtractionTemplateVersionRepository,
)
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.mcp_projects import McpTemplateSummary
from app.schemas.project_overview import (
    OverviewFullText,
    OverviewPersonalWork,
    OverviewPhase,
    OverviewReferences,
    OverviewScreening,
    OverviewStage,
    OverviewTeamProgress,
    ProjectOverviewRead,
)
from app.schemas.screening import ScreeningPhase
from app.services.article_progress_service import articles_ready_to_compare, others_told
from app.services.current_run import CurrentRunResolver
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_groups import held_in_phase
from app.services.duplicate_read_service import held_copies, waiting_group_count
from app.services.external_selection_service import selected_outside
from app.services.prisma_service import identification
from app.services.project_overview_actions import OverviewFacts, StageFacts, choose_next_action
from app.services.project_read_service import template_summaries
from app.services.protocol_facts_service import protocol_counts
from app.services.required_answers import incomplete_assessments
from app.services.screening_assignment_states import assignment_states, selected_without_outcome
from app.services.screening_outcome import caller_status
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_review_service import included_article_ids
from app.services.screening_settings import ScreeningRoles, screening_roles
from app.services.template_catalogue_service import offers_tool_for


@dataclass(frozen=True, slots=True)
class _Phase:
    """One phase for the caller. ``card`` is None while the phase is off for them."""

    card: OverviewPhase | None = None
    to_screen: frozenset[UUID] = frozenset()
    """The assignments that wait for the caller's answer."""
    undecided: frozenset[UUID] = frozenset()
    """The assignments somebody is asked about that have no outcome, whoever they wait for."""

    @property
    def conflicts(self) -> int:
        return self.card.personal.conflicts_for_you if self.card and self.card.personal else 0


async def _phase(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    roles: ScreeningRoles,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    held: dict[UUID, UUID],
) -> _Phase:
    """One phase's team progress and the caller's own work. A copy that waits for a record of the
    same phase (``held_in_phase``) is nobody's to screen, nor is one selected outside prumo, which
    the team figure leaves out too (``selected_without_outcome``)."""
    snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
    selected = await selected_without_outcome(
        db, project_id=project_id, phase=phase, snapshots=snapshots
    )
    asked_about = {snapshot.article_id for snapshot in snapshots.values()} - selected
    in_queue = asked_about - held_in_phase(held, asked_about)
    status = Counter[str]()
    to_screen: set[UUID] = set()
    for assignment_id, snapshot in snapshots.items():
        asked = caller_status(
            snapshot.state,
            seated=snapshot.seats(user_id),
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        status[asked] += 1
        if asked == "awaiting_me" and snapshot.article_id in in_queue:
            to_screen.add(assignment_id)
    personal = (
        OverviewPersonalWork(
            to_screen=len(to_screen),
            conflicts_for_you=status["conflict"],
            answered_by_you=sum(snapshot.seats(user_id) for snapshot in snapshots.values()),
        )
        if roles.can_review or roles.can_arbitrate
        else None
    )
    card = OverviewPhase(
        team=OverviewTeamProgress(
            enrolled=len(asked_about),
            decided=status["decided"],
            decided_by_ai=sum(snapshot.ai is not None for snapshot in snapshots.values()),
        ),
        personal=personal,
    )
    undecided = {
        assignment_id
        for assignment_id, snapshot in snapshots.items()
        if snapshot.state.outcome is None and snapshot.article_id in asked_about
    }
    return _Phase(card, frozenset(to_screen), frozenset(undecided))


async def _may_answer_first(db: AsyncSession, project_id: UUID, roles: ScreeningRoles) -> bool:
    """While nobody chose who decides, a reviewer's first answer chooses it, but where articles
    already have extraction or quality data: a manager starts screening there."""
    return roles.can_review and not await ScreeningPolicyRepository(db).leaving_at_start(
        project_id=project_id
    )


def _finalized(runs: Mapping[UUID, ExtractionRun]) -> set[UUID]:
    return {a for a, run in runs.items() if run.stage == ExtractionRunStage.FINALIZED.value}


async def _stage(
    db: AsyncSession,
    project_id: UUID,
    templates: Sequence[McpTemplateSummary],
    kind: TemplateKind,
    in_scope: Sequence[UUID],
    external: Collection[UUID],
    *,
    user_id: UUID,
    can_review: bool,
) -> tuple[OverviewStage, StageFacts]:
    """The card of a stage, what can be published, and for who can review how many reports are left
    for them: those whose current run still takes answers, or that have none, and that they have
    not marked as finished. Of a colleague's mark only ``articles_ready_to_compare`` tells
    anything; what somebody finished alone is theirs to publish. A form that was published with no question asks nobody anything: no report is left
    for it. ``external`` are the reports selected outside prumo that screening did not include: the
    card counts them apart, but for the assessments that lack an answer: Methods tells one number."""
    template_ids = [t.template_id for t in templates if t.is_active and t.kind == kind.value]
    questions = await ExtractionTemplateVersionRepository(db).questions_of(template_ids)
    resolver = CurrentRunResolver(db)
    published: set[UUID] = set()
    external_published: set[UUID] = set()
    to_publish: set[UUID] = set()
    article_of: dict[UUID, UUID] = {}
    article_by_run: dict[UUID, UUID] = {}
    """As ``article_of``, with the reports selected outside prumo."""
    for template_id in template_ids:
        runs = await resolver.current_by_article(
            project_id=project_id, template_id=template_id, article_ids=[*in_scope, *external]
        )
        article_by_run |= {run.id: a for a, run in runs.items()}
        external_published |= _finalized({a: runs.pop(a) for a in external if a in runs})
        published |= _finalized(runs)
        to_publish |= {
            a for a, run in runs.items() if run.stage == ExtractionRunStage.CONSENSUS.value
        }
        to_publish |= (
            await articles_ready_to_compare(
                db,
                project_id=project_id,
                template_id=template_id,
                user_id=user_id,
                kind=kind.value,
            )
            or set()
        ).intersection(in_scope)
        article_of |= {run.id: a for a, run in runs.items()}
    incomplete = await incomplete_assessments(
        db, project_id=project_id, run_ids=article_by_run.keys()
    )
    asking = sum(published for published, _ in questions)
    finished = await ExtractionReviewerReadyRepository(db).ready_run_ids(
        reviewer_id=user_id, run_ids=article_of.keys()
    )
    others = await others_told(db, project_id=project_id, user_id=user_id, run_ids=finished)
    to_publish |= {article_of[run_id] for run_id, who in others.items() if who == "none"}
    to_publish -= published
    yours = 0
    if can_review and asking:
        yours = len(
            set(in_scope) - published - to_publish - {article_of[run_id] for run_id in finished}
        )
    card = OverviewStage(
        active_templates=len(template_ids),
        in_scope=len(in_scope),
        published=len(published),
        external_in_scope=len(external),
        external_published=len(external_published),
        incomplete=len({article_by_run[run_id] for run_id in incomplete}),
    )
    return card, StageFacts(
        templates=asking,
        published=len(published),
        to_publish=len(to_publish),
        yours=yours,
        unpublished_form=not asking and any(drafted for _, drafted in questions),
    )


async def build_overview(
    db: AsyncSession, *, project_id: UUID, user_id: UUID
) -> ProjectOverviewRead:
    """The Overview for ``user_id``; the caller has already passed the membership gate."""
    project = await ProjectRepository(db).get_by_id(project_id)
    if project is None:
        raise NotFoundError("Project", str(project_id))
    policy = await load_policy(db, project_id)
    roles = await screening_roles(db, project_id, user_id)
    repo = ScreeningRepository(db)

    found = await identification(db, project_id)
    # Only a manager answers them, and only a manager is told of them.
    duplicate_groups = await waiting_group_count(db, project_id) if roles.can_manage else None
    held = await held_copies(db, project_id) if roles.can_review else {}
    phase = partial(
        _phase,
        db,
        project_id=project_id,
        user_id=user_id,
        roles=roles,
        policy=policy,
        held=held,
    )
    ta = ft = _Phase()
    if policy.configured or await _may_answer_first(db, project_id, roles):
        ta = await phase(phase=TITLE_ABSTRACT)
    missing_pdfs: frozenset[UUID] = frozenset()
    if policy.has_full_text:
        ft = await phase(phase=FULL_TEXT)
        missing_pdfs = await repo.full_text_without_main(
            project_id=project_id, assignment_ids=list(ft.undecided)
        )
    included = await included_article_ids(db, project_id, policy=policy)
    templates = await template_summaries(db, project_id=project_id)
    stage = partial(
        _stage,
        db,
        project_id,
        templates,
        in_scope=included.ids,
        external=(await selected_outside(db, project_id, included=included.ids)).ids,
        user_id=user_id,
        can_review=roles.can_review,
    )
    extraction, extraction_facts = await stage(kind=TemplateKind.EXTRACTION)
    quality, quality_facts = await stage(kind=TemplateKind.QUALITY_ASSESSMENT)

    protocol = await protocol_counts(db, project_id)
    quality_tool_fits = await offers_tool_for(db, protocol.review_type)
    checking_duplicates = await DuplicateCheckService(db).on_its_way(project_id)

    action = choose_next_action(
        OverviewFacts(
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            total_references=found.total,
            eligibility_planned=protocol.inclusion_criteria + protocol.exclusion_reasons > 0
            or protocol.question_written,
            duplicate_groups=duplicate_groups or 0,
            screening_configured=policy.configured,
            missing_pdfs=len(missing_pdfs),
            to_screen_title_abstract=len(ta.to_screen),
            to_screen_full_text=len(ft.to_screen - missing_pdfs),
            full_texts_without_pdf=len(ft.to_screen & missing_pdfs),
            conflicts=ta.conflicts + ft.conflicts,
            undecided=len(ta.undecided) + len(ft.undecided),
            in_scope=len(included.ids),
            extraction=extraction_facts,
            quality=quality_facts,
            checking_duplicates=checking_duplicates,
            quality_tool_fits=quality_tool_fits,
        )
    )
    return ProjectOverviewRead(
        can_manage=roles.can_manage,
        can_review=roles.can_review,
        can_arbitrate=roles.can_arbitrate,
        protocol=protocol,
        references=OverviewReferences(
            total=found.total,
            identified=found.identified_total,
            removed_duplicates=found.duplicates_removed,
            unique=found.total - found.removed,
            duplicate_groups=duplicate_groups,
            checking_duplicates=checking_duplicates,
        ),
        screening=OverviewScreening(configured=policy.configured, title_abstract=ta.card),
        full_text=OverviewFullText(
            enabled=policy.has_full_text,
            missing_pdfs=len(missing_pdfs) if policy.has_full_text else None,
            progress=ft.card,
        ),
        extraction=extraction,
        quality=quality,
        quality_tool_fits=quality_tool_fits,
        next_action=action,
    )
