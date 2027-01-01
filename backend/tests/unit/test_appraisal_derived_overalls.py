"""The appraisal sheet's overall columns come from the shared rule module.

Templates WITHOUT a ``derived_judgments`` spec keep the legacy single
worst-case ``Overall`` column, byte for byte.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import patch
from uuid import uuid4

from app.models.extraction import ExtractionFieldType
from app.services.exports.descriptors import ValueKey, value_key
from app.services.exports.extraction.appraisal_summary import build_appraisal_summary
from app.services.exports.extraction.workbook import ExportShape, SheetTitles
from app.services.exports.extraction_snapshot_reader import AllowedValue
from app.services.exports.values import ExportValue, to_export_value
from app.services.extraction_export_service import (
    AppraisalModel,
    AppraisalRow,
    ArticleDescriptor,
    ExportMode,
    ExtractionExportService,
    FieldDescriptor,
    SectionDescriptor,
)

#: ``_Layout`` is a duck-typed stand-in, so the titles are given, not allocated.
_TITLES = SheetTitles(
    fixed={"appraisal_summary": "Appraisal"},
    levels={},
    order=("Appraisal",),
    matrix_omitted=False,
)


_RISK = FieldDescriptor(
    field_id=uuid4(),
    label="Risk of bias",
    type=ExtractionFieldType.SELECT,
    allowed_values=tuple(AllowedValue(x, x) for x in ("Low", "High", "Unclear")),
)


def _ev(field: FieldDescriptor, raw: Any) -> ExportValue:
    return to_export_value(raw if isinstance(raw, dict) else {"value": raw}, field, {})


_NI = {"value": None, "absent_reason": "no_information"}


class _Layout:
    def __init__(self, appraisal: Any, mode: ExportMode = ExportMode.CONSENSUS) -> None:
        self.appraisal = appraisal
        self.mode = mode
        self.reviewers: tuple[Any, ...] = ()


def test_legacy_template_keeps_single_overall_column() -> None:
    model = AppraisalModel(
        domain_section_ids=(),
        domain_labels=("D1", "D2"),
        domain_fields=(_RISK, _RISK),
        rows=(
            AppraisalRow(
                article_id=None,
                record_label="Art 1",
                domain_verdicts=(_ev(_RISK, "Low"), _ev(_RISK, "High")),
                overall="High",
                per_reviewer_overall={},
            ),
        ),
    )
    layout = _Layout(model)
    sheet = build_appraisal_summary(layout, _TITLES, ExportShape.COMPLETE)
    assert sheet is not None
    assert tuple(c.value for c in sheet.rows[0]) == ("Article", "D1", "D2", "Overall")
    assert tuple(c.value for c in sheet.rows[1]) == ("Art 1", "Low", "High", "High")


def test_spec_template_emits_named_overall_columns() -> None:
    model = AppraisalModel(
        domain_section_ids=(),
        domain_labels=("Dev D1",),
        domain_fields=(_RISK,),
        rows=(
            AppraisalRow(
                article_id=None,
                record_label="Art 1",
                domain_verdicts=(_ev(_RISK, "Low"),),
                overall=None,
                per_reviewer_overall={},
                derived_values=("Low", None),
            ),
        ),
        derived_labels=("Overall quality (development)", "Overall RoB (evaluation)"),
    )
    layout = _Layout(model)
    sheet = build_appraisal_summary(layout, _TITLES, ExportShape.COMPLETE)
    assert sheet is not None
    header = tuple(c.value for c in sheet.rows[0])
    assert header == (
        "Article",
        "Dev D1",
        "Overall quality (development)",
        "Overall RoB (evaluation)",
    )
    assert "Overall" not in header[2:], "legacy worst-case column must not double up"
    assert tuple(c.value for c in sheet.rows[1]) == ("Art 1", "Low", "Low", None)


class _Reviewer:
    def __init__(self, label: str) -> None:
        self.reviewer_id = uuid4()
        self.display_label = label


def test_all_users_keeps_per_reviewer_overall_for_a_legacy_template() -> None:
    reviewer = _Reviewer("Ana")
    model = AppraisalModel(
        domain_section_ids=(),
        domain_labels=("D1",),
        domain_fields=(_RISK,),
        rows=(
            AppraisalRow(
                article_id=None,
                record_label="Art 1",
                domain_verdicts=(_ev(_RISK, "Low"),),
                overall="Low",
                per_reviewer_overall={reviewer.reviewer_id: "High"},
            ),
        ),
    )
    layout = _Layout(model, mode=ExportMode.ALL_USERS)
    layout.reviewers = (reviewer,)
    sheet = build_appraisal_summary(layout, _TITLES, ExportShape.COMPLETE)
    assert sheet is not None
    assert tuple(c.value for c in sheet.rows[0]) == ("Article", "D1", "Overall", "Overall — Ana")


def test_all_users_spec_template_does_not_emit_the_legacy_per_reviewer_overall() -> None:
    """The legacy per-reviewer rollup contradicts the derived rule on the SAME
    row: it drops "Not reported" and blanks, so it prints Low where the
    computed overall (and the banner) say Unclear. A template that defines its
    own overalls has exactly those overalls — no second, laxer answer beside
    them."""
    reviewer = _Reviewer("Ana")
    model = AppraisalModel(
        domain_section_ids=(),
        domain_labels=("Dev D1",),
        domain_fields=(_RISK,),
        rows=(
            AppraisalRow(
                article_id=None,
                record_label="Art 1",
                domain_verdicts=(_ev(_RISK, _NI),),
                overall=None,
                # What the lenient legacy rule would have printed here.
                per_reviewer_overall={reviewer.reviewer_id: "Low"},
                derived_values=("Unclear",),
            ),
        ),
        derived_labels=("Overall quality (development)",),
    )
    layout = _Layout(model, mode=ExportMode.ALL_USERS)
    layout.reviewers = (reviewer,)
    sheet = build_appraisal_summary(layout, _TITLES, ExportShape.COMPLETE)
    assert sheet is not None
    header = tuple(c.value for c in sheet.rows[0])
    assert header == ("Article", "Dev D1", "Overall quality (development)")
    assert not any(str(label).startswith("Overall — ") for label in header)
    # The row must not carry the contradicting "Low" anywhere.
    assert tuple(c.value for c in sheet.rows[1]) == ("Art 1", "Not reported", "Unclear")
    # Column widths stay aligned with the emitted header.
    assert len(sheet.column_widths) == len(header)


# --- the model builder itself (the `if spec:` branch) -----------------------


def _section(
    name: str, label: str, field_name: str, field_label: str = "Risk of bias"
) -> tuple[SectionDescriptor, Any]:
    section_id, field_id = uuid4(), uuid4()
    field = FieldDescriptor(
        field_id=field_id,
        label=field_label,
        type=ExtractionFieldType.SELECT,
        allowed_values=tuple(AllowedValue(x, x) for x in ("Low", "High", "Unclear")),
        name=field_name,
    )
    return (
        SectionDescriptor(
            entity_type_id=section_id,
            label=label,
            parent_entity_type_id=None,
            fields=(field,),
            name=name,
        ),
        field,
    )


def _article(run_id: Any, section_instances: dict[Any, tuple[Any, ...]]) -> ArticleDescriptor:
    return ArticleDescriptor(
        article_id=uuid4(),
        article_label="Art 1",
        run_id=run_id,
        version_id=None,
        entries={(sid, None): ids for sid, ids in section_instances.items()},
    )


def test_build_appraisal_model_computes_derived_values_from_the_spec() -> None:
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    s2, f2 = _section("d2", "D2", "risk_of_bias")
    run_id, i1, i2 = uuid4(), uuid4(), uuid4()
    article = _article(run_id, {s1.entity_type_id: (i1,), s2.entity_type_id: (i2,)})
    value_map: dict[ValueKey, ExportValue] = {
        value_key(run_id, i1, f1.field_id): _ev(f1, "Low"),
        value_key(run_id, i2, f2.field_id): _ev(f2, "High"),
    }
    spec = {
        "derived_judgments": [
            {
                "id": "overall_rob",
                "label": "Overall RoB",
                "rule": "worst_domain",
                "inputs": [
                    {"section": "d1", "field": "risk_of_bias"},
                    {"section": "d2", "field": "risk_of_bias"},
                ],
            }
        ]
    }

    model = ExtractionExportService._build_appraisal_model(
        sections=(s1, s2),
        articles=(article,),
        reviewers=(),
        value_map=value_map,
        mode=ExportMode.CONSENSUS,
        reviewer_id=None,
        rules_by_article={article.article_id: spec},
    )
    assert model is not None
    assert model.derived_labels == ("Overall RoB",)
    assert model.rows[0].derived_values == ("High",)


def test_build_appraisal_model_without_a_spec_has_no_derived_columns() -> None:
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    run_id, i1 = uuid4(), uuid4()
    article = _article(run_id, {s1.entity_type_id: (i1,)})
    model = ExtractionExportService._build_appraisal_model(
        sections=(s1,),
        articles=(article,),
        reviewers=(),
        value_map={value_key(run_id, i1, f1.field_id): _ev(f1, "Low")},
        mode=ExportMode.CONSENSUS,
        reviewer_id=None,
    )
    assert model is not None
    assert model.derived_labels == ()
    assert model.rows[0].derived_values == ()
    assert model.rows[0].overall == "Low"


def _model_with_recorded_overall(
    recorded: Any, *, mode: ExportMode = ExportMode.CONSENSUS, reviewers: tuple[Any, ...] = ()
) -> AppraisalModel:
    """PROBAST's shape: one judged domain (High) and the tool's own overall question."""
    s1, f1 = _section("d1", "Analysis", "risk_of_bias")
    s2, f2 = _section("overall", "Overall", "overall_risk_of_bias", "Overall risk of bias")
    run_id, i1, i2 = uuid4(), uuid4(), uuid4()
    values = {value_key(run_id, i1, f1.field_id): _ev(f1, "High")}
    if recorded is not None:
        values[value_key(run_id, i2, f2.field_id)] = _ev(f2, recorded)
        for r in reviewers:
            values[value_key(run_id, i2, f2.field_id, r.reviewer_id)] = _ev(f2, recorded)
    model = ExtractionExportService._build_appraisal_model(
        sections=(s1, s2),
        articles=(_article(run_id, {s1.entity_type_id: (i1,), s2.entity_type_id: (i2,)}),),
        reviewers=reviewers,
        value_map=values,
        mode=mode,
        reviewer_id=None,
    )
    assert model is not None
    return model


def _sheet(model: AppraisalModel, shape: ExportShape, reviewers: tuple[Any, ...] = ()) -> Any:
    layout = _Layout(model, ExportMode.ALL_USERS if reviewers else ExportMode.CONSENSUS)
    layout.reviewers = reviewers
    sheet = build_appraisal_summary(layout, _TITLES, shape)
    assert sheet is not None
    return [tuple(c.value for c in row) for row in sheet.rows]


def test_a_tool_with_its_own_overall_question_shows_only_the_recorded_answer() -> None:
    rows = _sheet(_model_with_recorded_overall("Low"), ExportShape.COMPLETE)
    assert rows == [("Article", "Analysis", "Overall risk of bias"), ("Art 1", "High", "Low")]


def test_an_overall_nobody_recorded_stays_empty_and_is_never_worked_out() -> None:
    rows = _sheet(_model_with_recorded_overall(None), ExportShape.COMPLETE)
    assert rows[1] == ("Art 1", "High", None)


def test_the_publication_sheet_keeps_the_recorded_overall_with_its_footnote() -> None:
    rows = _sheet(_model_with_recorded_overall(_NI), ExportShape.PUBLICATION)
    assert rows[0] == ("Article", "Analysis", "Overall risk of bias")
    assert rows[1][:2] == ("Art 1", "High")
    assert rows[1][2] and len(rows) > 2  # the abbreviation, and the note that spells it out


def test_all_users_has_each_reviewers_recorded_overall() -> None:
    reviewers = (_Reviewer("Ana"),)
    model = _model_with_recorded_overall("Low", mode=ExportMode.ALL_USERS, reviewers=reviewers)
    rows = _sheet(model, ExportShape.COMPLETE, reviewers)
    assert rows[0] == ("Article", "Analysis", "Overall risk of bias", "Overall risk of bias — Ana")
    assert rows[1] == ("Art 1", "High", "Low", "Low")


def test_recommendation_entries_contribute_no_derived_column() -> None:
    """Spec 2026-08-22 §8: derived columns are the OVERALLS only — entries
    with a ``target`` are recommendations (advice for a stored judgment, not
    record) and must not become workbook columns."""
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    run_id, i1 = uuid4(), uuid4()
    article = _article(run_id, {s1.entity_type_id: (i1,)})
    spec = {
        "derived_judgments": [
            {
                "id": "d1_rob",
                "label": "D1 recommendation",
                "rule": "signaling_worst",
                "target": {"section": "d1", "field": "risk_of_bias"},
                "rationale": {"section": "d1", "field": "risk_of_bias_rationale"},
                "inputs": [{"section": "d1", "field": "q1"}],
            },
            {
                "id": "overall_rob",
                "label": "Overall RoB",
                "rule": "worst_domain",
                "summary": {"section": "overall", "field": "summary_rob"},
                "inputs": [{"section": "d1", "field": "risk_of_bias"}],
            },
        ]
    }
    model = ExtractionExportService._build_appraisal_model(
        sections=(s1,),
        articles=(article,),
        reviewers=(),
        value_map={value_key(run_id, i1, f1.field_id): _ev(f1, "High")},
        mode=ExportMode.CONSENSUS,
        reviewer_id=None,
        rules_by_article={article.article_id: spec},
    )
    assert model is not None
    assert model.derived_labels == ("Overall RoB",)
    assert model.rows[0].derived_values == ("High",)


def test_export_warns_on_a_dangling_spec_coordinate() -> None:
    """§9: the run view logged dangling refs while the export silently
    blanked the column — the export path now fires the same event, pointers
    included."""
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    run_id, i1 = uuid4(), uuid4()
    article = _article(run_id, {s1.entity_type_id: (i1,)})
    spec = {
        "derived_judgments": [
            {
                "id": "overall_rob",
                "label": "Overall RoB",
                "rule": "worst_domain",
                "summary": {"section": "overall", "field": "summary_gone"},
                "inputs": [{"section": "d1", "field": "renamed_gone"}],
            }
        ]
    }
    with patch("app.services.derived_judgment_service.logger") as mock_logger:
        model = ExtractionExportService._build_appraisal_model(
            sections=(s1,),
            articles=(article,),
            reviewers=(),
            value_map={value_key(run_id, i1, f1.field_id): _ev(f1, "High")},
            mode=ExportMode.CONSENSUS,
            reviewer_id=None,
            rules_by_article={article.article_id: spec},
        )
    assert model is not None
    warned = mock_logger.warning.call_args
    assert warned is not None
    assert warned.args[0] == "qa_derived_spec_dangling_ref"
    assert ("d1", "renamed_gone") in warned.kwargs["coordinates"]
    assert ("overall", "summary_gone") in warned.kwargs["coordinates"]


def test_export_stays_silent_when_the_spec_resolves() -> None:
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    run_id, i1 = uuid4(), uuid4()
    article = _article(run_id, {s1.entity_type_id: (i1,)})
    spec = {
        "derived_judgments": [
            {
                "id": "overall_rob",
                "label": "Overall RoB",
                "rule": "worst_domain",
                "inputs": [{"section": "d1", "field": "risk_of_bias"}],
            }
        ]
    }
    with patch("app.services.derived_judgment_service.logger") as mock_logger:
        ExtractionExportService._build_appraisal_model(
            sections=(s1,),
            articles=(article,),
            reviewers=(),
            value_map={value_key(run_id, i1, f1.field_id): _ev(f1, "High")},
            mode=ExportMode.CONSENSUS,
            reviewer_id=None,
            rules_by_article={article.article_id: spec},
        )
    assert mock_logger.warning.call_args is None


def test_articles_on_different_versions_each_compute_their_own_overalls() -> None:
    """One export, three pinned rule sets: the columns are every version's
    overalls in first-seen order, and an article prints blank under an
    overall its own version does not define (a version without a spec too)."""
    s1, f1 = _section("d1", "D1", "risk_of_bias")
    s2, f2 = _section("d2", "D2", "risk_of_bias")
    run_a, run_b, run_c, i1, i2 = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    entries = {s1.entity_type_id: (i1,), s2.entity_type_id: (i2,)}
    article_a, article_b = _article(run_a, entries), _article(run_b, entries)
    article_c = _article(run_c, entries)
    value_map: dict[ValueKey, ExportValue] = {
        value_key(run, iid, f.field_id): _ev(f, verdict)
        for run in (run_a, run_b, run_c)
        for iid, f, verdict in ((i1, f1, "Low"), (i2, f2, "High"))
    }

    def _overall(entry_id: str, label: str, section: str) -> dict[str, Any]:
        return {
            "id": entry_id,
            "label": label,
            "rule": "worst_domain",
            "inputs": [{"section": section, "field": "risk_of_bias"}],
        }

    model = ExtractionExportService._build_appraisal_model(
        sections=(s1, s2),
        articles=(article_a, article_b, article_c),
        reviewers=(),
        value_map=value_map,
        mode=ExportMode.CONSENSUS,
        reviewer_id=None,
        rules_by_article={
            article_a.article_id: {"derived_judgments": [_overall("o1", "Overall D1", "d1")]},
            article_b.article_id: {"derived_judgments": [_overall("o2", "Overall D2", "d2")]},
        },
    )

    assert model is not None
    assert model.derived_labels == ("Overall D1", "Overall D2")
    assert [r.derived_values for r in model.rows] == [
        ("Low", None),
        (None, "High"),
        (None, None),
    ]
