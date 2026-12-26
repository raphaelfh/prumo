"""Mark a protocol as final, record an amendment, or take the mark back.

One write, under the project row lock: everything it decides on is read after the lock.
A stored choice of who decides takes the row ``FOR UPDATE`` and a screening answer
``FOR SHARE``, so both wait for a mark, or the mark waits for them and then reads them.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError
from app.core.logging import get_logger
from app.models.protocol_mark import ProtocolMark
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_mark_repository import ProtocolMarkRepository
from app.schemas.common import ApiErrorCode
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.services.protocol_fields import field_values
from app.services.protocol_history import protocol_is_empty, review_type_chosen
from app.services.protocol_marks import Standing, changes_since, standing
from app.services.protocol_needs import protocol_needs
from app.services.protocol_page_service import LiveState, live_state
from app.services.protocol_version_service import record_state
from app.services.screening_policy import screening_began_at

logger = get_logger(__name__)

_MESSAGES = {
    ApiErrorCode.PROTOCOL_CHANGED: "The protocol changed since you read it.",
    ApiErrorCode.PROTOCOL_MARK_NOT_POSSIBLE: "The protocol does not allow this step now.",
    ApiErrorCode.SCREENING_BEGUN: "Screening has begun.",
}


def _refusal(code: ApiErrorCode) -> AppError:
    return AppError(code=code, message=_MESSAGES[code], status_code=status.HTTP_409_CONFLICT)


def _is_repeat(last: ProtocolMark | None, author_id: UUID, body: ProtocolMarkRequest) -> bool:
    """Whether ``last`` is what this very request made: its answer may have been lost."""
    return (
        last is not None
        and last.number == (body.last_mark or 0) + 1
        and last.kind == body.kind
        and last.author_id == author_id
        and last.reason == body.reason
        and (body.kind == "withdrawn" or last.version == body.base_version)
    )


async def _refuse_if_not_allowed(
    db: AsyncSession, project_id: UUID, kind: str, state: LiveState, current: Standing
) -> None:
    code = ApiErrorCode.PROTOCOL_MARK_NOT_POSSIBLE
    if kind == "final":
        empty = protocol_is_empty(field_values(state.snapshot), state.history)
        allowed = current.final is None and not empty
    elif kind == "amendment":
        allowed = current.marked is not None and bool(changes_since(current.marked, state.snapshot))
    else:
        allowed = current.final is not None and current.amendment is None
        if allowed and await screening_began_at(db, project_id) is not None:
            allowed, code = False, ApiErrorCode.SCREENING_BEGUN
    if not allowed:
        raise _refusal(code)


def _open_fields(state: LiveState) -> list[str]:
    values = field_values(state.snapshot)
    chosen = review_type_chosen(values["review_type"], history=state.history, stale=state.stale)
    return [need.key for need in protocol_needs(values, type_chosen=chosen) if need.missing]


async def mark_protocol(
    db: AsyncSession, project_id: UUID, *, author_id: UUID, body: ProtocolMarkRequest
) -> None:
    """Add the mark the request asks for, or refuse it with a 409. Flushes only.

    The same request again adds nothing. Otherwise the order is: what the caller saw,
    whether the step is allowed, the version, the mark.
    """
    if await ProjectRepository(db).lock_for_update(project_id) is None:
        raise NotFoundError("Project")
    state = await live_state(db, project_id)
    current = await standing(db, project_id)
    last = current.last
    if _is_repeat(last, author_id, body):
        return
    last_number = last.number if last else None
    if body.base_version != state.base_version or body.last_mark != last_number:
        raise _refusal(ApiErrorCode.PROTOCOL_CHANGED)
    await _refuse_if_not_allowed(db, project_id, body.kind, state, current)

    withdrawal = body.kind == "withdrawn"
    if withdrawal:
        assert current.final is not None  # allowed only while a mark is in force
        version = current.final.version
    else:
        version = await record_state(db, state.project, state.latest, state.snapshot)
    mark = ProtocolMark(
        project_id=project_id,
        number=(last_number or 0) + 1,
        kind=body.kind,
        version=version,
        reason=body.reason,
        author_id=author_id,
        screening_begun=not withdrawal and await screening_began_at(db, project_id) is not None,
        open_fields=[] if withdrawal else _open_fields(state),
    )
    await ProtocolMarkRepository(db).add(mark)
    logger.info(
        "protocol_marked",
        project_id=str(project_id),
        kind=mark.kind,
        number=mark.number,
        version=mark.version,
    )
