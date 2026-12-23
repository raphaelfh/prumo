"""Start an AI draft of the protocol, read its state, close one that was never queued.

``start_draft`` is flush-only and never kicks the worker: the endpoint commits first. The
role and credential gate (``assert_ai_kickoff``, ``role="manager"``) runs in the endpoint,
which hands this service the engine it checked. The text is private: it reaches the draft
row and, on the state read, its author; never a log line or an error.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.core.integrity import violates_constraint
from app.core.logging import get_logger
from app.llm.prompts import protocol_draft as prompt
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import EngineProblem, ProtocolDraftRead, ProtocolDraftState
from app.services.engine_credentials import assert_engine_ready
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError
from app.services.profile_names import profile_names
from app.services.protocol_draft_fields import source_of
from app.services.protocol_version_service import latest_version_number
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError

#: How long a draft may wait for a worker before it counts as stopped.
QUEUE_SECONDS = 300

logger = get_logger(__name__)


def _already_running() -> AppError:
    return AppError(
        code=ApiErrorCode.PROTOCOL_DRAFT_ACTIVE,
        message="A draft is already running for this project.",
        status_code=409,
    )


async def _seen_version(db: AsyncSession, project_id: UUID) -> int:
    return await latest_version_number(db, project_id) or 0


async def start_draft(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, text: str, engine: LlmTarget
) -> UUID:
    """One open draft for the project (flush only). ``text`` is already cleaned."""
    # The project row first: it orders two starts, and it is the writer's lock order.
    await ProjectRepository(db).lock_for_update(project_id)
    drafts = ProtocolDraftRepository(db)
    seen = await _seen_version(db, project_id)
    found = await drafts.latest(project_id)
    if found is not None and found[0].outcome is None:
        open_draft, expired = found
        if not expired:
            raise _already_running()
        await drafts.finish(
            project_id, open_draft.id, outcome="failed", error_code="STOPPED", seen_version=seen
        )
    if not queue_health.is_queue_available():
        raise QueueUnavailableError
    source = source_of(text)
    try:
        draft = await drafts.add(
            project_id=project_id,
            created_by=user_id,
            source=source,
            input_text=text,
            engine=engine.model_dump(mode="json"),
            prompt={
                "name": prompt.NAME,
                "version": prompt.VERSION,
                "system_prompt": prompt.system_prompt(source),
            },
            seen_version=seen,
            queue_seconds=QUEUE_SECONDS,
        )
    except DBAPIError as error:
        # The database's error quotes the row, text included: it goes no further.
        if isinstance(error, IntegrityError) and violates_constraint(
            error, "uq_protocol_drafts_one_open"
        ):
            raise _already_running() from None
        logger.error(
            "protocol_draft_insert_failed",
            project_id=str(project_id),
            error_type=type(error).__name__,
        )
        raise AppError(
            code=ApiErrorCode.UNEXPECTED_ERROR,
            message="The draft could not be saved.",
            status_code=500,
        ) from None
    return draft.id


async def _engine_problem(
    db: AsyncSession, project_id: UUID, user_id: UUID
) -> EngineProblem | None:
    try:
        await assert_engine_ready(db, project_id=project_id, user_id=user_id)
    except MissingCredentialError:
        return "MISSING_API_KEY"
    except EngineRetiredError:
        return "ENGINE_RETIRED"
    except ConnectionUnavailableError:
        return "LLM_ENDPOINT_UNAVAILABLE"
    return None


async def _latest_read(
    db: AsyncSession, project_id: UUID, user_id: UUID
) -> ProtocolDraftRead | None:
    found = await ProtocolDraftRepository(db).latest(project_id)
    if found is None:
        return None
    draft, expired = found
    status, error_code = draft.outcome, draft.error_code
    if status is None:
        # Past its deadline it is over for the reader, before anything writes that.
        status, error_code = ("failed", "STOPPED") if expired else ("running", None)
    elif draft.seen_version < await _seen_version(db, project_id):
        return None  # a finished draft is news only until the next save
    mine = draft.created_by == user_id
    names = await profile_names(db, {draft.created_by})
    skipped = (draft.result or {}).get("skipped", [])
    return ProtocolDraftRead.model_validate(
        {
            "id": draft.id,
            "status": status,
            "source": draft.source,
            "mine": mine,
            "author_name": names.get(draft.created_by),
            "created_at": draft.created_at,
            "error_code": error_code,
            "version": draft.seen_version if status == "done" else None,
            "filled": draft.filled,
            "skipped": [item["key"] for item in skipped],
            "input_text": draft.input_text if mine and status in ("failed", "nothing") else None,
        }
    )


async def draft_state(db: AsyncSession, project_id: UUID, *, user_id: UUID) -> ProtocolDraftState:
    """What the caller sees: why they could not start a draft, and the latest one."""
    return ProtocolDraftState(
        engine_problem=await _engine_problem(db, project_id, user_id),
        draft=await _latest_read(db, project_id, user_id),
    )


async def close_unqueued(db: AsyncSession, project_id: UUID, draft_id: UUID) -> None:
    """The enqueue failed: the draft stops, unless a worker already took it (flush only)."""
    await ProtocolDraftRepository(db).finish(
        project_id,
        draft_id,
        outcome="failed",
        error_code="STOPPED",
        seen_version=await _seen_version(db, project_id),
        unclaimed=True,
    )
