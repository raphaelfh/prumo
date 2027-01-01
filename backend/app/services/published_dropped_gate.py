"""Finalize gate of a revision: no published answer leaves the article unnoticed.

``RunLifecycleService.reopen_run`` copies what the article had published into
the revision as ``source='system'`` proposals. They are nobody's answer, and
publishing takes answers only, so a value with no answer in its place would be
gone from the new version without a word. Why it has none does not matter: never
touched, typed and erased, kept and undone, or cleared. The count here is what
every publish refuses on until the person names it. The run screen shows the
same number before it asks (``frontend/lib/runs/unkeptPublished.ts``).
"""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun
from app.models.extraction_workflow import ExtractionProposalRecord, ExtractionProposalSource
from app.services.extraction_snapshot import entity_types_for_version
from app.services.value_semantics import is_value_filled


async def dropped_published_count(
    db: AsyncSession, run: ExtractionRun, *, answered: Collection[tuple[UUID, UUID]]
) -> int:
    """How many values published before the reopen this revision has no answer for.

    ``answered``: the (entry, question) pairs somebody's answer or a final answer fills. A
    question that is no longer on the run's form is left out: nobody could keep it.
    """
    rows = (
        await db.execute(
            select(
                ExtractionProposalRecord.instance_id,
                ExtractionProposalRecord.field_id,
                ExtractionProposalRecord.proposed_value,
            ).where(
                ExtractionProposalRecord.run_id == run.id,
                ExtractionProposalRecord.source == ExtractionProposalSource.SYSTEM.value,
            )
        )
    ).all()
    open_coords: set[tuple[UUID, UUID]] = {
        (instance_id, field_id)
        for instance_id, field_id, value in rows
        if (instance_id, field_id) not in answered and is_value_filled(value)
    }
    if not open_coords:
        return 0
    on_form = {
        field.id
        for section in await entity_types_for_version(
            db, version_id=run.version_id, template_id=run.template_id
        )
        for field in section.fields
    }
    return sum(field_id in on_form for _, field_id in open_coords)
