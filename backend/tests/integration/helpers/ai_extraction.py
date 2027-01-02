"""Driving ``AiExtraction.run_from_request`` end to end against Postgres.

The model is the recorded fake (``tests/fakes/recorded_llm.py``); everything
else is real: the run gate, the pinned tree, the article text assembled from
seeded ``article_text_blocks`` (so evidence anchors resolve), the landing.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.extractor import StructuredCall
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.extraction_attempt import ExtractionAttempt
from app.schemas.extraction import SectionExtractionRequest
from app.schemas.llm_target import LlmTarget
from app.services.ai_extraction import (
    AiExtraction,
    BatchExtractionResult,
    SectionExtractionResult,
)
from app.services.ai_extraction._pipeline import Pipeline
from app.services.engine_credentials import EngineCredentials
from app.services.extraction_attempt_service import ExtractionAttemptService
from app.services.llm_engine_service import resolve_engine
from app.services.run_engine_freeze import freeze_attempt_engine, read_attempt_engine
from app.services.run_lifecycle_service import RunLifecycleService
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED

#: Offline credentials: ``build_model`` constructs a client, the fake answers.
TEST_CREDENTIALS = EngineCredentials("sk-test", None, None, None, None)

_BBOX = {"x": 0.0, "y": 0.0, "width": 400.0, "height": 12.0}


async def kickoff(
    db: AsyncSession,
    payload: SectionExtractionRequest,
    user_id: UUID = SEED.primary_profile,
    engine: LlmTarget | None = None,
) -> ExtractionAttempt:
    """The attempt a person's request starts, on ``engine`` or the one in force now."""
    attempt = await ExtractionAttemptService(db).prepare_request(
        payload, user_id, job_id=str(uuid4())
    )
    await db.begin_nested()  # the commit ended the savepoint ``db_session`` lives in
    await freeze_attempt_engine(
        db, attempt.id, engine or await resolve_engine(db, payload.project_id, user_id)
    )
    return attempt


@dataclass(frozen=True)
class Delivery:
    """A request run the way the worker runs it: under an attempt, on its
    frozen engine and its stored payload."""

    db: AsyncSession
    user_id: UUID
    attempt_id: UUID | None
    options: dict[str, Any]

    async def run_from_request(
        self, payload: SectionExtractionRequest, engine: LlmTarget | None = None
    ) -> SectionExtractionResult | BatchExtractionResult:
        attempt_id = self.attempt_id
        if attempt_id is None:
            attempt = await kickoff(self.db, payload, self.user_id, engine)
            attempt_id, payload = attempt.id, SectionExtractionRequest(**attempt.request_payload)
        return await AiExtraction(
            self.db,
            str(self.user_id),
            attempt_id=attempt_id,
            engine=await read_attempt_engine(self.db, attempt_id),
            **self.options,
        ).run_from_request(payload)


def extraction(
    db: AsyncSession,
    llm: StructuredCall,
    *,
    user_id: UUID = SEED.primary_profile,
    attempt_id: UUID | None = None,
    owns_transactions: bool = False,
    storage: Any = None,
    usage_sink: RecordingUsageSink | None = None,
    credentials: EngineCredentials = TEST_CREDENTIALS,
) -> Delivery:
    """The real service on ``llm``, a fake unless the test replaces the wire,
    under ``attempt_id`` or the attempt its request prepares; metering goes to
    ``usage_sink`` (a fresh recording fake when omitted), never to the
    ledger table on the shared test connection."""
    return Delivery(
        db,
        user_id,
        attempt_id,
        {
            "storage": storage,
            "trace_id": "ai-extraction-test",
            "credentials": credentials,
            "owns_transactions": owns_transactions,
            "llm": llm,
            "usage_sink": usage_sink if usage_sink is not None else RecordingUsageSink(),
        },
    )


def pipeline(db: AsyncSession, llm: StructuredCall) -> Pipeline:
    """One request's pipeline, for the steps that land nothing."""
    return Pipeline(
        db,
        user_id=str(SEED.primary_profile),
        storage=None,  # type: ignore[arg-type]
        trace_id="ai-extraction-test",
        engine=LlmTarget(provider="openai", model="gpt-5.6-luna"),
        credentials=TEST_CREDENTIALS,
        attempt_id=uuid4(),
        owns_transactions=False,
        llm=llm,
        usage_sink=RecordingUsageSink(),
        allow_global_key=True,
    )


def request(**overrides: Any) -> SectionExtractionRequest:
    """A request on the seeded coordinate."""
    return SectionExtractionRequest(
        **{
            "project_id": SEED.primary_project,
            "article_id": SEED.primary_article,
            "template_id": SEED.primary_template,
            **overrides,
        }
    )


async def run_in_extract(
    db: AsyncSession,
    *,
    project_id: UUID = SEED.primary_project,
    article_id: UUID = SEED.primary_article,
    template_id: UUID = SEED.primary_template,
) -> ExtractionRun:
    """A run on the coordinate, advanced to EXTRACT."""
    lifecycle = RunLifecycleService(db)
    run = await lifecycle.create_run(
        project_id=project_id,
        article_id=article_id,
        project_template_id=template_id,
        user_id=SEED.primary_profile,
    )
    run = await lifecycle.advance_stage(
        run_id=run.id, target_stage=ExtractionRunStage.EXTRACT, user_id=SEED.primary_profile
    )
    await db.flush()
    return run


async def attempt_on(
    db: AsyncSession, run: ExtractionRun, *, mode: str = "fast"
) -> ExtractionAttempt:
    """An attempt on ``run`` owned by the seeded profile: a generation under
    it keeps each proposal's ``generation_snapshot``. Its frozen engine (in
    ``mode``) is the one the generation runs."""
    attempt = ExtractionAttempt(
        request_id=uuid4(),
        owner_id=SEED.primary_profile,
        project_id=run.project_id,
        article_id=run.article_id,
        template_id=run.template_id,
        run_id=run.id,
        request_payload={},
        engine={"provider": "openai", "model": "gpt-5.6-luna", "mode_requested": mode},
    )
    db.add(attempt)
    await db.flush()
    return attempt


async def seed_article_text(
    db: AsyncSession,
    *paragraphs: str,
    article_id: UUID = SEED.primary_article,
    project_id: UUID = SEED.primary_project,
) -> UUID:
    """Make ``paragraphs`` the article's latest PDF, parsed into text blocks.

    The prompt input is assembled from these blocks and evidence quotes anchor
    to them, so no storage or parser runs. Returns the file id.
    """
    file_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.article_files "
            "(id, project_id, article_id, file_type, storage_key, original_filename, "
            " extraction_status, created_at) "
            "VALUES (:id, :pid, :aid, 'application/pdf', :key, 'article.pdf', 'parsed', "
            " now() + interval '1 day')"
        ),
        {
            "id": file_id,
            "pid": project_id,
            "aid": article_id,
            "key": f"seed/{file_id}.pdf",
        },
    )
    offset = 0
    for index, paragraph in enumerate(paragraphs or ("An article.",)):
        await db.execute(
            text(
                "INSERT INTO public.article_text_blocks "
                "(id, article_file_id, page_number, block_index, text, char_start, char_end, "
                " bbox, block_type) "
                "VALUES (:id, :fid, 1, :idx, :text, :start, :end, CAST(:bbox AS jsonb), "
                " 'paragraph')"
            ),
            {
                "id": uuid4(),
                "fid": file_id,
                "idx": index,
                "text": paragraph,
                "start": offset,
                "end": offset + len(paragraph),
                "bbox": json.dumps(_BBOX),
            },
        )
        offset += len(paragraph) + 1
    await db.flush()
    return file_id
