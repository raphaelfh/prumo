"""Appraisal-summary sub-builder (§7).

Pure, no-IO. Computes a per-domain-verdict + worst-case Overall sheet for
quality-assessment templates. Verdicts arrive as ``ExportValue`` and render
through ``display_value``; ``_appraisal_overall`` ranks the rendered labels.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.services.exports.extraction.sheet_spec import Cell, CellStyle, SheetSpec
from app.services.exports.values import (
    DisplayTarget,
    display_value,
    footnote_key,
    publication_footnotes,
)
from app.services.extraction_export_service import ExportLayout, ExportMode
from app.services.value_semantics import ABSENT_REASON_LABELS

if TYPE_CHECKING:
    from app.services.exports.extraction.workbook import ExportShape, SheetTitles

_HEADER_STYLE = CellStyle(bold=True, fill="EEEEEE")
_RECORD_COL = "Record"
_OVERALL_COL = "Overall"

# Worst-case severity order, most severe first. Case-insensitive match.
# Covers PROBAST (High/Unclear/Low), QUADAS-2 (High/Unclear/Low),
# ROB-2 / ROBINS-I (High/Some concerns/Moderate/Serious/Critical/Low).
_SEVERITY_RANK: tuple[str, ...] = (
    "critical",
    "serious",
    "high",
    "some concerns",
    "moderate",
    "unclear",
    "low",
)

# Recognised risk-label vocabulary (case-folded). Single source of truth for
# "which SELECT field is a domain verdict": a domain's verdict field is the
# first SELECT whose allowed_values are all drawn from this set, which
# separates the judgment fields (Low/High/Unclear) from the SELECT-typed
# signalling questions (Y/PY/PN/N/NI/NA, Y/N/Unclear). Reused by
# extraction_export_service._build_appraisal_model (§7 verdict selection).
_RISK_LABELS: frozenset[str] = frozenset(_SEVERITY_RANK)

# ADR-0016 Phase 4: the rendered labels of a coded-disposition verdict, casefolded.
# `no_information` is now available on EVERY field (incl. a risk-verdict field), and
# a marker verdict arrives as an ExportValue that `display_value` renders to its
# stable label. Such a verdict is EXCLUDED from the worst-case rank — a "the source is
# silent" answer must never silently force a Critical Overall. Derived from the
# single ABSENT_REASON_LABELS source so the exclusion can't drift from the cell.
# "No information" is the instrument's own wording of the same answer, which a
# domain scale may carry as an option.
_DISPOSITION_LABELS_CF: frozenset[str] = frozenset(
    label.casefold() for label in (*ABSENT_REASON_LABELS.values(), "No information")
)


def judgment_tone(label: str | None) -> str:
    """Traffic-light tone of a rendered judgment label: ``high|unclear|low|none``.

    Blank and coded dispositions ("Not reported", "Not applicable", "Not
    evaluated") are ``none``, as in the worst-case rollup; ``low`` is the only
    green; every other label that is not clearly high (including a novel one)
    reads ``unclear``, so an unknown vocabulary never shows as a green light.
    """
    if label is None or not str(label).strip():
        return "none"
    folded = str(label).strip().casefold()
    if folded in _DISPOSITION_LABELS_CF:
        return "none"
    if folded in _SEVERITY_RANK[:3]:
        return "high"
    if folded == "low":
        return "low"
    return "unclear"


def _verdict_rank(verdict: Any) -> int:
    """Severity rank for one verdict; higher == worse. Blank == -1 (ignored).

    A non-empty verdict not in the known table outranks every known label
    (rank == len(table)) so a novel risk label never silently downgrades the
    Overall — the rollup fails toward caution, not toward a green light.

    A resolved coded-disposition verdict ("Not reported" / "Not applicable" /
    "Not evaluated") is also -1 (excluded, ADR-0016 Phase 4): it is not a risk
    judgement, so it neither downgrades nor inflates the worst-case Overall.
    """
    if verdict is None:
        return -1
    text = str(verdict).strip()
    if not text:
        return -1
    lowered = text.casefold()
    if lowered in _DISPOSITION_LABELS_CF:
        return -1
    for rank, label in enumerate(reversed(_SEVERITY_RANK)):
        if lowered == label:
            return rank
    # Unknown non-empty label: most severe.
    return len(_SEVERITY_RANK)


def _appraisal_overall(verdicts: tuple[Any, ...]) -> Any:
    """Worst-case rollup over a record's domain verdicts (§7).

    Returns the original (label-preserving) verdict with the highest severity
    rank; blanks are ignored; an all-blank record yields None (blank Overall).
    Ties resolve to the first encountered, keeping output deterministic.
    """
    worst: Any = None
    worst_rank = -1
    for verdict in verdicts:
        rank = _verdict_rank(verdict)
        if rank > worst_rank:
            worst_rank = rank
            worst = verdict
    return worst if worst_rank >= 0 else None


def build_appraisal_summary(
    layout: ExportLayout, titles: SheetTitles, shape: ExportShape
) -> SheetSpec | None:
    """Build the conditional appraisal-summary sheet (§7).

    Returns None when ``allocate_titles`` left the role out because the
    exported template carries no appraisal layer (``layout.appraisal is
    None``) — the workbook orchestrator then omits
    sheet #k+1 and any risk-of-bias section still renders on its level sheet.

    Mode-aware Overall columns (§7):
      * consensus / single_user -> a single ``Overall`` column (the record's
        worst-case rollup, already computed on ``AppraisalRow.overall``).
      * all_users -> consensus ``Overall`` + one ``Overall`` column per
        reviewer, in ``layout.reviewers`` order (mirrors the matrix
        reviewer-axis fan-out), keyed by ``AppraisalRow.per_reviewer_overall``.

    Publication (§5 rule 8, §12.3) drops both worst-domain Overall kinds, keeps
    the template's ``derived_labels`` overalls in full text (D7), renders the
    verdicts as Publication cells and closes with the footnote block.
    """
    title = titles.fixed.get("appraisal_summary")
    appraisal = layout.appraisal
    if title is None or appraisal is None:
        return None

    domain_labels = appraisal.domain_labels
    header_cells = [Cell(_RECORD_COL, _HEADER_STYLE)]
    header_cells.extend(Cell(label, _HEADER_STYLE) for label in domain_labels)

    # A template that declares a `derived_judgments` spec (PROBAST+AI) replaces
    # the legacy single worst-case column with its own named overalls, computed
    # by `derived_judgment_service` — the same module the run view uses.
    # Templates without a spec keep the legacy column unchanged.
    derived_labels = appraisal.derived_labels
    publication = shape == "publication"
    target: DisplayTarget = "publication" if publication else "matrix"
    legacy_overall = not derived_labels and not publication
    header_cells.extend(Cell(label, _HEADER_STYLE) for label in derived_labels)
    if legacy_overall:
        header_cells.append(Cell(_OVERALL_COL, _HEADER_STYLE))

    reviewer_overall_cols: tuple[Any, ...] = ()
    # Only for templates WITHOUT a spec. The per-reviewer column is the legacy
    # lenient rollup, which drops "Not reported" and blanks — so beside the
    # derived columns it prints Low on the very row they call Unclear, and rolls
    # development *Quality* together with evaluation *Risk of Bias* into one
    # meaningless number. A template that declares its own overalls has exactly
    # those overalls; a second, laxer answer next to them is worse than none.
    if layout.mode is ExportMode.ALL_USERS and legacy_overall:
        reviewer_overall_cols = tuple(layout.reviewers)
        for reviewer in reviewer_overall_cols:
            header_cells.append(Cell(f"{_OVERALL_COL} — {reviewer.display_label}", _HEADER_STYLE))

    rows: list[tuple[Cell, ...]] = [tuple(header_cells)]
    used: set[str] = set()
    for row in appraisal.rows:
        cells = [Cell(row.record_label)]
        for v, f in zip(row.domain_verdicts, appraisal.domain_fields, strict=True):
            if publication and v is not None and (key := footnote_key(v)) is not None:
                used.add(key)
            cells.append(Cell(None if v is None else display_value(v, f, target=target)))
        cells.extend(Cell(v) for v in row.derived_values)
        if legacy_overall:
            cells.append(Cell(row.overall))
        for reviewer in reviewer_overall_cols:
            cells.append(Cell(row.per_reviewer_overall.get(reviewer.reviewer_id)))
        rows.append(tuple(cells))
    notes = publication_footnotes(used)
    if notes:
        rows.extend(((Cell(None),), *((Cell(n),) for n in notes)))

    # Record column + the overall column(s) — one legacy, or one per declared
    # derived judgment — plus one width per domain and per per-reviewer Overall.
    overall_cols = len(derived_labels) + (1 if legacy_overall else 0)
    domain_and_overall = len(domain_labels) + overall_cols + len(reviewer_overall_cols)
    return SheetSpec(
        title=title,
        rows=tuple(rows),
        freeze="B2",
        column_widths=(28.0,) + (16.0,) * domain_and_overall,
    )
