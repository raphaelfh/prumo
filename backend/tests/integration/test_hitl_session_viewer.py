"""Somebody who can only read opens an article: they read what is there and create nothing."""

from __future__ import annotations

from collections.abc import Generator
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenPayload, get_current_user
from app.main import app
from app.models.extraction import ExtractionRun, ProjectExtractionTemplate, TemplateKind
from app.models.extraction_instance import ExtractionInstance
from tests.integration.conftest import SEED
from tests.integration.helpers.batch_fixtures import make_article
from tests.integration.helpers.screening_fixtures import add_member

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _signed_out_after() -> Generator[None]:
    yield
    app.dependency_overrides.pop(get_current_user, None)


@pytest_asyncio.fixture
async def viewer(db_session: AsyncSession) -> UUID:
    return await add_member(db_session, SEED.primary_project, "viewer")


async def _open(client: AsyncClient, who: UUID, article_id: UUID, **template: object) -> Response:
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(who), email="x@example.com", role="authenticated", aal="aal1"
    )
    return await client.post(
        "/api/v1/hitl/sessions",
        json={
            "kind": "extraction",
            "project_id": str(SEED.primary_project),
            "article_id": str(article_id),
            **(template or {"project_template_id": str(SEED.primary_template)}),
        },
    )


async def _rows(db: AsyncSession) -> tuple[int, ...]:
    return tuple(
        [
            await db.scalar(select(func.count()).select_from(model)) or 0
            for model in (ExtractionRun, ExtractionInstance, ProjectExtractionTemplate)
        ]
    )


async def test_an_article_nobody_started_answers_so_and_stays_as_it_was(
    db_session: AsyncSession, db_client: AsyncClient, viewer: UUID
) -> None:
    article = await make_article(db_session, SEED.primary_project)
    before = await _rows(db_session)

    res = await _open(db_client, viewer, article)

    assert res.status_code == 404, res.text
    error = res.json()["error"]
    assert error["code"] == "RUN_NOT_STARTED"
    assert error["message"] == "Nobody has started this article yet, so there is nothing to see."
    assert await _rows(db_session) == before


async def test_a_quality_tool_the_project_does_not_have_yet_is_not_added(
    db_session: AsyncSession, db_client: AsyncClient, viewer: UUID
) -> None:
    article = await make_article(db_session, SEED.primary_project)
    before = await _rows(db_session)

    res = await _open(
        db_client,
        viewer,
        article,
        kind=TemplateKind.QUALITY_ASSESSMENT.value,
        global_template_id=str(uuid4()),
    )

    assert res.status_code == 404, res.text
    assert res.json()["error"]["code"] == "RUN_NOT_STARTED"
    assert await _rows(db_session) == before


async def test_an_article_somebody_started_is_shown(
    db_session: AsyncSession, db_client: AsyncClient, viewer: UUID
) -> None:
    article = await make_article(db_session, SEED.primary_project)
    started = await _open(db_client, SEED.reviewer_profile, article)
    assert started.status_code == 201, started.text
    before = await _rows(db_session)

    res = await _open(db_client, viewer, article)

    assert res.status_code == 200, res.text
    shown, made = res.json()["data"], started.json()["data"]
    assert shown["run_id"] == made["run_id"]
    assert shown["instances_by_entity_type"] == made["instances_by_entity_type"]
    assert shown["run_view"]["run"]["id"] == made["run_id"]
    assert await _rows(db_session) == before


async def test_an_article_that_is_not_in_the_project_says_so(
    db_session: AsyncSession, db_client: AsyncClient, viewer: UUID
) -> None:
    del db_session
    res = await _open(db_client, viewer, uuid4())
    assert res.status_code == 404, res.text
    assert res.json()["error"]["code"] == "ARTICLE_NOT_IN_PROJECT"
