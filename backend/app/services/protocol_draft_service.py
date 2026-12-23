"""Start an AI draft of the protocol, read its state, close one that was never queued.

``start_draft`` is flush-only and never kicks the worker: the endpoint commits first. The
role and credential gate (``assert_ai_kickoff``, ``role="manager"``) runs in the endpoint,
which hands this service the engine it checked. The text is private: it reaches the draft
row and, on the state read, its author; never a log line or an error.

The state read has two sides. The author keeps their own draft that gave back nothing
(failed, nothing, or past its deadline) for ``TEXT_KEPT_FOR``, whatever happened since,
until they start another. Everybody else sees only the project's latest draft, never a
text, and an ended one only until the protocol is saved again.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError
from app.core.integrity import violates_constraint
from app.core.logging import get_logger
from app.llm.prompts import protocol_draft as prompt
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import LatestDraft, ProtocolDraftRepository
from app.schemas.common import ApiErrorCode
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol_draft import (
    DraftErrorCode,
    EngineProblem,
    ProtocolDraftRead,
    ProtocolDraftState,
)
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
    db: AsyncSession,
    project_id: UUID,
    *,
    user_id: UUID,
    request_id: UUID,
    text: str,
    engine: LlmTarget,
) -> UUID | None:
    """One open draft for the project (flush only). ``text`` is already cleaned.

    ``None`` when this request of theirs already made one, whatever came of it.
    """
    # The project row first: it orders two starts, and it is the writer's lock order.
    if await ProjectRepository(db).lock_for_update(project_id) is None:
        raise NotFoundError("Project")
    drafts = ProtocolDraftRepository(db)
    if await drafts.latest(project_id, created_by=user_id, request_id=request_id) is not None:
        return None
    seen = await _seen_version(db, project_id)
    found = await drafts.latest(project_id)
    if found is not None and found.draft.outcome is None:
        if not found.expired:
            raise _already_running()
        await drafts.finish(
            project_id, found.draft.id, outcome="failed", error_code="STOPPED", seen_version=seen
        )
    if not queue_health.is_queue_available():
        raise QueueUnavailableError
    source = source_of(text)
    try:
        draft = await drafts.add(
            project_id=project_id,
            created_by=user_id,
            request_id=request_id,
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


def _status(found: LatestDraft) -> tuple[str, DraftErrorCode | str | None]:
    """The status and error code a reader sees."""
    if found.draft.outcome is not None:
        return found.draft.outcome, found.draft.error_code
    # Past its deadline it is over for the reader, before anything writes that.
    return ("failed", "STOPPED") if found.expired else ("running", None)


def _gave_nothing(found: LatestDraft) -> bool:
    return _status(found)[0] in ("failed", "nothing")


async def _read(
    db: AsyncSession, project_id: UUID, found: LatestDraft, user_id: UUID
) -> ProtocolDraftRead:
    draft = found.draft
    status, error_code = _status(found)
    mine = draft.created_by == user_id
    names = await profile_names(db, {draft.created_by})
    input_text = None
    if mine and _gave_nothing(found):
        input_text = await ProtocolDraftRepository(db).input_text(project_id, draft.id)
    return ProtocolDraftRead.model_validate(
        {
            "id": draft.id,
            "request_id": draft.request_id if mine else None,
            "status": status,
            "source": draft.source,
            "mine": mine,
            "author_name": names.get(draft.created_by),
            "created_at": draft.created_at,
            "error_code": error_code,
            "version": draft.seen_version if status == "done" else None,
            "filled": draft.filled,
            "skipped": [
                {"key": item["key"], "reason": item.get("reason")} for item in found.skipped
            ],
            "input_text": input_text,
        }
    )


async def _is_news(db: AsyncSession, project_id: UUID, found: LatestDraft, user_id: UUID) -> bool:
    """Whether the project's latest draft is still shown to this caller."""
    if _status(found)[0] == "running":
        return True
    if found.draft.created_by == user_id and _gave_nothing(found):
        return found.recent
    return found.draft.seen_version >= await _seen_version(db, project_id)


async def draft_state(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, request_id: UUID | None = None
) -> ProtocolDraftState:
    """What the caller sees: why they could not start, the latest draft, their unused text.

    ``request_id``: the answer to a start. It always shows the draft that request made, as
    ``kept`` when it is no longer the one shown.
    """
    drafts = ProtocolDraftRepository(db)
    latest = await drafts.latest(project_id)
    draft = kept = None
    if latest is not None:
        if await _is_news(db, project_id, latest, user_id):
            draft = await _read(db, project_id, latest, user_id)
        if latest.draft.created_by != user_id:
            own = await drafts.latest(project_id, created_by=user_id)
            if own is not None and own.recent and _gave_nothing(own):
                kept = await _read(db, project_id, own, user_id)
    if request_id is not None and (draft is None or draft.request_id != request_id):
        asked = await drafts.latest(project_id, created_by=user_id, request_id=request_id)
        if asked is not None:
            kept = await _read(db, project_id, asked, user_id)
    return ProtocolDraftState(
        engine_problem=await _engine_problem(db, project_id, user_id), draft=draft, kept=kept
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
