"""Key terms of screening: read them, add a word, take one back or hide it.

Auth and envelope only; the work lives in ``app.services.screening_term_service``. Every
line exists at two addresses with the same bodies: the project's, for the home and the lists,
and the record's, whenever a record is open. The record's project is the record's own, so
there is no second id to compare.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.scope import load_assignment_for_member
from app.api.deps.security import (
    ensure_project_reviewer,
    get_current_user_sub,
    require_project_scope,
)
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.screening import ScreeningAssignmentRef
from app.schemas.screening_terms import KeyTermAdd, KeyTermChange, KeyTermRead, KeyTermsRead
from app.services.screening_review_service import AssignmentNotFoundError
from app.services.screening_term_service import add_term, change_term, visible_terms
from app.utils.rate_limiter import limiter

router = APIRouter()

_HOME = "/projects/{project_id}/screening"
_RECORD = "/screening/assignments/{assignment_id}"

_NOT_A_REVIEWER = "Reviewer role required in the project"
_NO_RECORD = "Assignment not found, or its record is not in screening now"
_CHANGED = "The criterion or element is not in the protocol (CRITERION_CHANGED)"
_NOT_ADDED = (
    "Both a criterion and an element, a word outside the limits, or the "
    "caller's limit of terms is reached"
)
_NO_TERM = (
    "The term is missing or not the caller's, the word is not in the caller's "
    "sight, or the record is not in screening now"
)


@contextmanager
def record_in_screening() -> Iterator[None]:
    """404 when the record has no live state."""
    try:
        yield
    except AssignmentNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Screening assignment not found"
        ) from exc


async def record_for_reviewer(
    db: DbSession, assignment_id: UUID, user_sub: UUID
) -> ScreeningAssignmentRef:
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    await ensure_project_reviewer(db, ref.project_id, user_sub)
    return ref


@router.get(_HOME + "/terms")
@limiter.limit("120/minute")
async def read_key_terms(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[KeyTermsRead]:
    """The key terms the caller may see where no record is open."""
    terms = await visible_terms(db, project_id=project_id, person_id=user_sub, ref=None)
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.get(_RECORD + "/terms", responses={404: {"description": _NO_RECORD}})
@limiter.limit("600/minute")
async def read_key_terms_of_record(
    request: Request,
    assignment_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """The key terms the caller may see beside this record."""
    ref = await load_assignment_for_member(db, assignment_id, user_sub)
    with record_in_screening():
        terms = await visible_terms(db, project_id=ref.project_id, person_id=user_sub, ref=ref)
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _HOME + "/terms",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        409: {"description": _CHANGED},
        422: {"description": _NOT_ADDED},
    },
)
@limiter.limit("120/minute")
async def add_key_term(
    request: Request,
    project_id: UUID,
    body: KeyTermAdd,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermRead]:
    """Add a word of the caller's own; one already there is answered as it is."""
    await ensure_project_reviewer(db, project_id, user_sub)
    term = await add_term(db, project_id=project_id, person_id=user_sub, ref=None, body=body)
    await db.commit()
    return ApiResponse.success(term, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _RECORD + "/terms",
    responses={
        403: {"description": _NOT_A_REVIEWER},
        404: {"description": _NO_RECORD},
        409: {"description": _CHANGED},
        422: {"description": _NOT_ADDED},
    },
)
@limiter.limit("120/minute")
async def add_key_term_beside_record(
    request: Request,
    assignment_id: UUID,
    body: KeyTermAdd,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermRead]:
    """Add a word beside this record; a colleague may see it once the record is open to them."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        term = await add_term(db, project_id=ref.project_id, person_id=user_sub, ref=ref, body=body)
    await db.commit()
    return ApiResponse.success(term, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _HOME + "/terms/changes",
    responses={403: {"description": _NOT_A_REVIEWER}, 404: {"description": _NO_TERM}},
)
@limiter.limit("120/minute")
async def change_key_term(
    request: Request,
    project_id: UUID,
    body: KeyTermChange,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """Remove or restore the caller's own term, or hide or show another's word for them."""
    await ensure_project_reviewer(db, project_id, user_sub)
    terms = await change_term(db, project_id=project_id, person_id=user_sub, ref=None, change=body)
    await db.commit()
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    _RECORD + "/terms/changes",
    responses={403: {"description": _NOT_A_REVIEWER}, 404: {"description": _NO_TERM}},
)
@limiter.limit("120/minute")
async def change_key_term_beside_record(
    request: Request,
    assignment_id: UUID,
    body: KeyTermChange,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[KeyTermsRead]:
    """The same beside this record; the change counts for a colleague as an add here does."""
    ref = await record_for_reviewer(db, assignment_id, user_sub)
    with record_in_screening():
        terms = await change_term(
            db, project_id=ref.project_id, person_id=user_sub, ref=ref, change=body
        )
    await db.commit()
    return ApiResponse.success(terms, trace_id=getattr(request.state, "trace_id", None))
