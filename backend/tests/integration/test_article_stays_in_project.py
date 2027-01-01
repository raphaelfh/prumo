"""An article stays in its project (migration 0127), for every role; saving it still works."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import attempt
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio

_SAVE = "UPDATE public.articles SET project_id = :pid, title = 'Saved' WHERE id = :aid"


async def test_the_project_of_an_article_does_not_change(db_session: AsyncSession) -> None:
    db = db_session
    home, other = await make_project(db), await make_project(db)
    article = await make_screening_article(db, home, title="Before")

    with pytest.raises(IntegrityError, match="An article stays in its project"):
        async with db.begin_nested():
            await db.execute(text(_SAVE), {"pid": str(other), "aid": str(article)})

    await db.execute(text(_SAVE), {"pid": str(home), "aid": str(article)})
    found = await db.execute(
        text("SELECT project_id, title FROM public.articles WHERE id = :aid"),
        {"aid": str(article)},
    )
    assert found.one() == (home, "Saved")


@pytest.mark.parametrize(
    ("to", "saved"), [(SEED.primary_project, True), (SEED.secondary_project, False)]
)
async def test_the_page_saves_an_article_in_its_own_project_only(
    db_session: AsyncSession, to: UUID, saved: bool
) -> None:
    """The page sends the project with every save."""
    await db_session.execute(
        text(
            "INSERT INTO public.project_members (project_id, user_id, role) "
            "VALUES (:pid, :uid, 'reviewer') ON CONFLICT DO NOTHING"
        ),
        {"pid": str(SEED.secondary_project), "uid": str(SEED.reviewer_profile)},
    )
    outcome = await attempt(
        db_session,
        user_id=SEED.reviewer_profile,
        sql=_SAVE,
        params={"pid": str(to), "aid": str(SEED.primary_article)},
    )
    assert outcome.rows == int(saved)
    assert outcome.error is None if saved else "An article stays in its project" in outcome.error


async def test_the_browser_does_not_call_the_rule(db_session: AsyncSession) -> None:
    for role in ("anon", "authenticated"):
        assert not await db_session.scalar(
            text(
                "SELECT has_function_privilege(:role, "
                "'public.refuse_article_project_change()', 'EXECUTE')"
            ),
            {"role": role},
        )
