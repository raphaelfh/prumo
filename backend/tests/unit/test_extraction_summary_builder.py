"""Unit tests for the Summary sub-builder. Pure — no DB."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from typing import get_args
from uuid import uuid4

from app.models.extraction import (
    ExtractionCardinality,
    ExtractionFieldType,
)
from app.schemas.extraction_export import ExportOmitReason
from app.services.exports.descriptors import value_key
from app.services.exports.extraction.eligibility import OMIT_REASON_LABELS
from app.services.exports.extraction.summary import _completeness, build_summary
from app.services.exports.extraction.workbook import ExportShape, allocate_titles
from app.services.exports.values import ExportValue, to_export_value
from app.services.extraction_export_service import (
    ArticleDescriptor,
    ExportLayout,
    ExportMode,
    FieldDescriptor,
    OmittedArticle,
    SectionDescriptor,
)


def _field():
    return FieldDescriptor(
        field_id=uuid4(),
        label="F",
        type=ExtractionFieldType.TEXT,
        allowed_values=(),
    )


def _study_section_two_fields():
    eid = uuid4()
    return SectionDescriptor(
        entity_type_id=eid,
        label="Study",
        parent_entity_type_id=None,
        fields=(_field(), _field()),
        cardinality=ExtractionCardinality.ONE,
        sort_order=0,
    )


def _layout(sections, articles, value_map, omitted=()):
    return ExportLayout(
        project_name="P",
        template_name="CHARMS",
        template_version=1,
        sections=sections,
        articles=articles,
        reviewers=(),
        mode=ExportMode.CONSENSUS,
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
        generated_at=datetime(2026, 1, 1, tzinfo=UTC),
        omitted=omitted,
        value_map=value_map,
    )


def _flat(spec) -> str:
    return " \n ".join(
        " | ".join("" if c.value is None else str(c.value) for c in row) for row in spec.rows
    )


def test_summary_one_row_per_article_with_completeness():
    section = _study_section_two_fields()
    inst = uuid4()
    run = uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="Gaca, 2011",
        run_id=run,
        version_id=None,
        entries={(section.entity_type_id, None): (inst,)},
    )
    f0, f1 = section.fields
    # one of two fields filled → 50% completeness
    value_map = {value_key(run, inst, f0.field_id): to_export_value({"value": "filled"}, f0, {})}
    layout = _layout((section,), (article,), value_map)
    spec = build_summary(layout, allocate_titles(layout, ExportShape.COMPLETE, include_matrix=True))
    flat = _flat(spec)
    assert spec.title == "Summary"
    assert "Gaca, 2011" in flat
    # 1/2 fields present
    assert "1" in flat and "2" in flat


def test_summary_has_an_article_row_then_one_row_per_entry():
    """§10: one row per article, THEN one row per entry per root group.

    Was one row per model and NO article row, so a template with a group had
    no whole-article line at all.
    """
    study = _study_section_two_fields()
    container = SectionDescriptor(
        entity_type_id=uuid4(),
        label="Models",
        parent_entity_type_id=None,
        fields=(),
        cardinality=ExtractionCardinality.MANY,
        sort_order=1,
        entry_label="model",
    )
    run = uuid4()
    m_a, m_b = uuid4(), uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="Gaca, 2011",
        run_id=run,
        version_id=None,
        entries={
            (study.entity_type_id, None): (uuid4(),),
            (container.entity_type_id, None): (m_a, m_b),
        },
    )
    layout = _layout((study, container), (article,), {})
    spec = build_summary(layout, allocate_titles(layout, ExportShape.COMPLETE, include_matrix=True))

    body = list(spec.rows[1:])
    assert [c[1].value for c in body] == ["", "Model 1", "Model 2"]


def test_an_entry_row_counts_only_its_own_subtree():
    """The Summary face of the flat-tuple defect.

    Entry A's child is filled, entry B's is not. Resolved through a
    `model_index` into `model_instances` — which held BOTH children — B's row
    read A's value and reported itself complete.
    """
    group_id = uuid4()
    child_id = uuid4()
    field_id = uuid4()
    group = SectionDescriptor(
        entity_type_id=group_id,
        label="Models",
        parent_entity_type_id=None,
        fields=(),
        cardinality=ExtractionCardinality.MANY,
        sort_order=0,
        entry_label="model",
    )
    child = SectionDescriptor(
        entity_type_id=child_id,
        label="Development",
        parent_entity_type_id=group_id,
        fields=(
            FieldDescriptor(
                field_id=field_id,
                label="Method",
                type=ExtractionFieldType.TEXT,
                allowed_values=(),
            ),
        ),
        cardinality=ExtractionCardinality.ONE,
        sort_order=1,
    )
    run, m_a, m_b, c_a, c_b = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="Gaca, 2011",
        run_id=run,
        version_id=None,
        entries={
            (group_id, None): (m_a, m_b),
            (child_id, m_a): (c_a,),
            (child_id, m_b): (c_b,),
        },
    )
    layout = _layout(
        (group, child),
        (article,),
        {
            value_key(run, c_a, field_id): to_export_value(
                {"value": "Logistic"}, child.fields[0], {}
            )
        },
    )
    spec = build_summary(layout, allocate_titles(layout, ExportShape.COMPLETE, include_matrix=True))

    body = list(spec.rows[1:])
    # article row, then Model 1 (1/1), then Model 2 (0/1).
    assert [(r[1].value, r[2].value, r[3].value) for r in body] == [
        ("", 1, 2),
        ("Model 1", 1, 1),
        ("Model 2", 0, 1),
    ]


def test_completeness_is_over_the_questions_of_the_articles_own_version():
    """A question added later is not asked of it, and one taken out since still was."""
    kept, added, removed = _field(), _field(), _field()
    now = replace(_study_section_two_fields(), fields=(kept, added))
    then = replace(now, fields=(kept, removed))
    v1, v2, instance, run = uuid4(), uuid4(), uuid4(), uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="A",
        run_id=run,
        version_id=v1,
        entries={(now.entity_type_id, None): (instance,)},
    )
    value_map = {
        value_key(run, instance, f.field_id): to_export_value({"value": "x"}, f, {})
        for f in (kept, removed)
    }
    layout = replace(
        _layout((now,), (article,), value_map), sections_by_version={v1: (then,), v2: (now,)}
    )
    spec = build_summary(layout, allocate_titles(layout, ExportShape.COMPLETE, include_matrix=True))
    assert [c.value for c in spec.rows[1]] == ["A", "", 2, 2, "100%"]


def test_summary_lists_each_omitted_article():
    omitted = (
        OmittedArticle(uuid4(), "Smith 2020b", "no_run"),
        OmittedArticle(uuid4(), "Jones 2019", "extract"),
    )
    layout = _layout((), (), {}, omitted=omitted)
    spec = build_summary(layout, allocate_titles(layout, ExportShape.COMPLETE, include_matrix=True))
    rows = [tuple(c.value for c in r) for r in spec.rows]
    start = rows.index(("Articles left out of this file", "Why")) + 1
    assert rows[start:] == [("Smith 2020b", "Not finished yet"), ("Jones 2019", "Not finished yet")]


def test_every_reason_to_leave_a_report_out_has_words() -> None:
    assert set(OMIT_REASON_LABELS) == set(get_args(ExportOmitReason))


def test_completeness_counts_markers_and_stamps_not_cleared_values() -> None:
    marker, stamp, cleared, empty = (_field() for _ in range(4))
    section = SectionDescriptor(
        entity_type_id=uuid4(),
        label="Study",
        parent_entity_type_id=None,
        fields=(marker, stamp, cleared, empty),
        cardinality=ExtractionCardinality.ONE,
        sort_order=0,
    )
    run, inst = uuid4(), uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="Gaca, 2011",
        run_id=run,
        version_id=None,
        entries={(section.entity_type_id, None): (inst,)},
    )
    value_map = {
        value_key(run, inst, marker.field_id): to_export_value(
            {"value": None, "absent_reason": "no_information"}, marker, {}
        ),
        value_key(run, inst, stamp.field_id): ExportValue(
            raw=None, status="absent", absent_code="not_applicable", out_of_scope=True
        ),
        value_key(run, inst, cleared.field_id): to_export_value({"value": None}, cleared, {}),
        # An empty string counted as "filled" before PR3.
        value_key(run, inst, empty.field_id): to_export_value({"value": ""}, empty, {}),
    }
    assert _completeness(_layout((section,), (article,), value_map), article, None) == (2, 4)


def test_single_user_completeness_reads_the_reviewer_slot() -> None:
    f, r = _field(), uuid4()
    section = SectionDescriptor(
        entity_type_id=uuid4(),
        label="Study",
        parent_entity_type_id=None,
        fields=(f,),
        cardinality=ExtractionCardinality.ONE,
        sort_order=0,
    )
    run, inst = uuid4(), uuid4()
    article = ArticleDescriptor(
        article_id=uuid4(),
        article_label="A",
        run_id=run,
        version_id=None,
        entries={(section.entity_type_id, None): (inst,)},
    )
    layout = replace(
        _layout(
            (section,),
            (article,),
            {value_key(run, inst, f.field_id, r): to_export_value({"value": "x"}, f, {})},
        ),
        mode=ExportMode.SINGLE_USER,
        reviewer_id=r,
    )
    assert _completeness(layout, article, None) == (1, 1)
