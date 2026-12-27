"""The protocol page and its facts: auth and envelope only, the rest in services.

Members of any role read it; a manager writes it. Both guards answer 403 for an
outsider AND for a project that does not exist, so the routes are no existence oracle.
"""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request, Response, status
from pydantic import Field

from app.api.deps.security import (
    is_project_manager,
    require_project_manager,
    require_project_scope,
)
from app.core.deps import DbSession
from app.core.logging import get_logger
from app.schemas.common import ApiResponse
from app.schemas.protocol import (
    ProtocolRead,
    ProtocolRefusalResponse,
    ProtocolRestore,
    ProtocolSave,
    ProtocolSearchSave,
    ProtocolStrategyChangedResponse,
    ProtocolTypeConfirm,
    ProtocolVersionDetail,
    ProtocolVersionPage,
)
from app.schemas.protocol_facts import ProtocolCriteriaWrite, ProtocolFacts
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.services.exports.protocol.docx_file import render
from app.services.protocol_facts_service import protocol_facts, set_criteria
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_marks import versions_with_marks
from app.services.protocol_page_service import (
    confirm_review_type,
    read_protocol,
    restore_version,
    save_protocol,
)
from app.services.protocol_version_service import version_detail
from app.services.protocol_word_service import protocol_word
from app.services.search.protocol_save import save_to_protocol
from app.utils.opaque_cursor import INT4_MAX
from app.utils.rate_limiter import limiter

router = APIRouter()
logger = get_logger(__name__)

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


@router.get(
    "/{project_id}/protocol",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        }
    },
)
@limiter.limit("60/minute")
async def read_project_protocol(
    project_id: UUID,
    request: Request,
    db: DbSession,
    viewer: UUID = Depends(require_project_scope),
) -> ApiResponse[ProtocolRead]:
    """The protocol text, its version numbers, the AI marks, and whether the caller may edit."""
    can_edit = await is_project_manager(db, project_id, viewer)
    page = await read_protocol(db, project_id, can_edit=can_edit)
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/{project_id}/protocol/word",
    response_model=None,
    dependencies=[Depends(require_project_scope)],
    responses={
        status.HTTP_200_OK: {"description": "The saved protocol as a Word file"},
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "Refused: the protocol has no text yet (PROTOCOL_EMPTY)"
        },
    },
)
@limiter.limit("10/minute")
async def download_protocol_word(
    project_id: UUID,
    request: Request,  # noqa: ARG001
    db: DbSession,
) -> Response | ApiResponse[None]:
    """The saved protocol as a Word file, in PRISMA-P order, showing its gaps."""
    started, now = time.perf_counter(), datetime.now(UTC)
    word = await protocol_word(db, project_id, now=now)
    await db.commit()  # nothing was written: this releases the project row before rendering
    body = await asyncio.to_thread(render, word.title, word.blocks, now=now)
    logger.info(
        "protocol_word_made",
        project_id=str(project_id),
        version=word.version,
        bytes=len(body),
        ms=round((time.perf_counter() - started) * 1000),
    )
    return Response(
        content=body,
        media_type=_DOCX,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{word.filename}"',
        },
    )


@router.patch(
    "/{project_id}/protocol",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "model": ProtocolRefusalResponse,
            "description": "Refused: a field changed since the caller read it",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "Unknown or invalid field, a repeated or unknown keep, or a NUL character"
        },
    },
)
@limiter.limit("30/minute")
async def save_project_protocol(
    project_id: UUID,
    body: ProtocolSave,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolRead]:
    """Save the fields sent, merged field by field with what others saved since the read."""
    page = await save_protocol(
        db,
        project_id,
        user_id=manager,
        base_version=body.base_version,
        fields=body.fields,
        note=body.note,
        keep=body.keep,
    )
    await db.commit()
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/protocol/search",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "model": ProtocolRefusalResponse | ProtocolStrategyChangedResponse,
            "description": "Refused: somebody typed the search text and no placement was sent "
            "(STRATEGY_TEXT_TYPED), a field changed since the caller read it (FIELD_CLASH), or "
            "another version of the strategy is stored (STRATEGY_CHANGED, without details)",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A strategy with nothing to search, dates or languages beside a "
            "strategy of concepts, a field outside the searches section, an unknown or invalid "
            "field, or a NUL character"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The strategy was saved by a newer version of prumo"
        },
    },
)
@limiter.limit("30/minute")
async def save_protocol_search(
    project_id: UUID,
    body: ProtocolSearchSave,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolRead]:
    """Save the search strategy to the protocol: its query, its limits and the fields sent."""
    page = await save_to_protocol(db, project_id, user_id=manager, body=body)
    await db.commit()
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/protocol/review-type/confirm",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "Unknown review type"},
    },
)
@limiter.limit("30/minute")
async def confirm_protocol_review_type(
    project_id: UUID,
    body: ProtocolTypeConfirm,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolRead]:
    """Record a review type nobody chose as chosen; nothing when it changed or was chosen."""
    page = await confirm_review_type(db, project_id, user_id=manager, seen=body.review_type)
    await db.commit()
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/protocol/marks",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "Refused: the protocol or its marks changed since the caller read "
            "them (PROTOCOL_CHANGED), the step is not possible now (PROTOCOL_MARK_NOT_POSSIBLE), "
            "or a withdrawal after screening began (SCREENING_BEGUN)"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "An unknown key or kind, a reason without an amendment, over 2,000 "
            "characters, or a NUL character"
        },
    },
)
@limiter.limit("30/minute")
async def mark_project_protocol(
    project_id: UUID,
    body: ProtocolMarkRequest,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolRead]:
    """Mark the protocol as final, record an amendment, or withdraw the mark."""
    await mark_protocol(db, project_id, author_id=manager, body=body)
    page = await read_protocol(db, project_id, can_edit=True)
    await db.commit()
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/{project_id}/protocol/facts",
    dependencies=[Depends(require_project_scope)],
    response_model=ApiResponse[ProtocolFacts],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_404_NOT_FOUND: {
            "description": "No such version in this project, or ``final`` with nothing final"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "version is neither a number in range nor ``final``"
        },
    },
)
@limiter.limit("60/minute")
async def read_protocol_facts(
    project_id: UUID,
    request: Request,
    db: DbSession,
    version: Annotated[int, Field(ge=1, le=INT4_MAX)] | Literal["final"] | None = Query(
        default=None,
        description="A saved version, or ``final`` for the one marked; the live text when "
        "left out.",
    ),
) -> ApiResponse[ProtocolFacts]:
    """What the protocol says: live, at one saved version, or as marked final."""
    facts = await protocol_facts(db, project_id, at=version)
    return ApiResponse.success(facts, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/protocol/criteria",
    response_model=ApiResponse[ProtocolFacts],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "Refused: the protocol already has criteria (PROTOCOL_HAS_CRITERIA)"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No criterion, too many or too long, an unknown key, or a NUL character"
        },
    },
)
@limiter.limit("30/minute")
async def set_protocol_criteria(
    project_id: UUID,
    body: ProtocolCriteriaWrite,
    request: Request,
    db: DbSession,
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolFacts]:
    """Write the first general criteria; refused once the protocol has any."""
    facts = await set_criteria(db, project_id, body, user_id=manager)
    await db.commit()
    return ApiResponse.success(facts, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/{project_id}/protocol/versions",
    dependencies=[Depends(require_project_scope)],
    response_model=ApiResponse[ProtocolVersionPage],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "before or limit out of range"},
    },
)
@limiter.limit("60/minute")
async def list_protocol_versions(
    project_id: UUID,
    request: Request,
    db: DbSession,
    before: int | None = Query(default=None, ge=1, le=INT4_MAX),
    limit: int = Query(default=20, ge=1, le=100),
) -> ApiResponse[ProtocolVersionPage]:
    """The versions of the protocol, newest first: who, how, what fields, and when; and
    the marks on them."""
    page = await versions_with_marks(db, project_id, before=before, limit=limit)
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.get(
    "/{project_id}/protocol/versions/{number}",
    dependencies=[Depends(require_project_scope)],
    response_model=ApiResponse[ProtocolVersionDetail],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_404_NOT_FOUND: {"description": "No such version in this project"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "number out of range"},
    },
)
@limiter.limit("60/minute")
async def read_protocol_version(
    project_id: UUID,
    request: Request,
    db: DbSession,
    number: int = Path(ge=1, le=INT4_MAX),
) -> ApiResponse[ProtocolVersionDetail]:
    """One version: its text as it stood and the fields it changed."""
    detail = await version_detail(db, project_id, number)
    return ApiResponse.success(detail, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/protocol/versions/{number}/restore",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a manager of the project, or no such project"
        },
        status.HTTP_404_NOT_FOUND: {"description": "No such version in this project"},
        status.HTTP_409_CONFLICT: {
            "model": ProtocolRefusalResponse,
            "description": "Refused: the protocol changed since the caller read it",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"description": "number or base_version invalid"},
    },
)
@limiter.limit("30/minute")
async def restore_protocol_version(
    project_id: UUID,
    request: Request,
    body: ProtocolRestore,
    db: DbSession,
    number: int = Path(ge=1, le=INT4_MAX),
    manager: UUID = Depends(require_project_manager),
) -> ApiResponse[ProtocolRead]:
    """Bring a version back as a new one: the text, the AI marks and the switch."""
    page = await restore_version(
        db, project_id, number=number, user_id=manager, base_version=body.base_version
    )
    await db.commit()
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))
