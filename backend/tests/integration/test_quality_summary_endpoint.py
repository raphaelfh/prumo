"""Quality summary: consensus matrix over the export layout, never its own rule."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services import quality_summary_service
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.qa_fixtures import QAFixture, seed_finalized_qa_run
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio


async def _use_instrument(db: AsyncSession, template_id: UUID, instrument: str) -> None:
    await db.execute(
        text("UPDATE public.project_extraction_templates SET instrument = :i WHERE id = :t"),
        {"i": instrument, "t": str(template_id)},
    )
    await db.flush()


async def _get(db: AsyncSession, project_id: UUID, profile: UUID, qs: str) -> tuple[int, dict]:
    async with client_as(str(profile), db) as client:
        resp = await client.get(f"/api/v1/projects/{project_id}/quality/summary{qs}")
    return resp.status_code, resp.json()


async def _fixture(db: AsyncSession) -> QAFixture:
    fx = await seed_finalized_qa_run(db)
    if fx is None:
        pytest.skip("dev DB is not seeded")
    return fx


async def test_matrix_and_overall_reuse_the_export_judgment(db_session: AsyncSession) -> None:
    fx = await _fixture(db_session)
    await _use_instrument(db_session, fx.qa_template_id, "probast")
    status, body = await _get(
        db_session, fx.project_id, fx.user_id, f"?scope=all&template_id={fx.qa_template_id}"
    )
    assert status == 200
    data = body["data"]
    assert data["status"] == "ready"
    assert data["traffic_light"] is True
    assert data["domains"] == [fx.domain1_label, fx.domain2_label]
    assert data["overall_labels"] == ["Overall"]
    row = data["rows"][0]
    assert [c["label"] for c in row["cells"]] == ["Low", "High"]
    assert [c["tone"] for c in row["cells"]] == ["low", "high"]
    assert row["overalls"] == [{"label": "High", "tone": "high"}]


async def test_a_recorded_overall_replaces_the_worked_out_one(db_session: AsyncSession) -> None:
    """PROBAST asks for the overall itself: one overall, as recorded, never a second one."""
    fx = await seed_finalized_qa_run(db_session, domain2_is_overall=True)
    if fx is None:
        pytest.skip("dev DB is not seeded")
    _, body = await _get(
        db_session, fx.project_id, fx.user_id, f"?scope=all&template_id={fx.qa_template_id}"
    )
    data = body["data"]
    assert data["domains"] == [fx.domain1_label]
    assert data["overall_labels"] == ["Overall risk of bias"]
    assert data["rows"][0]["overalls"] == [{"label": "High", "tone": "high"}]


async def test_any_instrument_gets_the_table_but_only_three_get_the_plot(
    db_session: AsyncSession,
) -> None:
    fx = await _fixture(db_session)
    await _use_instrument(db_session, fx.qa_template_id, "custom")
    _, body = await _get(
        db_session, fx.project_id, fx.user_id, f"?scope=all&template_id={fx.qa_template_id}"
    )
    assert body["data"]["status"] == "ready"
    assert body["data"]["traffic_light"] is False
    assert len(body["data"]["rows"]) == 1


async def test_default_template_is_the_active_quality_template(db_session: AsyncSession) -> None:
    fx = await _fixture(db_session)
    await db_session.execute(
        text("UPDATE public.project_extraction_templates SET is_active = true WHERE id = :t"),
        {"t": str(fx.qa_template_id)},
    )
    _, body = await _get(db_session, fx.project_id, fx.user_id, "?scope=all")
    assert body["data"]["template_id"] == str(fx.qa_template_id)


async def test_template_of_another_project_is_404(db_session: AsyncSession) -> None:
    fx = await _fixture(db_session)
    other = await make_project(db_session)
    status, _ = await _get(
        db_session, other, SEED.primary_profile, f"?scope=all&template_id={fx.qa_template_id}"
    )
    assert status == 404


async def test_non_member_is_refused(db_session: AsyncSession) -> None:
    fx = await _fixture(db_session)
    status, _ = await _get(db_session, fx.project_id, SEED.outsider_profile, "?scope=all")
    assert status in (403, 404)


async def test_no_template_status_when_project_has_none(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    _, body = await _get(db_session, project_id, SEED.primary_profile, "?scope=all")
    assert body["data"]["status"] == "no_template"
    assert body["data"]["rows"] == []


async def test_template_without_an_active_version_is_no_template_not_404(
    db_session: AsyncSession,
) -> None:
    fx = await _fixture(db_session)
    await db_session.execute(
        text(
            "UPDATE public.extraction_template_versions SET is_active = false "
            "WHERE project_template_id = :t"
        ),
        {"t": str(fx.qa_template_id)},
    )
    status, body = await _get(
        db_session, fx.project_id, fx.user_id, f"?scope=all&template_id={fx.qa_template_id}"
    )
    assert status == 200
    assert body["data"]["status"] == "no_template"


async def test_reviewer_sees_nothing_of_an_unfinished_assessment(db_session: AsyncSession) -> None:
    fx = await _fixture(db_session)
    await db_session.execute(
        text(
            "UPDATE public.extraction_runs SET stage = 'consensus' "
            "WHERE template_id = :t AND project_id = :p"
        ),
        {"t": str(fx.qa_template_id), "p": str(fx.project_id)},
    )
    status, body = await _get(
        db_session,
        fx.project_id,
        SEED.reviewer_profile,
        f"?scope=all&template_id={fx.qa_template_id}",
    )
    assert status == 200
    assert body["data"]["status"] == "no_reports"
    assert body["data"]["rows"] == []
    assert set(body["data"]) == {
        "template_id", "template_name", "instrument", "status", "traffic_light",
        "scope", "in_scope", "domains", "overall_labels", "rows", "truncated",
    }  # fmt: skip


@pytest.mark.parametrize("scope", ["external", "all"])
async def test_reviewer_reads_only_the_finalized_consensus_in_every_scope(
    db_session: AsyncSession, scope: str
) -> None:
    """Per-reviewer edits (Low/Low vs High/High) never surface; consensus is Low/High."""
    fx = await seed_finalized_qa_run(db_session, with_second_reviewer=True)
    if fx is None:
        pytest.skip("dev DB is not seeded")
    await _use_instrument(db_session, fx.qa_template_id, "probast")
    await selection.select_articles(
        db_session,
        fx.project_id,
        SEED.primary_profile,
        ExternalSelectionWrite(article_ids=[fx.article_ids[0]], source="Registry"),
    )
    qs = f"?scope={scope}&template_id={fx.qa_template_id}"
    status, body = await _get(db_session, fx.project_id, fx.reviewer_id, qs)
    _, manager = await _get(db_session, fx.project_id, fx.user_id, qs)
    assert status == 200
    data = body["data"]
    assert data["status"] == "ready" and data["scope"] == scope
    assert len(data["rows"]) == 1
    row = data["rows"][0]
    assert [c["label"] for c in row["cells"]] == ["Low", "High"]
    assert row["overalls"] == [{"label": "High", "tone": "high"}]
    assert data == manager["data"]
    assert set(row) == {"article_id", "label", "cells", "overalls"}
    assert set(row["cells"][0]) == {"label", "tone"}


async def test_rows_are_capped_and_the_response_says_so(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    fx = await _fixture(db_session)
    qs = f"?scope=all&template_id={fx.qa_template_id}"
    _, whole = await _get(db_session, fx.project_id, fx.user_id, qs)
    assert whole["data"]["truncated"] is False
    assert len(whole["data"]["rows"]) == 1

    monkeypatch.setattr(quality_summary_service, "ROW_CAP", 0)
    _, capped = await _get(db_session, fx.project_id, fx.user_id, qs)

    assert capped["data"]["truncated"] is True
    assert capped["data"]["rows"] == []
    assert capped["data"]["in_scope"] == whole["data"]["in_scope"]
