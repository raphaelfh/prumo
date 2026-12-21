"""The project Overview: one caller-scoped projection over screening, scope and extraction progress.

Every screening figure goes through ``assignment_states`` and ``caller_status``, the rule the
records list uses, so no figure tells a caller more than ``GET .../screening/records`` tells
the same role: a conflict shows only to an arbitrator with no decision on it, only as
``conflicts_for_you``. Team and personal figures are separate fields, never summed. The read
succeeds or fails whole: nothing is returned partially.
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
    OverviewProtocol,
    OverviewReferences,
    OverviewScreening,
    OverviewStage,
    OverviewTeamProgress,
    ProjectOverviewRead,
)
from app.schemas.screening import ScreeningPhase
from app.services.article_scope_service import resolve_scope
from app.services.current_run import CurrentRunResolver
from app.services.external_selection_service import never_enrolled_groups
from app.services.project_ai_context import protocol_exclusion_reasons, protocol_inclusion_criteria
from app.services.project_overview_actions import OverviewFacts, choose_next_action
from app.services.project_read_service import template_summaries
from app.services.project_registration import REGISTRATION_FIELDS, missing_registration_fields
from app.services.screening_outcome import caller_status
from app.services.screening_review_service import assignment_states
from app.services.screening_settings import ScreeningRoles, reviewer_count_of, screening_roles


async def _phase_card(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    roles: ScreeningRoles,
    phase: ScreeningPhase,
    reviewer_count: int | None,
) -> OverviewPhase | None:
    """One phase's team progress and the caller's own work; ``None`` while the phase is off."""
    if reviewer_count is None:
        return None
    snapshots = await assignment_states(
        db, project_id=project_id, phase=phase, reviewer_count=reviewer_count
    )
    status = Counter(
        caller_status(
            snapshot.state,
            seated=snapshot.seats(user_id),
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        for snapshot in snapshots.values()
    )
    personal = (
        OverviewPersonalWork(
            to_screen=status["awaiting_me"],
            conflicts_for_you=status["conflict"] if roles.can_arbitrate else None,
        )
        if roles.can_review or roles.can_arbitrate
        else None
    )
    return OverviewPhase(
        team=OverviewTeamProgress(enrolled=len(snapshots), decided=status["decided"]),
        personal=personal,
    )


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
    personal = card.personal if card is not None else None
    return (personal.conflicts_for_you or 0) if personal is not None else 0


async def build_overview(
    db: AsyncSession, *, project_id: UUID, user_id: UUID
) -> ProjectOverviewRead:
    """The Overview for ``user_id``; the caller has already passed the membership gate."""
    project = await ProjectRepository(db).get_by_id(project_id)
    if project is None:
        raise NotFoundError("Project", str(project_id))
    ta_count = reviewer_count_of(project.settings, TITLE_ABSTRACT)
    ft_count = reviewer_count_of(project.settings, FULL_TEXT)
    roles = await screening_roles(db, project_id, user_id)
    repo = ScreeningRepository(db)

    total = await repo.count_project_articles(project_id=project_id)
    removed = await repo.count_removed(project_id=project_id)
    ta = await _phase_card(
        db,
        project_id=project_id,
        user_id=user_id,
        roles=roles,
        phase=TITLE_ABSTRACT,
        reviewer_count=ta_count,
    )
    ft = await _phase_card(
        db,
        project_id=project_id,
        user_id=user_id,
        roles=roles,
        phase=FULL_TEXT,
        reviewer_count=ft_count,
    )
    # Same figure as the screening config read, less the externally selected reports that were
    # never enrolled (PRISMA's ``externally_selected``): they are in scope, not waiting to be enrolled.
    enrolled_ta = await repo.count_enrolled(project_id=project_id, phase=TITLE_ABSTRACT)
    external = sum(count for _, _, count in await never_enrolled_groups(db, project_id))
    not_enrolled = total - removed - enrolled_ta - external

    included = await resolve_scope(db, project_id, "included")
    awaiting_send = included.awaiting_full_text if ft_count is not None else 0
    missing_pdfs = (
        await repo.count_full_text_without_main(project_id=project_id)
        if ft_count is not None
        else None
    )
    templates = await template_summaries(db, project_id=project_id)
    extraction = await _stage(db, project_id, templates, TemplateKind.EXTRACTION, included.ids)
    quality = await _stage(db, project_id, templates, TemplateKind.QUALITY_ASSESSMENT, included.ids)

    inclusion = protocol_inclusion_criteria(
        project.picots_config_ai_review, project.eligibility_criteria
    )
    exclusion = protocol_exclusion_reasons(
        project.picots_config_ai_review, project.eligibility_criteria
    )
    registration_missing = missing_registration_fields(project.protocol_metadata)

    action = choose_next_action(
        OverviewFacts(
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            total_references=total,
            inclusion_criteria=len(inclusion),
            exclusion_reasons=len(exclusion),
            screening_configured=ta_count is not None,
            not_enrolled=not_enrolled,
            full_text_enabled=ft_count is not None,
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
        protocol=OverviewProtocol(
            inclusion_criteria=len(inclusion),
            exclusion_reasons=len(exclusion),
            registration_missing=registration_missing,
            registration_total=len(REGISTRATION_FIELDS),
        ),
        references=OverviewReferences(total=total, removed_duplicates=removed),
        screening=OverviewScreening(
            configured=ta_count is not None, not_enrolled=not_enrolled, title_abstract=ta
        ),
        full_text=OverviewFullText(
            enabled=ft_count is not None,
            awaiting_send=awaiting_send,
            missing_pdfs=missing_pdfs,
            progress=ft,
        ),
        extraction=extraction,
        quality=quality,
        next_action=action,
    )
