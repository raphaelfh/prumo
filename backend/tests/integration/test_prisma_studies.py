"""Reconciliation and ``studies_included``: null until the manager verifies, then distinct studies."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.project import Project
from app.repositories.project_repository import ProjectRepository
from app.services.prisma_service import prisma_counts
from app.services.screening_review_service import included_article_ids
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag, add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _put_url(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/reporting/reconciliation"


async def _reconcile(client: AsyncClient, project_id: UUID, reconciled: bool) -> Response:
    return await client.put(_put_url(project_id), json={"reconciled": reconciled})


async def _studies_included(db: AsyncSession, project_id: UUID) -> int | None:
    return (await prisma_counts(db, project_id)).studies_included


async def _settings(db: AsyncSession, project_id: UUID) -> dict:
    project = await db.get(Project, project_id)
    await db.refresh(project)
    return dict(project.settings or {})


async def test_the_figure_is_null_until_the_manager_reconciles(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included is None
    assert counts.studies_reconciled_at is None


async def test_reconciled_with_no_links_every_included_report_is_its_own_study(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _reconcile(client, scope.project_id, True)
    assert response.status_code == 200, response.text
    body = response.json()["data"]
    assert body["studies_included"] == len(scope.included)
    assert datetime.fromisoformat(body["studies_reconciled_at"])
    assert (
        body["studies_reconciled_reports"] == body["studies_current_reports"] == len(scope.included)
    )
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included == len(scope.included)
    assert counts.studies_reconciled_at is not None


async def test_two_included_reports_of_one_study_count_once(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == 1
    assert (await prisma_counts(db_session, scope.project_id)).reports_included == 2


async def test_a_study_is_counted_by_its_included_reports_only(db_session: AsyncSession) -> None:
    """An included report linked to a report that is not included is still one study."""
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.full_text_exclusion)
    other = await add_study(db_session, scope.project_id, "Only excluded")
    await add_report(db_session, scope.project_id, other, scope.unresolved)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_a_removed_duplicate_never_reaches_the_figure(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.removed_duplicate)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_a_reversed_link_stops_grouping(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b, removed=True)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == 2


async def test_a_confirmed_overlap_flag_never_changes_the_figure(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await add_flag(
        db_session, scope.project_id, scope.inclusion_a, scope.inclusion_b, status="confirmed"
    )
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_later_link_changes_do_not_clear_the_verification(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
        verified_at = (await prisma_counts(db_session, scope.project_id)).studies_reconciled_at
    # The shared session cannot open a savepoint after the endpoint commit: seed the late link.
    study = await add_study(db_session, scope.project_id, "Late link")
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_reconciled_at == verified_at
    assert counts.studies_included == 1


async def test_clearing_the_verification_keeps_the_other_reporting_keys(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await ProjectRepository(db_session).update_settings_key(
        scope.project_id, "reporting", lambda old: {**(old or {}), "other": "kept"}
    )
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
        assert (
            "studies_reconciled_at" in (await _settings(db_session, scope.project_id))["reporting"]
        )
        cleared = await _reconcile(client, scope.project_id, False)
    assert cleared.status_code == 200
    assert cleared.json()["data"] == {
        "studies_reconciled_at": None,
        "studies_included": None,
        "studies_reconciled_reports": None,
        "studies_current_reports": None,
    }
    assert (await _settings(db_session, scope.project_id))["reporting"] == {"other": "kept"}
    assert await _studies_included(db_session, scope.project_id) is None


async def test_an_unconfigured_project_reconciles_to_zero(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, title="Alone")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _reconcile(client, project_id, True)
    assert response.json()["data"]["studies_included"] == 0


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_only_a_manager_reconciles(db_session: AsyncSession, role: str) -> None:
    scope = await build_review_scope(db_session)
    member = await add_member(db_session, scope.project_id, role)
    async with client_as(str(member), db_session) as client:
        denied = await _reconcile(client, scope.project_id, True)
    async with client_as(str(OUTSIDER), db_session) as client:
        outsider = await _reconcile(client, scope.project_id, True)
    assert (denied.status_code, outsider.status_code) == (403, 403)
    assert await _studies_included(db_session, scope.project_id) is None


async def test_any_member_reads_the_figure_on_the_prisma_endpoint(db_session: AsyncSession) -> None:
    scope: ReviewScope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    async with client_as(str(scope.viewer), db_session) as client:
        response = await client.get(f"/api/v1/projects/{scope.project_id}/prisma")
    data = response.json()["data"]
    assert data["studies_included"] == len(scope.included)
    assert data["studies_reconciled_at"] is not None


async def test_the_verification_remembers_the_included_count_it_vouched_for(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    same = await prisma_counts(db_session, scope.project_id)
    assert same.studies_reconciled_reports == same.studies_current_reports == len(scope.included)
    assert (await _settings(db_session, scope.project_id))["reporting"][
        "studies_reconciled_reports"
    ] == len(scope.included)

    await remove_duplicate(db_session, scope.project_id, scope.inclusion_a, scope.inclusion_b)
    later = await prisma_counts(db_session, scope.project_id)
    assert later.studies_reconciled_reports == len(scope.included)
    assert later.studies_current_reports == len(scope.included) - 1
    assert later.studies_reconciled_at == same.studies_reconciled_at


async def test_an_unverified_project_reports_no_stored_or_current_count(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_reconciled_reports is None
    assert counts.studies_current_reports is None


async def _outcome(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    counts = await prisma_counts(db, project_id)
    verdicts = (
        select(func.count())
        .select_from(ArticleDuplicateVerdict)
        .where(ArticleDuplicateVerdict.project_id == project_id)
    )
    return {
        "included": (await included_article_ids(db, project_id)).ids,
        "counts": counts.model_dump(exclude=_NEW_FIELDS),
        "verdicts": int((await db.execute(verdicts)).scalar_one()),
    }


_NEW_FIELDS = {
    "studies_included",
    "studies_reconciled_at",
    "studies_reconciled_reports",
    "studies_current_reports",
}


@pytest.mark.parametrize("write", ["create", "link", "reverse", "flag", "reconcile"])
async def test_study_writes_change_no_outcome_and_no_duplicate_verdict(
    db_session: AsyncSession, write: str
) -> None:
    """No study write moves the included set, any other PRISMA count or a duplicate verdict."""
    scope = await build_review_scope(db_session)
    project_id = scope.project_id
    study = await add_study(db_session, project_id)
    if write in {"link", "reverse"}:
        await add_report(db_session, project_id, study, scope.inclusion_a, role="primary")
    if write == "reverse":
        await add_report(db_session, project_id, study, scope.inclusion_b)
    before = await _outcome(db_session, project_id)
    base = f"/api/v1/projects/{project_id}"
    async with client_as(str(MANAGER), db_session) as client:
        if write == "create":
            response = await client.post(
                f"{base}/studies",
                json={
                    "label": "New",
                    "reports": [
                        {
                            "article_id": str(scope.inclusion_a),
                            "role": "primary",
                            "justification": "j",
                        },
                        {"article_id": str(scope.inclusion_b), "justification": "j"},
                    ],
                },
            )
        elif write == "link":
            response = await client.post(
                f"{base}/studies/{study}/reports",
                json={"article_id": str(scope.inclusion_b), "justification": "j"},
            )
        elif write == "reverse":
            response = await client.delete(f"{base}/studies/{study}/reports/{scope.inclusion_b}")
        elif write == "flag":
            response = await client.post(
                f"{base}/study-overlap-flags",
                json={
                    "article_a": str(scope.inclusion_a),
                    "article_b": str(scope.inclusion_b),
                    "reason": "Shared cohort",
                },
            )
        else:
            response = await _reconcile(client, project_id, True)
    assert response.status_code == 200, response.text
    assert await _outcome(db_session, project_id) == before


async def test_a_prisma_read_computes_the_included_set_once(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import study_service

    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    calls: list[int] = []
    real = study_service.included_article_ids

    async def counted(db: AsyncSession, project_id: UUID):  # noqa: ANN202
        calls.append(1)
        return await real(db, project_id)

    monkeypatch.setattr(study_service, "included_article_ids", counted)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included == len(scope.included)
    assert len(calls) == 1
    calls.clear()
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert len(calls) == 1
