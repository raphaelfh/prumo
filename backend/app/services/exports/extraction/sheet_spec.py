"""Pure intermediate representation for one worksheet + its renderer.

``SheetSpec`` and its value objects are openpyxl-free: every sub-builder
returns a ``SheetSpec`` (or ``list[SheetSpec]`` / ``None``) built from
plain Python, so sub-builder tests assert on rows/cells without a
``Workbook``. ``_render_sheet_spec`` is the ONLY place openpyxl writes to
a worksheet — structural styling only (no conditional formatting, §9).
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Final

from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

CellValue = str | int | float | bool | datetime | None  # datetime: naive UTC


@dataclass(frozen=True)
class CellStyle:
    """Structural-only styling (no conditional formatting — §9)."""

    bold: bool = False
    fill: str | None = None  # hex fill, e.g. "EEEEEE"; None = no fill
    align: str | None = None  # "left" | "center" | "right"
    wrap: bool = False


@dataclass(frozen=True)
class Cell:
    value: CellValue
    style: CellStyle | None = None


@dataclass(frozen=True)
class MergeSpan:
    """1-based inclusive merge range."""

    start_row: int
    start_col: int
    end_row: int
    end_col: int


@dataclass(frozen=True)
class SheetSpec:
    """Pure, openpyxl-free description of one worksheet."""

    title: str  # already sheet-name-safe (<=31, no forbidden chars)
    rows: tuple[tuple[Cell, ...], ...]  # row-major; ragged rows allowed
    merges: tuple[MergeSpan, ...] = ()
    column_widths: tuple[float | None, ...] = ()  # per-column; None = default
    freeze: str | None = None  # openpyxl freeze ref, e.g. "C3"; None = none
    tab_color: str | None = None  # hex tab colour or None


RESERVED_TITLES: Final[tuple[str, ...]] = (
    "README",
    "Summary",
    "Matrix",
    "Articles",
    "Data",
    "Verification",
    "AI proposals",
    "Appraisal",
    "Codebook",
    "Options",
    "History",
    "Analysis",
    "Dictionary",
    "Omitted rows",
)

_TITLE_FORBIDDEN_RE = re.compile(r"[\[\]:*?/\\]")
_TITLE_MAX = 31


def _trim(text: str) -> str:
    # Excel rejects a leading or trailing apostrophe in a sheet name.
    return text.strip(" \t\r\n'")


def safe_sheet_title(raw: str, taken: Collection[str], *, fallback: str) -> str:
    """Return a deterministic Excel-safe sheet title not colliding with ``taken``.

    Collisions are case-insensitive; the suffix ``" (n)"`` starts at 2.
    """
    cleaned = _TITLE_FORBIDDEN_RE.sub("", ILLEGAL_CHARACTERS_RE.sub("", raw))
    base = _trim(cleaned) or fallback
    base = _trim(base[:_TITLE_MAX])
    used = {t.casefold() for t in taken}
    candidate = base
    n = 2
    while candidate.casefold() in used:
        suffix = f" ({n})"
        candidate = _trim(base[: _TITLE_MAX - len(suffix)]) + suffix
        n += 1
    return candidate


def _style_to_kwargs(
    style: CellStyle,
) -> tuple[Font | None, Alignment | None, PatternFill | None]:
    font = Font(bold=True) if style.bold else None
    alignment = None
    if style.align is not None or style.wrap:
        alignment = Alignment(
            horizontal=style.align,
            vertical="center",
            wrap_text=style.wrap,
        )
    fill = PatternFill("solid", fgColor=style.fill) if style.fill else None
    return font, alignment, fill


def _clean(value: CellValue) -> CellValue:
    """Strip characters XML 1.0 forbids; openpyxl raises on them otherwise."""
    if isinstance(value, str):
        cleaned: str = ILLEGAL_CHARACTERS_RE.sub("", value)  # openpyxl is untyped
        return cleaned
    return value


def _render_sheet_spec(ws: Worksheet, spec: SheetSpec) -> None:
    """Render a SheetSpec onto an existing (empty) worksheet."""
    ws.title = spec.title

    # Merge BEFORE writing cells: ``merge_cells`` resets the style of every
    # non-anchor cell in the range, so styling first would silently drop the
    # fill on merged section-band tail cells (the legacy writer styled them
    # AFTER merging). After merging, only the anchor cell of a range accepts a
    # value — assigning to a non-anchor ``MergedCell`` raises — so we apply the
    # value only to anchors/un-merged cells and the style to every cell.
    merged_non_anchor: set[tuple[int, int]] = set()
    for span in spec.merges:
        ws.merge_cells(
            start_row=span.start_row,
            start_column=span.start_col,
            end_row=span.end_row,
            end_column=span.end_col,
        )
        for r in range(span.start_row, span.end_row + 1):
            for c in range(span.start_col, span.end_col + 1):
                if (r, c) != (span.start_row, span.start_col):
                    merged_non_anchor.add((r, c))

    for r_idx, row in enumerate(spec.rows, start=1):
        for c_idx, cell in enumerate(row, start=1):
            if (r_idx, c_idx) in merged_non_anchor:
                target = ws.cell(row=r_idx, column=c_idx)
            else:
                value = _clean(cell.value)
                target = ws.cell(row=r_idx, column=c_idx, value=value)
                if isinstance(value, str) and value.startswith("="):
                    # Written as text, never a formula (injection/readback).
                    target.data_type = "s"
                    target.quotePrefix = True
            if cell.style is not None:
                font, alignment, fill = _style_to_kwargs(cell.style)
                if font is not None:
                    target.font = font
                if alignment is not None:
                    target.alignment = alignment
                if fill is not None:
                    target.fill = fill

    for c_idx, width in enumerate(spec.column_widths, start=1):
        if width is not None:
            ws.column_dimensions[get_column_letter(c_idx)].width = width

    # ``freeze_panes``/``tabColor`` are openpyxl worksheet properties: written
    # here, read by openpyxl when it serialises the workbook.
    if spec.freeze is not None:
        ws.freeze_panes = spec.freeze

    if spec.tab_color is not None:
        ws.sheet_properties.tabColor = spec.tab_color


__all__ = [
    "Cell",
    "CellStyle",
    "CellValue",
    "RESERVED_TITLES",
    "MergeSpan",
    "SheetSpec",
    "_render_sheet_spec",
    "safe_sheet_title",
]
