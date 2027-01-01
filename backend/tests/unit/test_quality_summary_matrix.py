"""The overall columns of the quality summary: derived overalls replace the legacy one."""

from __future__ import annotations

from dataclasses import replace
from uuid import uuid4

from app.models.extraction import ExtractionFieldType
from app.services.exports.extraction_snapshot_reader import AllowedValue
from app.services.exports.values import to_export_value
from app.services.extraction_export_service import AppraisalModel, AppraisalRow, FieldDescriptor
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


def test_a_recorded_overall_is_the_only_overall_of_the_summary() -> None:
    field = FieldDescriptor(
        field_id=uuid4(),
        label="Overall risk of bias",
        type=ExtractionFieldType.SELECT,
        allowed_values=(AllowedValue("Low", "Low"), AllowedValue("High", "High")),
        name="overall_risk_of_bias",
    )
    model = _model((), ())
    model = replace(
        model,
        overall_field=field,
        rows=(replace(model.rows[0], overall=to_export_value({"value": "Low"}, field, {})),),
    )
    labels, cells = overall_columns(model, model.rows[0])
    assert labels == ["Overall risk of bias"]
    assert [(c.label, c.tone) for c in cells] == [("Low", "low")]
