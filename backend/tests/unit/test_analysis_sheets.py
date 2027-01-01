"""The analysis workbook sheets: tidy rows, data dictionary, omitted rows (pure builders)."""

from __future__ import annotations

import io
from uuid import uuid4

from openpyxl import Workbook, load_workbook

from app.services.analysis.dataset import RawUnit, RawValue, StudyContext, build_dataset
from app.services.exports.extraction.analysis_sheets import (
    build_analysis_sheet,
    build_dictionary_sheet,
    build_omitted_sheet,
)
from app.services.exports.extraction.sheet_spec import Cell, SheetSpec, _render_sheet_spec
from tests.unit.test_analysis_dataset import FORBIDDEN_COLUMN_FRAGMENTS

ART = uuid4()
MAPPED = frozenset({"estimate", "lower", "upper", "outcome", "model"})


def _val(role: str, value, *, unit: str | None = None) -> RawValue:
    return RawValue(role, uuid4(), role, "answered", value, unit, uuid4(), uuid4())


def _dataset(measure: str | None = "c-statistic"):
    ok = RawUnit(
        ART,
        "Smith 2020",
        "u1",
        {"outcome": "Mortality", "timepoint": "1y", "model": "LR", "cohort": "A"},
        measure,
        (_val("estimate", 0.8, unit="ratio"), _val("lower", "0.70"), _val("upper", 0.9)),
        True,
    )
    no_upper = RawUnit(
        ART,
        "Smith 2020",
        "u2",
        {"outcome": "Mortality", "timepoint": "1y", "model": "RF", "cohort": "A"},
        measure,
        (_val("estimate", 0.75), _val("lower", 0.6)),
        True,
    )
    bad = RawUnit(
        ART,
        "Smith 2020",
        "u3",
        {"outcome": None, "timepoint": None, "model": "XGB", "cohort": None},
        None,
        (),
        False,
    )
    return build_dataset([ok, no_upper, bad], StudyContext({}, frozenset()), mapped_roles=MAPPED)


def _by_header(spec: SheetSpec) -> list[dict[str, object]]:
    header = [c.value for c in spec.rows[0]]
    return [dict(zip(header, (c.value for c in row), strict=True)) for row in spec.rows[1:]]


def test_data_sheet_has_one_row_per_unit_and_the_fixed_columns() -> None:
    spec = build_analysis_sheet(_dataset(), title="Analysis")
    rows = _by_header(spec)
    assert [c.value for c in spec.rows[0]][:2] == ["article_id", "article"]
    assert [r["model"] for r in rows] == ["LR", "RF"]
    first = rows[0]
    # Numbers stay numbers and strings stay strings: nothing is converted or reformatted.
    assert (first["estimate"], first["lower"], first["upper"]) == (0.8, "0.70", 0.9)
    assert first["unit"] == "ratio" and first["measure"] == "c-statistic"
    assert rows[1]["upper"] is None and rows[1]["se"] is None
    assert rows[1]["missing"] == "upper (not_extracted)"
    assert "missing_uncertainty" in rows[1]["flags"]


def test_every_numeric_cell_is_a_stored_input() -> None:
    spec = build_analysis_sheet(_dataset(), title="Analysis")
    inputs = {0.8, 0.9, 0.75, 0.6}
    numeric = {c.value for row in spec.rows[1:] for c in row if isinstance(c.value, (int, float))}
    assert numeric <= inputs


def test_no_sheet_or_header_names_a_statistic() -> None:
    dataset = _dataset()
    for spec in (
        build_analysis_sheet(dataset, title="Analysis"),
        build_dictionary_sheet(dataset, title="Dictionary"),
        build_omitted_sheet(dataset, title="Omitted rows"),
    ):
        header = [str(c.value).lower() for c in spec.rows[0] if c.value is not None]
        assert not [h for h in header if any(bad in h for bad in FORBIDDEN_COLUMN_FRAGMENTS)]


def test_dictionary_explains_every_column_flag_and_gap_reason() -> None:
    spec = build_dictionary_sheet(_dataset(), title="Dictionary")
    names = [r[0].value for r in spec.rows[1:] if r and r[0].value]
    assert {"estimate", "lower", "upper", "se", "flags", "missing", "article_id"} <= set(names)
    assert {"missing_uncertainty", "unit_mismatch", "version_differs", "not_extracted"} <= set(
        names
    )
    assert all(r[1].value for r in spec.rows[1:] if r and r[0].value)
    flat = " ".join(str(c.value) for r in spec.rows for c in r if c.value)
    assert "never computed" in flat or "never recomputed" in flat


def test_an_unmapped_template_says_so_in_the_dictionary() -> None:
    empty = build_dataset([], StudyContext({}, frozenset()))
    flat = " ".join(
        str(c.value) for r in build_dictionary_sheet(empty, title="Dictionary").rows for c in r
    )
    assert "No question is mapped to an analysis role" in flat
    assert len(build_analysis_sheet(empty, title="Analysis").rows) == 1  # header only


def test_omitted_sheet_lists_each_reason_with_a_readable_unit() -> None:
    spec = build_omitted_sheet(_dataset(), title="Omitted rows")
    rows = _by_header(spec)
    assert [(r["article"], r["reason"]) for r in rows] == [("Smith 2020", "identity_not_joinable")]
    assert "XGB" in str(rows[0]["unit"])
    assert "u3" not in str(rows[0]["unit"])  # the unit key is internal


def test_formula_like_text_is_written_as_text_not_a_formula() -> None:
    dataset = _dataset(measure="=HYPERLINK(1)")
    spec = build_analysis_sheet(dataset, title="Analysis")
    wb = Workbook()
    ws = wb.active
    _render_sheet_spec(ws, spec)
    out = io.BytesIO()
    wb.save(out)
    sheet = load_workbook(io.BytesIO(out.getvalue()))["Analysis"]
    header = [c.value for c in sheet[1]]
    cell = sheet.cell(row=2, column=header.index("measure") + 1)
    assert cell.value == "=HYPERLINK(1)" and cell.data_type == "s"


def test_a_cell_value_is_never_a_formula_object() -> None:
    spec = build_analysis_sheet(_dataset(), title="Analysis")
    assert all(isinstance(c, Cell) for row in spec.rows for c in row)
