"""The overall columns of the quality summary: derived overalls replace the legacy one."""

from __future__ import annotations

from uuid import uuid4

from app.services.extraction_export_service import AppraisalModel, AppraisalRow
from app.services.quality_summary_service import overall_columns


def _model(derived_labels: tuple[str, ...], derived: tuple[str | None, ...]) -> AppraisalModel:
    row = AppraisalRow(
        article_id=uuid4(),
        record_label="Smith 2020",
        domain_verdicts=(),
        overall="High",
        per_reviewer_overall={},
        derived_values=derived,
    )
    return AppraisalModel(
        domain_section_ids=(),
        domain_labels=(),
        domain_fields=(),
        rows=(row,),
        derived_labels=derived_labels,
    )


def test_legacy_template_has_one_overall_column() -> None:
    model = _model((), ())
    labels, cells = overall_columns(model, model.rows[0])
    assert labels == ["Overall"]
    assert [(c.label, c.tone) for c in cells] == [("High", "high")]


def test_derived_labels_replace_the_legacy_overall() -> None:
    model = _model(("Risk of bias", "Quality"), ("Unclear", None))
    labels, cells = overall_columns(model, model.rows[0])
    assert labels == ["Risk of bias", "Quality"]
    assert [(c.label, c.tone) for c in cells] == [("Unclear", "unclear"), (None, "none")]
