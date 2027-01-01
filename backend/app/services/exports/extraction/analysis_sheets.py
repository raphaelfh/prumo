"""Sheets of the ``analysis`` export shape: Analysis, Dictionary and Omitted rows.

Pure builders over a ``Dataset``. Every value is written exactly as the dataset holds it
(a number stays a number, text stays text): no sum, mean, rounding or conversion happens
here (spec D7). A cell that starts with ``=`` is written as text by ``_render_sheet_spec``.
``tests/unit/test_analysis_dataset.py`` guards this module's source.
"""

from __future__ import annotations

from typing import Final

from app.services.analysis.dataset import COLUMNS, AnalysisRow, Dataset
from app.services.exports.extraction.sheet_spec import Cell, CellStyle, CellValue, SheetSpec

_BOLD = CellStyle(bold=True)
_WRAP = CellStyle(wrap=True)
_PASS_THROUGH = (
    "Published value of the field mapped to the {role} role. Passed through exactly as stored; "
    "never computed, rounded or converted."
)
_IDENTITY = (
    "Published text of the field mapped to the {role} role, read from the unit's own entry, "
    "its parent entries or the article-level section. Blank when missing."
)

_COLUMN_NOTES: Final[dict[str, str]] = {
    "article_id": "Internal id of the article; the join key to the other sheets.",
    "article": "Article label (first author and year).",
    "outcome": _IDENTITY.format(role="outcome"),
    "timepoint": _IDENTITY.format(role="timepoint"),
    "model": _IDENTITY.format(role="model"),
    "cohort": _IDENTITY.format(role="cohort"),
    "measure": "Free text set on the estimate field by a manager (for example c-statistic).",
    "estimate": _PASS_THROUGH.format(role="estimate"),
    "lower": _PASS_THROUGH.format(role="lower"),
    "upper": _PASS_THROUGH.format(role="upper"),
    "se": f"{_PASS_THROUGH.format(role='se')} Never derived from an interval.",
    "n": _PASS_THROUGH.format(role="n"),
    "events": _PASS_THROUGH.format(role="events"),
    "unit": "Unit stored with the estimate, else the unit configured on the estimate field.",
    "flags": "Advisory flags, separated by '; '. A flag never removes a row.",
    "missing": "Mapped roles with no usable value in this row, each with its reason.",
}
_FLAG_NOTES: Final[dict[str, str]] = {
    "missing_uncertainty": "The row has neither an interval (lower and upper) nor an se.",
    "unit_mismatch": "Rows of the same outcome, time point and measure carry different units.",
    "repeated_cohort": "The same cohort label appears in more than one article of the group.",
    "shared_study": "Two or more reports of the group belong to the same study.",
    "open_overlap": "Two articles of the group may share participants, and nobody has settled it yet.",
    "version_differs": "The article was extracted with a version of the form other than the present one.",
}
_GAP_NOTES: Final[dict[str, str]] = {
    "not_extracted": "No value was recorded for the mapped role.",
    "ambiguous_siblings": (
        "The section has two or more estimate fields, so this role's value is not attached "
        "to any of them (never guessed)."
    ),
    "absent": "The published value is a coded absence (no information, not applicable, ...).",
    "rejected": "The recorded value was rejected.",
    "cleared": "The published value was cleared.",
    "nonconforming": "The stored value does not fit the field's type.",
}
_OMIT_NOTES: Final[dict[str, str]] = {
    "no_estimate": "The entry has no value for the estimate field.",
    "estimate_not_answered": "The estimate is absent, rejected, cleared or nonconforming.",
    "identity_not_joinable": "An identity role is held only by an unrelated repeating section.",
    "not_finalized": "The article has no published answers, so no value is read.",
}


def _row(row: AnalysisRow) -> tuple[Cell, ...]:
    values: dict[str, CellValue] = {
        "article_id": str(row.article_id),
        "article": row.article_label,
        "outcome": row.outcome,
        "timepoint": row.timepoint,
        "model": row.model,
        "cohort": row.cohort,
        "measure": row.measure,
        "estimate": row.estimate,
        "lower": row.lower,
        "upper": row.upper,
        "se": row.se,
        "n": row.n,
        "events": row.events,
        "unit": row.unit,
        "flags": "; ".join(row.flags) or None,
        "missing": "; ".join(f"{g.role} ({g.reason})" for g in row.gaps) or None,
    }
    return tuple(Cell(values[column]) for column in COLUMNS)


def build_analysis_sheet(dataset: Dataset, *, title: str) -> SheetSpec:
    """One row per analysis unit: the published values, flags and what is missing."""
    header = tuple(Cell(column, _BOLD) for column in COLUMNS)
    return SheetSpec(
        title=title,
        rows=(header, *(_row(row) for row in dataset.rows)),
        freeze="C2",
    )


def build_dictionary_sheet(dataset: Dataset, *, title: str) -> SheetSpec:
    """Every column, flag, gap reason and omission reason in plain language."""
    rows: list[tuple[Cell, ...]] = [tuple(Cell(h, _BOLD) for h in ("name", "description", "kind"))]
    if not dataset.mapped_roles:
        rows.append(
            (
                Cell("note"),
                Cell(
                    "No question is mapped to an analysis role. Map questions in Form setup, "
                    "publish the form, and export again.",
                    _WRAP,
                ),
                Cell("note"),
            )
        )
    rows.append(
        (
            Cell("note"),
            Cell(
                "Roles are read from the published version of the form. Nothing in this workbook "
                "is pooled, weighted or recalculated.",
                _WRAP,
            ),
            Cell("note"),
        )
    )
    for kind, notes in (
        ("column", {c: _COLUMN_NOTES[c] for c in COLUMNS}),
        ("flag", _FLAG_NOTES),
        ("gap reason", _GAP_NOTES),
        ("omission reason", _OMIT_NOTES),
    ):
        rows.extend((Cell(name), Cell(text, _WRAP), Cell(kind)) for name, text in notes.items())
    return SheetSpec(title=title, rows=tuple(rows), column_widths=(24, 90, 18), freeze="A2")


def build_omitted_sheet(dataset: Dataset, *, title: str) -> SheetSpec:
    """Every unit or report left out, with the reason; nothing disappears silently."""
    rows = (
        tuple(Cell(h, _BOLD) for h in ("article", "unit", "reason")),
        *(
            (Cell(o.article_label), Cell(o.detail or "(whole article)"), Cell(o.reason))
            for o in dataset.omitted
        ),
    )
    return SheetSpec(title=title, rows=rows, column_widths=(28, 40, 28), freeze="A2")
