"""``invariant_violations`` stays empty in every mode the diagram can be in."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.prisma_service import prisma_counts
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.engine_setup import client_as

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def test_full_text_on_with_reports_assessed(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.reports_assessed is not None and counts.reports_assessed > 0
    assert counts.invariant_violations == []


async def test_full_text_off(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.reports_assessed is None
    assert counts.invariant_violations == []


async def test_external_selection_present(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await selection.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=[scope.never_enrolled], source="Registry"),
    )
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.externally_selected == 1
    assert counts.invariant_violations == []


async def test_removed_duplicates_present(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.duplicates_removed == 1
    assert counts.invariant_violations == []


async def test_studies_reconciled(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        resp = await client.put(
            f"/api/v1/projects/{scope.project_id}/reporting/reconciliation",
            json={"reconciled": True},
        )
    assert resp.status_code == 200, resp.text
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included is not None
    assert counts.invariant_violations == []
