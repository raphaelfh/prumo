"""Converge the ``instrument`` code and the answer labels of seeded globals.

Lives outside ``app.seed`` because that module sits at its file-size cap.
``app.seed.main`` imports it function-locally (this module imports
``app.seed``'s template ids, so a top-level import there would be circular).
PROBAST+AI sets its own code in ``app.seed_probast_ai``'s converge.

``converge_seeded_globals`` is the seed entry point: it flushes first, since
``AsyncSessionLocal`` does not autoflush. Idempotent and boot-safe: every
statement writes only rows that differ.
The code reaches the clones; the labels do not, because a project's form is its own.
The draft-marker triggers (0048) live on entity types and fields, so updating
the template row never opens a draft on a clone.
"""

from uuid import UUID

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.claim_value import normalize_options
from app.models.extraction import (
    ExtractionEntityType,
    ExtractionField,
    ExtractionTemplateGlobal,
)
from app.seed import (
    _CHARMS_TEMPLATE_ID,
    _MM_TEMPLATE_ID,
    _PROBAST_TEMPLATE_ID,
    _QUADAS2_TEMPLATE_ID,
    backfill_llm_template_instructions,
)
from app.seed_answers import PROBAST_SIGNALING, QUADAS2_SIGNALING

GLOBAL_INSTRUMENTS: dict[UUID, str] = {
    _CHARMS_TEMPLATE_ID: "charms",
    _MM_TEMPLATE_ID: "charms_mm",
    _PROBAST_TEMPLATE_ID: "probast",
    _QUADAS2_TEMPLATE_ID: "quadas2",
}

# PROBAST+AI rewrites its own children at every boot, so it is not listed.
_SIGNALING_ANSWERS: dict[UUID, list[dict[str, str]]] = {
    _PROBAST_TEMPLATE_ID: normalize_options(PROBAST_SIGNALING),
    _QUADAS2_TEMPLATE_ID: normalize_options(QUADAS2_SIGNALING),
}

_COPY_TO_CLONES = text(
    "UPDATE public.project_extraction_templates t SET instrument = g.instrument "
    "FROM public.extraction_templates_global g "
    "WHERE t.global_template_id = g.id AND t.instrument IS DISTINCT FROM g.instrument"
)


async def converge_instrument_codes(session: AsyncSession) -> None:
    """Set each listed global's code, then copy every global's code to its clones."""
    for template_id, code in GLOBAL_INSTRUMENTS.items():
        await session.execute(
            update(ExtractionTemplateGlobal)
            .where(
                ExtractionTemplateGlobal.id == template_id,
                ExtractionTemplateGlobal.instrument != code,
            )
            .values(instrument=code)
        )
    await session.execute(_COPY_TO_CLONES)


async def converge_signaling_labels(session: AsyncSession) -> None:
    """Spell out the answers of a catalogue seeded when a label repeated its code.

    Only a question that offers exactly the instrument's codes is written, so its
    stored answers keep their meaning.
    """
    for template_id, answers in _SIGNALING_ANSWERS.items():
        codes = [answer["value"] for answer in answers]
        questions = await session.execute(
            select(ExtractionField.id, ExtractionField.allowed_values)
            .join(ExtractionEntityType, ExtractionEntityType.id == ExtractionField.entity_type_id)
            .where(ExtractionEntityType.template_id == template_id)
        )
        for field_id, stored in questions.all():
            options = normalize_options(stored)
            if options == answers or [option["value"] for option in options] != codes:
                continue
            await session.execute(
                update(ExtractionField)
                .where(ExtractionField.id == field_id)
                .values(allowed_values=answers)
            )


async def converge_seeded_globals(session: AsyncSession) -> None:
    """Flush the seeders' pending rows, then run the bulk converge passes.

    ``AsyncSessionLocal`` has ``autoflush=False``: on a fresh database the
    seeded globals are still pending here, and an unflushed bulk UPDATE would
    match none of them (CI's fresh seed shipped ``custom`` globals).
    """
    await session.flush()
    await converge_instrument_codes(session)
    await converge_signaling_labels(session)
    await backfill_llm_template_instructions(session)
