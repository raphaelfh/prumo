"""``is_project_*`` answers a signed-in person about themselves only (migration 0127).

The API connects as the owner, with no signed-in person, and asks about anybody.
"""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import attempt

pytestmark = pytest.mark.asyncio

_HELPERS = [
    "is_project_member",
    "is_project_manager",
    "is_project_reviewer",
    "is_project_arbitrator",
]


@pytest.mark.parametrize("helper", _HELPERS)
@pytest.mark.parametrize(
    ("who_asks", "answer"),
    [
        pytest.param(SEED.primary_profile, 1, id="the-person"),
        pytest.param(SEED.reviewer_profile, 0, id="a-colleague"),
        pytest.param(SEED.outsider_profile, 0, id="somebody-else"),
    ],
)
async def test_a_signed_in_person_is_answered_about_themselves(
    db_session: AsyncSession, helper: str, who_asks: UUID, answer: int
) -> None:
    """Asked about the manager of the project, for whom every helper says yes."""
    outcome = await attempt(
        db_session,
        user_id=who_asks,
        sql=f"SELECT public.{helper}(:pid, :uid)::int",  # noqa: S608 - fixed names above
        params={"pid": str(SEED.primary_project), "uid": str(SEED.primary_profile)},
    )
    assert outcome == (answer, None)


@pytest.mark.parametrize("helper", _HELPERS)
async def test_the_api_asks_about_anybody(db_session: AsyncSession, helper: str) -> None:
    ask = text(f"SELECT public.{helper}(:pid, :uid)")  # noqa: S608 - fixed names above
    answers = {
        uid: await db_session.scalar(ask, {"pid": str(SEED.primary_project), "uid": str(uid)})
        for uid in (SEED.primary_profile, SEED.outsider_profile)
    }
    assert answers == {SEED.primary_profile: True, SEED.outsider_profile: False}
