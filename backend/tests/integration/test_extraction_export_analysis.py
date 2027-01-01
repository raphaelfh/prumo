"""The ``analysis`` export shape through the real export endpoint and its permission check."""

from __future__ import annotations

import io
from uuid import UUID

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from openpyxl.workbook import Workbook
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.analysis_fixtures import PredictionFixture, build_prediction_fixture
from tests.unit.test_analysis_dataset import FORBIDDEN_COLUMN_FRAGMENTS

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

pytestmark = pytest.mark.asyncio

STORED_NUMBERS = {0.81, 0.77, 0.85, 0.83, 0.79}


def _body(fx: PredictionFixture, **extra: object) -> dict[str, object]:
    return {
        "template_id": str(fx.template_id),
        "mode": "consensus",
        "article_ids": [str(fx.article_id)],
        "shape": "analysis",
        **extra,
    }


def _post(client: AsyncClient, project_id: UUID, body: dict[str, object]):
    return client.post(f"/api/v1/projects/{project_id}/extraction-export", json=body)


def _workbook(content: bytes) -> Workbook:
    return load_workbook(io.BytesIO(content))


def _rows(wb: Workbook, title: str) -> list[dict[str, object]]:
    values = list(wb[title].iter_rows(values_only=True))
    return [dict(zip(values[0], row, strict=True)) for row in values[1:]]


async def test_analysis_shape_writes_the_four_sheets_with_published_values_only(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session)
    res = await _post(client_as_manager, fx.project_id, _body(fx))
    assert res.status_code == 200, res.text
    wb = _workbook(res.content)
    assert wb.sheetnames == ["README", "Analysis", "Dictionary", "Omitted rows"]

    rows = {r["model"]: r for r in _rows(wb, "Analysis")}
    assert set(rows) == {"Logistic", "Forest"}
    logistic = rows["Logistic"]
    assert (logistic["estimate"], logistic["lower"], logistic["upper"]) == (0.81, 0.77, 0.85)
    assert logistic["outcome"] == "Mortality" and logistic["measure"] == "c-statistic"
    assert rows["Forest"]["upper"] is None and rows["Forest"]["se"] is None
    assert rows["Forest"]["missing"] == "upper (not_extracted)"
    # Every number in the sheet is a stored input; the reviewer's unpublished 7654.321 is nowhere.
    numeric = {
        c
        for row in wb["Analysis"].iter_rows(min_row=2, values_only=True)
        for c in row
        if isinstance(c, (int, float))
    }
    assert numeric <= STORED_NUMBERS
    assert "7654.321" not in str([list(ws.iter_rows(values_only=True)) for ws in wb])

    omitted = _rows(wb, "Omitted rows")
    assert [o["reason"] for o in omitted] == ["no_estimate"]
    for title in wb.sheetnames:
        headers = [str(c).lower() for c in next(wb[title].iter_rows(values_only=True)) if c]
        assert not [h for h in headers if any(b in h for b in FORBIDDEN_COLUMN_FRAGMENTS)]


async def test_a_reviewer_member_may_export_it_as_the_consensus_rules_allow(
    client_as_reviewer: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session)
    res = await _post(client_as_reviewer, fx.project_id, _body(fx))
    assert res.status_code == 200, res.text
    assert "7654.321" not in str(
        [list(ws.iter_rows(values_only=True)) for ws in _workbook(res.content)]
    )


async def test_outsider_is_403(client_as_outsider: AsyncClient, db_session: AsyncSession) -> None:
    fx = await build_prediction_fixture(db_session)
    assert (await _post(client_as_outsider, fx.project_id, _body(fx))).status_code == 403


async def test_single_user_mode_still_reads_only_published_values(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    """The shape forces consensus: another reviewer's values never reach the workbook."""
    fx = await build_prediction_fixture(db_session)
    body = _body(fx, mode="single_user", reviewer_id=str(SEED.reviewer_profile))
    res = await _post(client_as_manager, fx.project_id, body)
    assert res.status_code == 200, res.text
    wb = _workbook(res.content)
    assert "7654.321" not in str([list(ws.iter_rows(values_only=True)) for ws in wb])
    assert {r["model"] for r in _rows(wb, "Analysis")} == {"Logistic", "Forest"}


async def test_all_users_mode_yields_the_same_consensus_only_workbook_without_names(
    db_session: AsyncSession,
) -> None:
    """``all_users`` is queued for Celery over HTTP, so the shared build step is called
    directly: the analysis shape resolves consensus whatever mode was requested."""
    from app.services.exports.extraction.run import ExportRequest, build_export
    from app.services.exports.extraction.workbook import ExportShape
    from app.services.extraction_export_service import ExportMode

    fx = await build_prediction_fixture(db_session)

    async def build(mode: ExportMode) -> Workbook:
        req = ExportRequest(
            project_id=fx.project_id,
            template_id=fx.template_id,
            mode=mode,
            article_ids=(fx.article_id,),
            reviewer_id=None,
            include_ai_metadata=True,
            anonymize_reviewer_names=False,
            shape=ExportShape.ANALYSIS,
        )
        return _workbook(
            (await build_export(db_session, req, user_id=str(SEED.primary_profile))).content
        )

    consensus, all_users = await build(ExportMode.CONSENSUS), await build(ExportMode.ALL_USERS)
    assert _rows(all_users, "Analysis") == _rows(consensus, "Analysis")
    dump = str([list(ws.iter_rows(values_only=True)) for ws in all_users]).lower()
    for banned in (
        "7654.321",
        "integration reviewer",
        "integration primary",
        "reviewer secret label",
    ):
        assert banned not in dump


async def test_single_user_mode_names_no_reviewer(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session)
    body = _body(fx, mode="single_user", reviewer_id=str(SEED.reviewer_profile))
    res = await _post(client_as_manager, fx.project_id, body)
    dump = str([list(ws.iter_rows(values_only=True)) for ws in _workbook(res.content)]).lower()
    for banned in ("integration reviewer", "reviewer@", "reviewer secret label"):
        assert banned not in dump


async def test_nothing_finalized_is_the_existing_422(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session, finalize=False)
    res = await _post(client_as_manager, fx.project_id, _body(fx))
    assert res.status_code == 422 and res.json()["error"]["code"] == "EMPTY_ELIGIBLE_ARTICLES"


async def test_an_unmapped_template_exports_empty_sheets_with_the_setup_note(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session, mapped=False)
    res = await _post(client_as_manager, fx.project_id, _body(fx))
    assert res.status_code == 200, res.text
    wb = _workbook(res.content)
    assert _rows(wb, "Analysis") == []
    assert "No question is mapped to an analysis role" in str(
        list(wb["Dictionary"].iter_rows(values_only=True))
    )


async def test_a_measure_that_looks_like_a_formula_is_stored_as_text(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session, measure="=HYPERLINK(1)")
    res = await _post(client_as_manager, fx.project_id, _body(fx))
    sheet = _workbook(res.content)["Analysis"]
    header = [c.value for c in sheet[1]]
    cell = sheet.cell(row=2, column=header.index("measure") + 1)
    assert cell.value == "=HYPERLINK(1)" and cell.data_type == "s"


async def test_the_export_cell_is_the_value_the_screen_gets(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    """One dataset feeds both: an integer beyond 2**53 is the same exact digits in the
    Analysis sheet (a text cell, not a double) as in the JSON of the table."""
    fx = await build_prediction_fixture(db_session, forest_estimate=12345678901234567890)
    shown = await client_as_manager.get(
        f"/api/v1/projects/{fx.project_id}/extraction-analysis"
        f"?template_id={fx.template_id}&scope=all"
    )
    on_screen = next(r for r in shown.json()["data"]["rows"] if r["model"] == "Forest")["estimate"]
    res = await _post(client_as_manager, fx.project_id, _body(fx))
    sheet = _workbook(res.content)["Analysis"]
    header = [c.value for c in sheet[1]]
    column = header.index("estimate") + 1
    forest_row = header.index("model") + 1
    cell = next(
        sheet.cell(row=r, column=column)
        for r in range(2, sheet.max_row + 1)
        if sheet.cell(row=r, column=forest_row).value == "Forest"
    )
    assert on_screen == "12345678901234567890"
    assert cell.value == on_screen and cell.data_type == "s"
