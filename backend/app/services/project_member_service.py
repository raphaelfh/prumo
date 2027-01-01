"""Writes of a project's memberships: join, change a role, remove, leave. Flush only.

The browser has no write privilege on the table (migration 0125). Two rules of the database
hold whatever is written here: one row per person and project, and at least one manager
(``enforce_min_one_manager``, SQLSTATE PM001).

A write that could end a manager locks the project row before it reads the membership: two
managers who demote each other at once wait in line instead of deadlocking.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError
from app.models.project import ProjectMember
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.schemas.common import ApiErrorCode

_LAST_MANAGER_SQLSTATE = "PM001"


class LastManagerError(AppError):
    """The write would leave the project without a manager."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.LAST_MANAGER,
            message="A project must keep at least one manager.",
            status_code=status.HTTP_409_CONFLICT,
        )


async def _flush(db: AsyncSession) -> None:
    """Flush; ``LastManagerError`` when the database refuses to lose the last manager."""
    try:
        await db.flush()
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != _LAST_MANAGER_SQLSTATE:
            raise
        raise LastManagerError from exc


async def owned_member(db: AsyncSession, project_id: UUID, member_id: UUID) -> ProjectMember:
    """THE guard of a membership in its project; missing and foreign are one 404."""
    member = (
        await db.execute(
            select(ProjectMember).where(
                ProjectMember.id == member_id, ProjectMember.project_id == project_id
            )
        )
    ).scalar_one_or_none()
    if member is None:
        raise NotFoundError("Member")
    return member


async def change_role(
    db: AsyncSession, project_id: UUID, member_id: UUID, role: str
) -> ProjectMember:
    await ProjectRepository(db).lock_for_update(project_id)
    member = await owned_member(db, project_id, member_id)
    member.role = role
    await _flush(db)
    return member


async def remove_member(db: AsyncSession, project_id: UUID, member_id: UUID) -> None:
    await ProjectRepository(db).lock_for_update(project_id)
    await db.delete(await owned_member(db, project_id, member_id))
    await _flush(db)


async def leave_project(db: AsyncSession, project_id: UUID, user_id: UUID) -> UUID:
    """End the person's own membership. What they answered stays in the project."""
    await ProjectRepository(db).lock_for_update(project_id)
    member = await ProjectMemberRepository(db).get_member(project_id, user_id)
    if member is None:
        raise NotFoundError("Member")
    await db.delete(member)
    await _flush(db)
    return member.id


async def join_project(
    db: AsyncSession, project_id: UUID, user_id: UUID, *, role: str, added_by: UUID
) -> None:
    """Add the person. Somebody who is a member already keeps the role they have."""
    await db.execute(
        insert(ProjectMember)
        .values(project_id=project_id, user_id=user_id, role=role, created_by_id=added_by)
        .on_conflict_do_nothing(constraint="uq_project_user")
    )
