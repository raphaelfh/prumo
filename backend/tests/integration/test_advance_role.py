"""Who may move an article to its next step through ``POST /runs/{id}/advance``.

Starting to compare answers, publishing and cancelling belong to whoever may settle
differences (manager or consensus), as the button and "ready to compare" do. Opening the form
for answers stays with whoever can review.
"""

from __future__ import annotations

from collections.abc import Generator
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenPayload, get_current_user
from app.main import app
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.test_entry_group_extraction import _run_in_extract

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _signed_out_after() -> Generator[None]:
    yield
    app.dependency_overrides.pop(get_current_user, None)


def _sign_in(user_id: UUID) -> None:
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(user_id), email="x@example.com", role="authenticated", aal="aal1"
    )


async def _stage(db: AsyncSession, run_id: UUID) -> str:
    found = await db.scalar(
        text("SELECT stage FROM public.extraction_runs WHERE id = :id"), {"id": str(run_id)}
    )
    return str(found)


@pytest.mark.parametrize("target", ["consensus", "cancelled"])
@pytest.mark.parametrize(
    ("role", "allowed"),
    [("manager", True), ("consensus", True), ("reviewer", False), ("viewer", False)],
)
async def test_who_may_end_the_answering(
    db_session: AsyncSession, db_client: AsyncClient, role: str, allowed: bool, target: str
) -> None:
    run = await _run_in_extract(db_session)
    _sign_in(await add_member(db_session, SEED.primary_project, role))

    res = await db_client.post(f"/api/v1/runs/{run.id}/advance", json={"target_stage": target})

    assert res.status_code == (200 if allowed else 403), res.text
    assert await _stage(db_session, run.id) == (target if allowed else "extract")


async def test_a_reviewer_still_opens_the_form_for_answers(
    db_session: AsyncSession, db_client: AsyncClient
) -> None:
    run = await _run_in_extract(db_session)
    await db_session.execute(
        text("UPDATE public.extraction_runs SET stage = 'pending' WHERE id = :id"),
        {"id": str(run.id)},
    )
    _sign_in(SEED.reviewer_profile)

    res = await db_client.post(f"/api/v1/runs/{run.id}/advance", json={"target_stage": "extract"})

    assert res.status_code == 200, res.text
