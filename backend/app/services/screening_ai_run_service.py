"""Start, cancel and read an AI pre-screen run.

``start`` is flush-only and NEVER kicks the worker: the endpoint commits first and then
kicks (``screening_ai_tasks.kick_screening_ai_run``), so a worker that starts at once
finds the committed run. The role and credential gate (``assert_ai_kickoff``,
``role="manager"``) runs in the endpoint and hands this service the engine it checked.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.prompts import screening_title_abstract as prompt_module
from app.models.screening_ai import ScreeningAiRun
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_repository import RunCounts, ScreeningAiRepository, is_active
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.screening_ai import (
    RunKey,
    RunPrompt,
    ScreeningAiCountsRead,
    ScreeningAiEngineRead,
    ScreeningAiPromptRead,
    ScreeningAiRunRead,
    ScreeningAiStateRead,
)
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.project_ai_context import (
    protocol_exclusion_reasons,
    protocol_inclusion_criteria,
    review_question_of,
)
from app.services.screening_ai_snapshot import snapshot_criteria
from app.services.screening_config_service import ProjectNotFoundError
from app.services.screening_errors import ScreeningStateError, not_configured
from app.services.screening_policy import load_policy
from app.services.screening_settings import ai_visible_of, ai_visible_since_of
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError

#: Serializes starts per project (with the project id as the other half of the key).
SCREENING_AI_RUN_LOCK = UUID("5f0b6a9e-3c4d-4a57-9d1e-7a2c8e41b603")

#: THE hard ceiling on the assignments one run may cover: every assignment is one model call
#: on the manager's (or the project's) key, so a start over it is refused with the count.
MAX_ASSIGNMENTS_PER_RUN = 5000


@dataclass(frozen=True, slots=True)
class StartedRun:
    run_id: UUID


class ScreeningAiRunService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = ScreeningAiRepository(db)

    async def start(self, project_id: UUID, created_by: UUID, engine: LlmTarget) -> StartedRun:
        """Freeze the protocol criteria, the engine and the selection into one run (flush only)."""
        project = await ProjectRepository(self.db).get_by_id(project_id)
        if project is None:
            raise ProjectNotFoundError
        # Every article has an assignment, so nothing else stops a run on a project that does
        # not screen.
        if not (await load_policy(self.db, project_id)).configured:
            raise not_configured()
        question = review_question_of(project)
        criteria = snapshot_criteria(
            protocol_inclusion_criteria(
                project.picots_config_ai_review, project.eligibility_criteria
            ),
            protocol_exclusion_reasons(
                project.picots_config_ai_review, project.eligibility_criteria
            ),
        )
        if question.text is None or not criteria:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_NO_PROTOCOL,
                "Add the review question and at least one inclusion or exclusion criterion to "
                "the protocol before running an AI pre-screen.",
            )
        await take_advisory_xact_lock(self.db, project_id, SCREENING_AI_RUN_LOCK)
        if await self.repo.active_run(project_id) is not None:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_RUN_ACTIVE, "An AI pre-screen is already running."
            )
        if not await queue_health.queue_available():
            raise QueueUnavailableError
        prompt = RunPrompt(
            name=prompt_module.NAME,
            version=prompt_module.VERSION,
            protocol_revision=question.revision,
            review_question=question.text,
            criteria=criteria,
            system_prompt=prompt_module.SYSTEM_PROMPT,
        )
        key = RunKey(
            provider=engine.provider,
            model=engine.model,
            prompt_version=prompt.version,
            protocol_revision=prompt.protocol_revision,
        )
        assignment_ids = await self.repo.eligible_assignment_ids(project_id, key)
        if not assignment_ids:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_NOTHING_TO_RUN,
                "No records left to read: each one already has a suggestion from this engine "
                "and protocol, or is selected elsewhere.",
            )
        if len(assignment_ids) > MAX_ASSIGNMENTS_PER_RUN:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_RUN_TOO_LARGE,
                f"A pre-screen covers at most {MAX_ASSIGNMENTS_PER_RUN} records; "
                f"this one would cover {len(assignment_ids)}.",
                {"count": len(assignment_ids), "limit": MAX_ASSIGNMENTS_PER_RUN},
            )
        run = await self.repo.add_run(
            project_id=project_id,
            created_by=created_by,
            engine=engine.model_dump(mode="json"),
            prompt=prompt.model_dump(mode="json"),
            assignment_ids=assignment_ids,
        )
        return StartedRun(run_id=run.id)

    async def cancel(self, project_id: UUID) -> None:
        run = await self.repo.active_run(project_id)
        if run is None:
            raise ScreeningStateError(
                ApiErrorCode.SCREENING_AI_NO_ACTIVE_RUN, "There is no AI pre-screen running."
            )
        await self.repo.cancel(run.id)

    async def state(self, project_id: UUID) -> ScreeningAiStateRead:
        settings = await self.repo.project_settings(project_id)
        visible, since = ai_visible_of(settings), ai_visible_since_of(settings)
        run = await self.repo.latest_run(project_id)
        if run is None:
            return ScreeningAiStateRead(run=None, ai_visible=visible, ai_visible_since=since)
        await self.db.refresh(run)  # a cancel in this transaction must read back
        return ScreeningAiStateRead(
            run=_read(run, await self.repo.counts(run)), ai_visible=visible, ai_visible_since=since
        )


def _read(run: ScreeningAiRun, counts: RunCounts) -> ScreeningAiRunRead:
    return ScreeningAiRunRead(
        id=run.id,
        created_at=run.created_at,
        cancelled_at=run.cancelled_at,
        active=is_active(run, counts),
        engine=ScreeningAiEngineRead(provider=run.engine["provider"], model=run.engine["model"]),
        prompt=ScreeningAiPromptRead(
            name=run.prompt["name"],
            version=run.prompt["version"],
            protocol_revision=run.prompt["protocol_revision"],
        ),
        counts=ScreeningAiCountsRead(
            total=counts.total,
            ok=counts.ok,
            failed=counts.failed,
            no_abstract=counts.no_abstract,
            unprocessed=counts.unprocessed,
        ),
    )
