"""The project Overview: one caller-scoped projection over screening, scope and extraction progress.

Every screening figure goes through ``assignment_states``, ``caller_status`` and
``held_copies``, the rules the records list uses, so no figure tells a caller more than
``GET .../screening/records`` tells the same role: a conflict shows only to an arbitrator or a
reviewer who answered it, only as ``conflicts_for_you``. Team and personal figures are separate
fields, never summed. The read succeeds or fails whole: nothing is returned partially.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.extraction import ExtractionRunStage
from app.models.extraction_versioning import TemplateKind
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.project_repository import ProjectRepository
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
from app.services.current_run import CurrentRunResolver
from app.services.duplicate_groups import held_in_phase
from app.services.duplicate_read_service import held_copies
from app.services.project_overview_actions import OverviewFacts, choose_next_action
from app.services.project_read_service import template_summaries
from app.services.protocol_facts_service import protocol_counts
from app.services.screening_assignment_states import assignment_states, selected_without_outcome
from app.services.screening_outcome import caller_status
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_review_service import included_article_ids
from app.services.screening_settings import ScreeningRoles, screening_roles


async def _phase_card(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    roles: ScreeningRoles,
    phase: ScreeningPhase,
    policy: ProjectPolicy,
    held: dict[UUID, UUID],
) -> tuple[OverviewPhase | None, list[UUID]]:
    """One phase's team progress and the caller's own work, with the listed assignment ids;
    ``(None, [])`` while the phase is off. A copy that waits for a record of the same phase
    (``held_in_phase``) is nobody's to screen, nor is one selected outside prumo, which the team
    figure leaves out too (``selected_without_outcome``)."""
    if policy.phase(phase).required is None:
        return None, []
    snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
    selected = await selected_without_outcome(
        db, project_id=project_id, phase=phase, snapshots=snapshots
    )
    asked_about = {snapshot.article_id for snapshot in snapshots.values()} - selected
    in_queue = asked_about - held_in_phase(held, asked_about)
    status = Counter[str]()
    to_screen = 0
    for snapshot in snapshots.values():
        asked = caller_status(
            snapshot.state,
            seated=snapshot.seats(user_id),
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        status[asked] += 1
        to_screen += asked == "awaiting_me" and snapshot.article_id in in_queue
    personal = (
        OverviewPersonalWork(
            to_screen=to_screen,
            conflicts_for_you=status["conflict"],
        )
        if roles.can_review or roles.can_arbitrate
        else None
    )
    card = OverviewPhase(
        team=OverviewTeamProgress(enrolled=len(asked_about), decided=status["decided"]),
        personal=personal,
    )
    return card, list(snapshots)


async def _published(
    db: AsyncSession, project_id: UUID, template_ids: Sequence[UUID], article_ids: Sequence[UUID]
) -> int:
    """Reports in ``article_ids`` with a finalized current run on at least one of the templates."""
    if not template_ids or not article_ids:
        return 0
    resolver = CurrentRunResolver(db)
    finalized: set[UUID] = set()
    for template_id in template_ids:
        runs = await resolver.current_by_article(
            project_id=project_id, template_id=template_id, article_ids=article_ids
        )
        finalized |= {
            a for a, run in runs.items() if run.stage == ExtractionRunStage.FINALIZED.value
        }
    return len(finalized)


async def _stage(
    db: AsyncSession,
    project_id: UUID,
    templates: Sequence[McpTemplateSummary],
    kind: TemplateKind,
    in_scope: Sequence[UUID],
) -> OverviewStage:
    ids = [t.template_id for t in templates if t.is_active and t.kind == kind.value]
    return OverviewStage(
        active_templates=len(ids),
        in_scope=len(in_scope),
        published=await _published(db, project_id, ids, in_scope),
    )


def _to_screen(card: OverviewPhase | None) -> int:
    return card.personal.to_screen if card is not None and card.personal is not None else 0


def _conflicts(card: OverviewPhase | None) -> int:
    return card.personal.conflicts_for_you if card and card.personal else 0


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

    total = await repo.count_project_articles(project_id=project_id)
    removed = await repo.count_removed(project_id=project_id)
    held = await held_copies(db, project_id) if roles.can_review else {}
    ta, _ = await _phase_card(
        db,
        project_id=project_id,
        user_id=user_id,
        roles=roles,
        phase=TITLE_ABSTRACT,
        policy=policy,
        held=held,
    )
    ft, full_text_ids = await _phase_card(
        db,
        project_id=project_id,
        user_id=user_id,
        roles=roles,
        phase=FULL_TEXT,
        policy=policy,
        held=held,
    )
    not_enrolled = await repo.count_unenrolled(project_id=project_id)

    included = await included_article_ids(db, project_id, policy=policy)
    awaiting_send = included.awaiting_full_text
    missing_pdfs = None
    if policy.has_full_text:
        missing_pdfs = await repo.count_full_text_without_main(
            project_id=project_id, assignment_ids=full_text_ids
        )
    templates = await template_summaries(db, project_id=project_id)
    extraction = await _stage(db, project_id, templates, TemplateKind.EXTRACTION, included.ids)
    quality = await _stage(db, project_id, templates, TemplateKind.QUALITY_ASSESSMENT, included.ids)

    protocol = await protocol_counts(db, project_id)

    action = choose_next_action(
        OverviewFacts(
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            total_references=total,
            inclusion_criteria=protocol.inclusion_criteria,
            exclusion_reasons=protocol.exclusion_reasons,
            screening_configured=policy.configured,
            not_enrolled=not_enrolled,
            full_text_enabled=policy.has_full_text,
            awaiting_send=awaiting_send,
            missing_pdfs=missing_pdfs or 0,
            to_screen_title_abstract=_to_screen(ta),
            to_screen_full_text=_to_screen(ft),
            conflicts_title_abstract=_conflicts(ta),
            conflicts_full_text=_conflicts(ft),
            in_scope=len(included.ids),
            extraction_templates=extraction.active_templates,
        )
    )
    return ProjectOverviewRead(
        can_manage=roles.can_manage,
        can_review=roles.can_review,
        can_arbitrate=roles.can_arbitrate,
        protocol=protocol,
        references=OverviewReferences(total=total, removed_duplicates=removed),
        screening=OverviewScreening(
            configured=policy.configured, not_enrolled=not_enrolled, title_abstract=ta
        ),
        full_text=OverviewFullText(
            enabled=policy.has_full_text,
            awaiting_send=awaiting_send,
            missing_pdfs=missing_pdfs,
            progress=ft,
        ),
        extraction=extraction,
        quality=quality,
        next_action=action,
    )
