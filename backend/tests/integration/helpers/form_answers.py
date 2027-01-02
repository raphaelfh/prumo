"""An answer in the form of an article: what makes a form somebody's work."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionEntityType, ExtractionField, ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_workflow import ExtractionProposalRecord, ExtractionReviewerDecision
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import run_in_extract_at


async def form_cell(db: AsyncSession, run: ExtractionRun) -> tuple[UUID, UUID]:
    """(entry, question) of a top-level section of the run's form, made when it has none."""
    section = await db.scalar(
        select(ExtractionEntityType)
        .where(
            ExtractionEntityType.project_template_id == run.template_id,
            ExtractionEntityType.parent_entity_type_id.is_(None),
        )
        .order_by(ExtractionEntityType.sort_order)
        .limit(1)
    )
    assert section is not None
    field_id = await db.scalar(
        select(ExtractionField.id).where(ExtractionField.entity_type_id == section.id).limit(1)
    )
    if field_id is None:
        field_id = uuid4()
        db.add(
            ExtractionField(
                id=field_id,
                entity_type_id=section.id,
                name="answered",
                label="Answered",
                field_type="text",
                is_required=False,
                sort_order=0,
            )
        )
    entry_id = await db.scalar(
        select(ExtractionInstance.id)
        .where(
            ExtractionInstance.article_id == run.article_id,
            ExtractionInstance.entity_type_id == section.id,
        )
        .limit(1)
    )
    if entry_id is None:
        entry_id = uuid4()
        db.add(
            ExtractionInstance(
                id=entry_id,
                project_id=run.project_id,
                article_id=run.article_id,
                template_id=run.template_id,
                entity_type_id=section.id,
                label="Answered",
                created_by=run.created_by,
            )
        )
    await db.flush()
    return entry_id, field_id


async def answer_form(db: AsyncSession, run: ExtractionRun) -> None:
    """Whoever opened the run answers one question of it; flush only."""
    entry_id, field_id = await form_cell(db, run)
    db.add(
        ExtractionReviewerDecision(
            run_id=run.id,
            instance_id=entry_id,
            field_id=field_id,
            reviewer_id=run.created_by,
            decision="edit",
            value={"value": "x"},
            created_at=datetime.now(UTC),
        )
    )
    await db.flush()


async def open_form(db: AsyncSession, project_id: UUID, article_id: UUID) -> ExtractionRun:
    """A form of its own, opened for the article."""
    templates = TemplateFactory(db, project_id, SEED.primary_profile)
    template_id = await templates.create(name=f"t-{uuid4().hex}")
    await templates.add_study_section(template_id, name="study")
    return await run_in_extract_at(
        db, project_id=project_id, article_id=article_id, template_id=template_id
    )


async def extract_article(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    """Extraction work on the article: a form of its own, opened and with one answer."""
    await answer_form(db, await open_form(db, project_id, article_id))


async def propose_in_form(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    """A form of the article in which the AI proposed one value and nobody answered."""
    run = await open_form(db, project_id, article_id)
    entry_id, field_id = await form_cell(db, run)
    db.add(
        ExtractionProposalRecord(
            run_id=run.id,
            instance_id=entry_id,
            field_id=field_id,
            source="ai",
            proposed_value={"value": "x"},
        )
    )
    await db.flush()
