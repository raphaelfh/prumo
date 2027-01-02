# backend/app/services/template_create_service.py
"""Create a project extraction template that holds one section and no question.

The manager names it here and writes the first question in the
configuration editor, which opens on it: a section is where a question
goes, and nobody has to learn that before asking one. It is the "start from
scratch" counterpart to cloning a catalogue template or importing a
``prumo-template@1`` file.

Why this cannot be a client-side insert: two DB invariants have to hold at
COMMIT, and a single PostgREST insert can satisfy neither. The deferred
constraint trigger ``project_extraction_templates_active_version`` (0004)
requires an active ``extraction_template_versions`` row by COMMIT, and
``uq_one_active_extraction_template_per_project`` (0014) refuses a second
active extraction template for the project. So creation stays here, where
the sibling deactivation and the v1 publish land in the caller's single
transaction.

Only the tail of the portable import (spec §5.2): the shared sibling
deactivation and the one publish path. There is no document to parse and no
tree to build.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionEntityType, ProjectExtractionTemplate
from app.models.extraction_versioning import ExtractionTemplateVersion, TemplateKind
from app.schemas.hitl_session import CloneTemplateResponse
from app.services.project_template_active_service import (
    deactivate_sibling_extraction_templates,
    flush_activation,
)
from app.services.repeated_create import hold_new_id
from app.services.template_versioning import (
    TemplateVersionService,
)

# Renamed in the editor like any other section.
FIRST_SECTION_NAME = "study_information"
FIRST_SECTION_LABEL = "Study information"


async def create_blank_template(
    db: AsyncSession,
    *,
    project_id: UUID,
    name: str,
    description: str | None,
    user_id: UUID,
    request_id: UUID | None = None,
) -> CloneTemplateResponse:
    """Create a NEW active project template with its first section and publish v1.

    Runs inside the caller's transaction; the caller commits. A concurrent
    activation surfaces as the ``ConflictError`` ``flush_activation`` raises.
    """
    template_id = await hold_new_id(db, request_id, project_id)
    made = await _version_of(db, template_id)
    if made is not None:
        return _created(template_id, made)
    await deactivate_sibling_extraction_templates(db, project_id=project_id, keep_active_id=None)

    tpl = ProjectExtractionTemplate(
        id=template_id,
        project_id=project_id,
        global_template_id=None,
        name=name,
        description=description,
        framework="CUSTOM",
        version="1.0.0",
        kind=TemplateKind.EXTRACTION.value,
        schema_={},
        is_active=True,
        created_by=user_id,
    )
    db.add(tpl)
    await flush_activation(db)
    db.add(
        ExtractionEntityType(
            project_template_id=tpl.id,
            name=FIRST_SECTION_NAME,
            label=FIRST_SECTION_LABEL,
            cardinality="one",
            sort_order=1,
        )
    )
    await db.flush()

    # Publish v1 through the one publish path, exactly as the import does, so
    # the manager opens the editor on a published template rather than a
    # permanent draft.
    republished = await TemplateVersionService(db).republish(
        project_id=project_id, project_template_id=tpl.id, user_id=user_id
    )
    return _created(tpl.id, republished.version_id)


async def _version_of(db: AsyncSession, template_id: UUID) -> UUID | None:
    """The first version of the template, or None when there is no such template.

    The id comes from ``hold_new_id`` with the project in it, so it names no other project's template.
    """
    return (
        await db.execute(
            select(ExtractionTemplateVersion.id)
            .where(ExtractionTemplateVersion.project_template_id == template_id)
            .order_by(ExtractionTemplateVersion.version)
            .limit(1)
        )
    ).scalar_one_or_none()


def _created(template_id: UUID, version_id: UUID) -> CloneTemplateResponse:
    return CloneTemplateResponse(
        project_template_id=template_id,
        version_id=version_id,
        entity_type_count=1,
        field_count=0,
        created=True,
    )
