"""``units_from_layout`` over a real consensus layout: joins, blind slots and omissions."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.analysis.adapter import units_from_layout
from app.services.analysis.dataset import build_dataset
from app.services.analysis.roles import mapped_roles, read_field_roles
from app.services.analysis.service import study_context
from app.services.extraction_export_service import ExportMode
from tests.integration.conftest import SEED
from tests.integration.helpers.analysis_fixtures import build_prediction_fixture
from tests.integration.helpers.export_fixtures import export_service
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.study_fixtures import add_flag, add_report, add_study

pytestmark = pytest.mark.asyncio


async def _units(db: AsyncSession, fx):
    roles = await read_field_roles(db, project_id=fx.project_id, template_id=fx.template_id)
    layout = await export_service(db, profile_id=SEED.reviewer_profile).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=[fx.article_id],
        include_ai_metadata=False,
        anonymize_reviewer_names=True,
    )
    return roles, units_from_layout(layout, roles)


async def test_one_unit_per_model_entry_with_identity_joined_from_the_singleton(
    db_session: AsyncSession,
) -> None:
    fx = await build_prediction_fixture(db_session)
    _, units = await _units(db_session, fx)
    assert len(units) == 3
    assert {u.identity["model"] for u in units} == {"Logistic", "Forest", None}
    for u in units:
        assert u.identity["outcome"] == "Mortality" and u.identity["timepoint"] == "1 year"
        assert u.joinable and u.measure == "c-statistic" and not u.version_differs
    third = next(u for u in units if u.identity["model"] is None)
    # The reviewer's unpublished 7654.321 is in no unit: only the consensus slot is read.
    assert all(v.value != 7654.321 for u in units for v in u.values)
    assert not [v for v in third.values if v.role == "estimate"]


async def test_a_role_held_only_by_an_unrelated_repeating_section_is_not_joinable(
    db_session: AsyncSession,
) -> None:
    fx = await build_prediction_fixture(db_session, timepoint_in_arms=True)
    roles, units = await _units(db_session, fx)
    assert units and not any(u.joinable for u in units)
    dataset = build_dataset(units, await study_context(db_session, fx.project_id))
    assert dataset.rows == ()
    assert {o.reason for o in dataset.omitted} == {"identity_not_joinable"}
    assert mapped_roles(roles) >= {"timepoint", "estimate"}


async def test_a_template_without_interval_roles_flags_every_row_and_reports_no_gap(
    db_session: AsyncSession,
) -> None:
    fx = await build_prediction_fixture(db_session, unmapped=frozenset({"lower", "upper"}))
    roles, units = await _units(db_session, fx)
    dataset = build_dataset(
        units, await study_context(db_session, fx.project_id), mapped_roles=mapped_roles(roles)
    )
    assert len(dataset.rows) == 2
    assert all("missing_uncertainty" in r.flags for r in dataset.rows)
    assert all(r.gaps == () and r.lower is None and r.upper is None for r in dataset.rows)


async def test_study_context_reads_live_reports_and_open_flags_only(
    db_session: AsyncSession,
) -> None:
    project_id = SEED.primary_project
    other = await make_screening_article(db_session, project_id)
    third = await make_screening_article(db_session, project_id)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, SEED.primary_article, role="primary")
    await add_report(db_session, project_id, study, other)
    await add_report(db_session, project_id, study, third, removed=True)
    await add_flag(db_session, project_id, SEED.primary_article, third)
    await add_flag(db_session, project_id, other, third, status="dismissed")
    ctx = await study_context(db_session, project_id)
    assert ctx.study_of == {SEED.primary_article: str(study), other: str(study)}
    assert ctx.open_overlap == frozenset({frozenset({SEED.primary_article, third})})


async def test_siblings_beside_two_estimate_fields_are_not_attached_and_say_why(
    db_session: AsyncSession,
) -> None:
    """Two estimate fields + lower/upper in ONE section: nothing is guessed, and the gap
    is ``ambiguous_siblings`` (the values may exist), not ``not_extracted``."""
    fx = await build_prediction_fixture(db_session, second_estimate=True)
    roles, units = await _units(db_session, fx)
    dataset = build_dataset(
        units, await study_context(db_session, fx.project_id), mapped_roles=mapped_roles(roles)
    )
    assert len(dataset.rows) == 4  # two answered estimates for each of the two models
    for row in dataset.rows:
        assert row.lower is None and row.upper is None
        assert {(g.role, g.reason) for g in row.gaps} == {
            ("lower", "ambiguous_siblings"),
            ("upper", "ambiguous_siblings"),
        }
        assert "missing_uncertainty" in row.flags


async def test_a_numeric_identity_prints_as_the_export_matrix_does(
    db_session: AsyncSession,
) -> None:
    fx = await build_prediction_fixture(db_session, timepoint_kind="number", timepoint_value=2.5)
    _, units = await _units(db_session, fx)
    assert {u.identity["timepoint"] for u in units} == {"2.5"}
