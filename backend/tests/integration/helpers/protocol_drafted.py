"""An AI draft of a protocol that really ran: the real runner, a recorded model."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from pydantic_ai.models.test import TestModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.prompts import protocol_draft as prompt
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.services.protocol_draft_fields import source_of
from app.services.protocol_draft_runner import run_protocol_draft
from app.services.protocol_version_service import latest_version_number
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED

IDEA = "Does walking help adults after a stroke?"
PASTED = "word " * 300
QUESTION = "Does walking improve gait speed in adults after a stroke?"
QUESTION_KEY = "protocol_metadata.review_question"
REPLY: dict[str, Any] = {
    "review_title": "Walking after stroke: a systematic review",
    "review_type": "prognostic",
    "condition_studied": "Stroke",
    "protocol_metadata__review_question": QUESTION,
    "picots__population__inclusion": ["Aged 18 or over", "Had a stroke"],
}
#: The field keys ``REPLY`` fills in an empty protocol.
FILLED = {
    "review_title",
    "review_type",
    "condition_studied",
    QUESTION_KEY,
    "picots.population.inclusion",
}


async def drafted(
    db: AsyncSession,
    project_id: UUID,
    *,
    reply: dict[str, Any] = REPLY,
    user: UUID = SEED.primary_profile,
    body: str = IDEA,
) -> UUID:
    """A draft of ``user`` that ran to its end on ``body``, answered with ``reply``."""
    source = source_of(body)
    draft = await ProtocolDraftRepository(db).add(
        project_id=project_id,
        created_by=user,
        request_id=uuid4(),
        source=source,
        input_text=body,
        engine={"provider": "openai", "model": "gpt-test"},
        prompt={
            "name": prompt.NAME,
            "version": prompt.VERSION,
            "system_prompt": prompt.system_prompt(source),
        },
        deployment_key=False,
        seen_version=await latest_version_number(db, project_id) or 0,
        queue_seconds=300,
        kind="draft",
        choice=None,
        may_replace=False,
    )
    draft_id = draft.id
    await db.commit()

    async def model_for(*_args: Any, **_kwargs: Any) -> Any:
        return TestModel(), "user_byok"

    await run_protocol_draft(
        db,
        draft_id,
        llm=RecordedLlm(draft=reply),
        sink=RecordingUsageSink(),
        model_for=model_for,
    )
    return draft_id
