"""README sub-builder (spec §4.5).

Pure: consumes an ``ExportLayout`` and returns a ``SheetSpec``. Template
identity, a contents list (the allocated sheet titles), the legend, value
counts by status and origin (primary slot only), the Codebook's clashes and
skipped versions, the AI tools, what each origin can tell (§7), percent
agreement (with Verification), the rule notes and the caveats. No UUIDs anywhere.
"""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, get_args

from app.services.exports.codebook_model import field_code_clashes
from app.services.exports.descriptors import count_level_records, primary_rater
from app.services.exports.extraction.data_sheet import (
    LINEAGE_EXACT_SINCE,
    R_READ_SNIPPET,
    Origin,
    origin_counts,
    pandas_read_snippet,
)
from app.services.exports.extraction.sheet_spec import Cell, CellStyle, CellValue, SheetSpec
from app.services.exports.extraction.verification import agreement
from app.services.exports.values import ExportStatus
from app.services.extraction_export_service import ExportLayout, ExportMode
from app.services.value_semantics import ABSENT_REASON_LABELS, AbsentReason

if TYPE_CHECKING:
    from app.services.exports.extraction.workbook import SheetTitles

_TITLE = CellStyle(bold=True)
_WRAP = CellStyle(wrap=True)
_MATRIX_OMITTED_NOTE = (
    "Matrix omitted: it would exceed Excel's 16,384-column limit. "
    "The values are in the other sheets."
)

# ADR-0016 Phase 4: one legend row per coded disposition, its LABEL sourced from
# ABSENT_REASON_LABELS (the same map display_value emits into a cell) so cell and
# legend can never drift; only the frozen descriptions live here.
_ABSENT_REASON_DESCRIPTIONS: dict[str, str] = {
    AbsentReason.NO_INFORMATION.value: "The source does not state this item.",
    AbsentReason.NOT_APPLICABLE.value: "The item does not apply to this study.",
    AbsentReason.NOT_EVALUATED.value: "The item was not assessed.",
}
_LEGEND: tuple[tuple[str, str], ...] = (
    ("(blank)", "No answer, or the person rejected the AI suggestion."),
    *((ABSENT_REASON_LABELS[c.value], _ABSENT_REASON_DESCRIPTIONS[c.value]) for c in AbsentReason),
    ("Yes / No", "The answer to a yes/no question."),
    ("; ", "Stands between the options when several were chosen."),
    ("Other: …", "What the person wrote under Other, as written."),
)

_NOTES: tuple[str, ...] = (
    "record_label is the entry's name in the form, or its section and number when it has none. "
    "Entries of one section that share a name carry their number after it. "
    "Where a section has a key field, that field's column is authoritative.",
    "A question that the form did not have yet when an article was extracted is blank for that "
    "article; compare Articles.template_version with Codebook.versions.",
    "article_label suffixes (b, c, …) follow import order; "
    "deleting an article can shift later suffixes.",
)

_CAVEATS: tuple[str, ...] = (
    "article_id is a report, not a study: companion reports must be collated by hand.",
    "Stored numbers drop trailing zeros.",
    "A section counts as an Appraisal domain when the options of one of its questions are "
    "risk-of-bias ratings (Low, High, Unclear and similar).",
    "The letters of Member A, Member B can change after an article is reopened or an entry is removed.",
)

# §7: what each origin can and cannot tell.
_LINEAGE: tuple[str, ...] = (
    "ai_accepted: the answer is the AI suggestion, unchanged. This is exact for every date.",
    f"Before {LINEAGE_EXACT_SINCE.isoformat()}, a value typed over an AI suggestion "
    "was saved without a link to it: origin says human, and ai_proposed is true.",
    "An AI answer that somebody typed again, instead of accepting it, also says human.",
    "After an article is reopened, what the AI suggested before is not followed up.",
)
_NOT_RECORDED = "not recorded"

_MODE_LABELS: dict[ExportMode, str] = {
    ExportMode.CONSENSUS: "Published answers",
    ExportMode.SINGLE_USER: "The answers of one person",
    ExportMode.ALL_USERS: "The answers of every person, side by side",
}


def _kv(label: str, value: CellValue) -> tuple[Cell, ...]:
    return (Cell(label, _TITLE), Cell("" if value is None else value))


def _block(title: str) -> list[tuple[Cell, ...]]:
    return [(), (Cell(title, _TITLE),)]


def _value_rows(layout: ExportLayout, *, has_data: bool) -> list[tuple[Cell, ...]]:
    """Counts by status and, beside a Data sheet, the count of what only it holds; primary slot
    only (R1, R17)."""
    rater = primary_rater(layout.mode, layout.reviewer_id)
    primary = [(k[2], v) for k, v in layout.value_map.items() if k[3] == rater]
    by_status = Counter(v.status for _, v in primary)
    unplaced = {e.field_id for e in layout.codebook if e.section_id is None}
    outside = sum(1 for fid, _ in primary if fid in unplaced)
    rows = _block("Values by status")
    rows.extend((Cell(s), Cell(by_status[s])) for s in get_args(ExportStatus))
    if has_data:
        rows.append(())
        rows.append(_kv("Values only in Data", outside))
    rows.extend(_block("Values by origin"))
    counts = origin_counts(layout)
    rows.extend((Cell(o), Cell(counts.get(o, 0))) for o in get_args(Origin))
    return rows


def _ai_tool_rows(layout: ExportLayout) -> list[tuple[Cell, ...]]:
    """Proposal counts per (provider, model, prompt version) of the in-scope AI proposals."""
    tools = Counter(
        tuple(fact or _NOT_RECORDED for fact in (e.provider, e.model, e.prompt_version))
        for e in (r.engine for r in layout.ai_proposal_rows)
    )
    rows = _block("AI tools")
    rows.append(
        tuple(Cell(h, _TITLE) for h in ("Provider", "Model", "Prompt version", "Suggestions"))
    )
    rows.extend((*(Cell(f) for f in tool), Cell(n)) for tool, n in sorted(tools.items()))
    return rows


def _agreement_row(layout: ExportLayout) -> tuple[Cell, ...]:
    equal, rated = agreement(layout)
    share = f"{100 * equal / rated:.1f}%" if rated else "n/a"
    return _kv("Percent agreement", f"{share} ({equal} of {rated} rows with n_raters ≥ 2)")


def _codebook_rows(layout: ExportLayout) -> list[tuple[Cell, ...]]:
    """Skipped legacy versions (D5) and field-code clashes (D1)."""
    narrow = layout.narrow_pinned_versions
    rows: list[tuple[Cell, ...]] = [
        (),
        (
            Cell("Old form versions that the Codebook cannot show", _TITLE),
            Cell(len(narrow)),
            Cell(", ".join(f"v{n}" for n in narrow)),
        ),
    ]
    clashes = field_code_clashes(layout.codebook)
    if clashes:
        rows.extend(_block("Questions that had the same code"))
        rows.extend((Cell(bare), Cell("; ".join(codes))) for bare, codes in clashes)
    return rows


def _reading_lines() -> tuple[str, ...]:
    """Read the Data sheet so the codes "None" / "N/A" are not turned into missing."""
    return (R_READ_SNIPPET, pandas_read_snippet(), "Blank is the only missing marker.")


def build_front_matter(layout: ExportLayout, titles: SheetTitles) -> SheetSpec:
    rows: list[tuple[Cell, ...]] = [(Cell("README", _TITLE),), ()]
    rows.append(_kv("Project", layout.project_name))
    source = "Form" if layout.appraisal is None else "Quality tool"
    rows.append(_kv(source, f"{layout.template_name} (v{layout.template_version})"))
    rows.append(_kv("Export mode", _MODE_LABELS[layout.mode]))
    rows.append(_kv("Generated at", layout.generated_at.isoformat()))
    rows.append(_kv("Articles", len(layout.articles)))
    rows.append(_kv("Entries", count_level_records(layout.sections, layout.articles)))

    # Rendered from the allocated titles, so the list is the real sheet list.
    rows.extend(_block("Contents"))
    rows.extend((Cell(""), Cell(name)) for name in titles.order)

    if titles.matrix_omitted:
        rows.append(())
        rows.append((Cell(_MATRIX_OMITTED_NOTE, _WRAP),))

    rows.extend(_block("Legend"))
    rows.extend((Cell(glyph, _TITLE), Cell(meaning)) for glyph, meaning in _LEGEND)
    has_data = "data" in titles.fixed
    if has_data:
        rows.append((Cell(""), Cell("The Data sheet has each text on its own line in other_text.")))

    rows.extend(_value_rows(layout, has_data=has_data))
    rows.extend(_codebook_rows(layout))
    rows.extend(_ai_tool_rows(layout))
    if "verification" in titles.fixed:
        rows.append(())
        rows.append(_agreement_row(layout))
        rows.append((Cell(""), Cell("all_equal rows divided by rows with n_raters ≥ 2.", _WRAP)))

    if has_data:
        rows.extend(_block("Reading this file"))
        rows.extend((Cell(""), Cell(line, _WRAP)) for line in _reading_lines())

    rows.extend(_block("Where the answers came from"))
    rows.extend((Cell(""), Cell(line, _WRAP)) for line in _LINEAGE)

    rows.extend(_block("Notes"))
    rows.extend((Cell(""), Cell(note, _WRAP)) for note in (*_NOTES, *layout.appraisal_notes))
    rows.extend(_block("Caveats"))
    rows.extend((Cell(""), Cell(caveat, _WRAP)) for caveat in _CAVEATS)

    return SheetSpec(
        title=titles.fixed["front_matter"],
        rows=tuple(rows),
        column_widths=(36.0, 90.0),
        tab_color="1F4E78",
    )
