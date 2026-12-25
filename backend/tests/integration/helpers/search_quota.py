"""People and quotas of the search module's tests."""

from __future__ import annotations

from uuid import UUID

from limits import RateLimitItem

from app.core.error_handler import RateLimitError
from app.services.search.quotas import spend
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import add_member


async def committed_member(factory: Factory, project_id: UUID, role: str = "reviewer") -> UUID:
    """A committed member of their own, so no test spends another's quota."""
    async with factory() as session:
        user_id = await add_member(session, project_id, role)
        await session.commit()
    return user_id


def units_left(quota: RateLimitItem, name: str, user_id: UUID) -> int:
    """How much of the quota the person still has; spends it all."""
    for spent in range(quota.amount + 1):
        try:
            spend(quota, name, user_id)
        except RateLimitError:
            return spent
    raise AssertionError("no quota")
