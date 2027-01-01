"""POST /extraction-export/preview: scope ids, eligibility, and one reason per omitted article."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.services.extraction_export_service import ExportMode
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import export_service, make_run

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    return scope, (await clone_charms(db, scope.project_id, MANAGER)).project_template_id


async def _run(db: AsyncSession, scope: ReviewScope, tpl: UUID, article: UUID, stage: str) -> None:
    run: ExtractionRun = await make_run(
        db, project_id=scope.project_id, article_id=article, template_id=tpl, profile_id=MANAGER
    )
    run.stage = stage
    await db.flush()


async def _preview(db: AsyncSession, user: UUID, project_id: UUID, body: dict[str, Any]) -> Any:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(
                f"/api/v1/projects/{project_id}/extraction-export/preview", json=body
            )
    finally:
        app.dependency_overrides.clear()


def _data(response: Any) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _body(tpl: UUID, **extra: Any) -> dict[str, Any]:
    return {"template_id": str(tpl), "scope": "included", "include_omitted": True, **extra}


async def test_one_finalized_extraction_of_two_reports_is_one_of_two(
    db_session: AsyncSession,
) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, _body(tpl)))
    assert (data["resolved_count"], data["exportable_count"]) == (2, 1)
    assert data["omitted"] == [{"article_id": str(scope.inclusion_b), "reason": "extract"}]


async def test_counts_only_by_default_omits_the_list(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    body = {"template_id": str(tpl), "scope": "included"}
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    assert (data["resolved_count"], data["exportable_count"]) == (2, 1)
    assert data["omitted"] == []


async def test_reason_no_run(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, _body(tpl)))
    assert {o["reason"] for o in data["omitted"]} == {"no_run"} and data["exportable_count"] == 0


async def test_reason_cancelled_and_consensus(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.CANCELLED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.CONSENSUS.value)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, _body(tpl)))
    assert {o["reason"] for o in data["omitted"]} == {"cancelled", "consensus"}


async def test_reason_pending(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.PENDING.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.FINALIZED.value)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, _body(tpl)))
    assert data["omitted"] == [{"article_id": str(scope.inclusion_a), "reason": "pending"}]


async def test_reason_outside_scope_for_a_client_id(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    body = _body(tpl, article_ids=[str(scope.inclusion_a), str(scope.unanswered)])
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    assert (data["resolved_count"], data["exportable_count"]) == (1, 1)
    assert data["omitted"] == [{"article_id": str(scope.unanswered), "reason": "outside_scope"}]


async def test_reason_no_decisions_from_reviewer_in_single_user_mode(
    db_session: AsyncSession,
) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    body = _body(tpl, mode="single_user", reviewer_id=str(MANAGER))
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    # An article nobody opened holds no answers of this person either.
    assert {o["reason"] for o in data["omitted"]} == {"no_decisions_from_reviewer"}


async def test_preview_and_workbook_layout_agree_on_who_is_omitted(
    db_session: AsyncSession,
) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    ids = [scope.inclusion_a, scope.inclusion_b, scope.unanswered]
    service = export_service(db_session, profile_id=MANAGER)
    kept, omitted = await service.eligibility(
        project_id=scope.project_id,
        template_id=tpl,
        mode=ExportMode.CONSENSUS,
        candidate_ids=ids,
    )
    layout = await service.resolve_layout(
        project_id=scope.project_id,
        template_id=tpl,
        mode=ExportMode.CONSENSUS,
        article_ids=ids,
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )
    assert set(kept) == {a.article_id for a in layout.articles}
    assert set(omitted) == {(o.article_id, o.reason) for o in layout.omitted}


async def test_authorization_and_refusals(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    body = _body(tpl)
    assert (await _preview(db_session, scope.viewer, scope.project_id, body)).status_code == 200
    all_users = {**body, "mode": "all_users"}
    assert (
        await _preview(db_session, scope.viewer, scope.project_id, all_users)
    ).status_code == 403
    outsider = await _preview(db_session, SEED.outsider_profile, scope.project_id, body)
    assert outsider.status_code == 403
    external = await _preview(db_session, MANAGER, scope.project_id, {**body, "scope": "external"})
    assert external.status_code == 200, external.text
    assert external.json()["data"]["resolved_count"] == 0  # an empty selection, not an error
    bogus = await _preview(db_session, MANAGER, scope.project_id, {**body, "bogus": 1})
    assert bogus.status_code == 422
