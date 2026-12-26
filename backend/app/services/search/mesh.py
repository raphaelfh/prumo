"""MeSH lookups for a reviewer who builds a strategy.

The role is read in a session of its own, closed before the person's quota is spent and
before NLM is called; the caller's session is not used. One lookup costs one unit,
whatever NLM answers, and is not retried.
"""

from __future__ import annotations

import asyncio
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, ExternalServiceError
from app.schemas.common import ApiErrorCode
from app.schemas.search_strategy import MeshHeadingRead
from app.services.mesh_client import MeshClient, MeshFetchError, MeshHeading
from app.services.search.preview import ensure_can_search
from app.services.search.quotas import LOOKUPS, spend

#: The longest the two requests of a heading lookup take together.
_HEADING_DEADLINE_S = 10


class MeshHeadingUnknownError(AppError):
    """MeSH has no heading of the name sent."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.MESH_HEADING_UNKNOWN.value,
            message="MeSH has no heading with this name.",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


def _no_answer() -> ExternalServiceError:
    return ExternalServiceError("MeSH", "did not answer.")


async def _spend_a_lookup(db: AsyncSession, project_id: UUID, user_id: UUID) -> None:
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
    spend(LOOKUPS, "mesh", user_id)


async def find_headings(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, text: str, client: MeshClient
) -> list[MeshHeading]:
    """The headings that contain ``text``."""
    await _spend_a_lookup(db, project_id, user_id)
    try:
        return await client.search(text)
    except MeshFetchError as exc:
        raise _no_answer() from exc


async def exact_heading(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, heading: str, client: MeshClient
) -> MeshHeading | None:
    """The heading of this name in MeSH's spelling, with one request; ``None``: MeSH has none."""
    await _spend_a_lookup(db, project_id, user_id)
    try:
        return await client.exact(heading)
    except MeshFetchError as exc:
        raise _no_answer() from exc


async def known_heading(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, heading: str, client: MeshClient
) -> MeshHeadingRead:
    """The heading of this name with its synonyms, or ``MeshHeadingUnknownError``."""
    await _spend_a_lookup(db, project_id, user_id)
    try:
        async with asyncio.timeout(_HEADING_DEADLINE_S):
            found = await client.exact(heading)
            if found is None:
                raise MeshHeadingUnknownError()
            synonyms = await client.entry_terms(found.descriptor)
    except (MeshFetchError, TimeoutError) as exc:
        raise _no_answer() from exc
    return MeshHeadingRead(descriptor=found.descriptor, heading=found.heading, synonyms=synonyms)
