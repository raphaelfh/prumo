"""People and quotas of the search module's tests."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

from httpx import AsyncClient
from limits import RateLimitItem

from app.core.error_handler import RateLimitError
from app.services.search.quotas import spend
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import throwaway_project


async def committed_member(factory: Factory, project_id: UUID, role: str = "reviewer") -> UUID:
    """A committed member of their own, so no test spends another's quota."""
    async with factory() as session:
        user_id = await add_member(session, project_id, role)
        await session.commit()
    return user_id


@asynccontextmanager
async def member_client(
    factory: Factory, role: str | None = "reviewer"
) -> AsyncIterator[tuple[AsyncClient, UUID, UUID]]:
    """A client, a committed project and the caller; ``role`` ``None`` is a stranger.

    The bearer is new each time, so no test meets another's route limit. The caller of
    this clears ``app.dependency_overrides``.
    """
    async with throwaway_project(factory) as pid:
        user = uuid4() if role is None else await committed_member(factory, pid, role)
        async with factory() as session, client_as(str(user), session) as client:
            client.headers["Authorization"] = f"Bearer {uuid4().hex}"
            yield client, pid, user


def units_left(quota: RateLimitItem, name: str, user_id: UUID) -> int:
    """How much of the quota the person still has; spends it all."""
    for spent in range(quota.amount + 1):
        try:
            spend(quota, name, user_id)
        except RateLimitError:
            return spent
    raise AssertionError("no quota")
