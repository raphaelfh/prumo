"""Integration coverage for the appraisal-summary sheet (§7).

Exercises ``ExtractionExportService.resolve_layout`` end-to-end against
the real local Supabase Postgres (RLS, CHECK constraints, the real
``version.schema_`` snapshot) for a **quality_assessment** template:

* **Emission gate** — a QA template with risk-label SELECT verdict fields
  yields ``layout.appraisal is not None``; the project's plain
  ``extraction`` template under the same fixture yields
  ``layout.appraisal is None`` (the sections then ship on their level
  sheets only).
* **Mode-aware Overall (§7)** —
    * consensus → one final-score ``Overall`` per record (worst-case
      rollup over the published domain verdicts);
    * all_users → consensus ``Overall`` plus one ``Overall`` per reviewer
      (``per_reviewer_overall`` keyed by ``reviewer_id``, in
      ``layout.reviewers`` order), mirroring the matrix reviewer fan-out;
    * single_user → that reviewer's rollup, with no per-reviewer columns.
* **Render-through** — ``build_workbook`` writes the resolved scalar
  verdicts into the ``Appraisal`` cells (no envelope-dict leak).

The fixture builds a self-contained two-domain QA project template
(pointing at the seeded global PROBAST), drives a real run to FINALIZED
publishing the two domain verdicts via the HITL services, and adds a
second reviewer's divergent per-coordinate decisions for the all-users /
single-user cases. Every article/template/instance query is scoped by
``project_id`` (test-fixture scoping rule). The ``db_session`` fixture is
SAVEPOINT-isolated, so every write rolls back at teardown.

Setup mirrors the run / instance / proposal / decision flow in
``test_extraction_manual_only_flow.py`` and the export harness in
``test_extraction_export_new_sheets.py``.
"""

from __future__ import annotations

import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.exports.descriptors import root_instance, value_key
from app.services.exports.extraction.workbook import ExportShape, build_workbook
from app.services.extraction_export_service import (
    ExportMode,
    ExtractionExportService,
    _is_risk_verdict,
)
from tests.integration.helpers.qa_fixtures import (
    QAFixture,
    seed_finalized_qa_run,
)

pytestmark = pytest.mark.asyncio


def _service(db: AsyncSession, fx: QAFixture) -> ExtractionExportService:
    return ExtractionExportService(db=db, user_id=str(fx.user_id))


async def test_qa_consensus_layout_emits_appraisal_and_extraction_does_not(
    db_session: AsyncSession,
) -> None:
    """Consensus QA layout carries the appraisal model; extraction does not.

    The QA template's two domains roll up to a single worst-case
    ``Overall`` per record (``Low`` ∨ ``High`` → ``High``). The same
    project's ``extraction`` template has no root SELECT field in the
    risk-of-bias vocabulary, so it yields ``appraisal is None`` (rule 8:
    detection by vocabulary, not by template kind).
    """
    fx = await seed_finalized_qa_run(db_session)
    if fx is None:
        pytest.skip("Missing fixtures.")

    layout = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )

    assert layout.appraisal is not None
    assert layout.appraisal.domain_labels == (fx.domain1_label, fx.domain2_label)
    assert len(layout.appraisal.rows) == 1
    row = layout.appraisal.rows[0]
    assert tuple(v.value_text for v in row.domain_verdicts) == ("Low", "High")
    assert row.overall == "High"
    assert row.per_reviewer_overall == {}

    # Rule 8: detection is by vocabulary at the root, not by template kind.
    extraction_layout = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.extraction_template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )
    roots = [s for s in extraction_layout.sections if s.parent_entity_type_id is None]
    assert roots, "precondition: the extraction template has root sections"
    assert not any(_is_risk_verdict(f) for s in roots for f in s.fields)
    assert extraction_layout.appraisal is None
    assert extraction_layout.appraisal_notes == ()

    await db_session.rollback()


async def test_qa_all_users_and_single_user_overall(db_session: AsyncSession) -> None:
    """All-users adds a per-reviewer Overall; single-user is one rollup.

    All-users: consensus ``Overall`` matches the published worst-case
    (``High``) and ``per_reviewer_overall`` carries one entry per reviewer
    whose rollup is that reviewer's *own* worst-case verdict — which here
    diverges by reviewer: r1 (primary) edits Low on both domains → Overall
    ``Low``; r2 (reviewer) edits High on both → Overall ``High``. The
    divergent labels make the fan-out discriminating: a builder that wrongly
    echoed the consensus Overall into every reviewer's entry would map r1 to
    ``High`` and fail here.

    Single-user (reviewer r2): that reviewer's rollup is ``High`` and the
    per-reviewer map is empty (no reviewer-axis fan-out).
    """
    fx = await seed_finalized_qa_run(db_session, with_second_reviewer=True)
    if fx is None:
        pytest.skip("Missing fixtures.")

    all_users = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.ALL_USERS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )
    assert all_users.appraisal is not None
    row = all_users.appraisal.rows[0]
    # Consensus Overall mirrors the published state (Low ∨ High → High),
    # independent of the reviewer-axis values below.
    assert row.overall == "High"
    # One per-reviewer Overall entry per reviewer, in layout.reviewers order.
    reviewer_ids = [r.reviewer_id for r in all_users.reviewers]
    assert set(row.per_reviewer_overall.keys()) == set(reviewer_ids)
    assert reviewer_ids, "all-users must surface ≥1 reviewer with decisions"
    # Discriminating: each reviewer's rollup is their OWN worst-case, so the
    # labels diverge — r1 (primary) Low, r2 (reviewer) High.
    assert row.per_reviewer_overall[fx.user_id] == "Low"
    assert row.per_reviewer_overall[fx.reviewer_id] == "High"

    single_user = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.SINGLE_USER,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
        reviewer_id=fx.reviewer_id,
    )
    assert single_user.appraisal is not None
    su_row = single_user.appraisal.rows[0]
    assert su_row.overall == "High"
    assert su_row.per_reviewer_overall == {}

    await db_session.rollback()


async def test_qa_appraisal_renders_through_to_workbook(db_session: AsyncSession) -> None:
    """The resolved verdicts reach the ``Appraisal`` cells.

    Builds the consensus QA workbook and asserts the sheet exists, its
    header row is ``(Record, <d1>, <d2>, Overall)`` and the data row's
    last cell is the resolved scalar ``"High"`` — proving no envelope dict
    leaks into the appraisal cells (the value map fed already-resolved
    scalars).
    """
    fx = await seed_finalized_qa_run(db_session)
    if fx is None:
        pytest.skip("Missing fixtures.")

    layout = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )

    wb = load_workbook(
        __import__("io").BytesIO(build_workbook(layout, ExportShape.COMPLETE, include_matrix=True))
    )
    assert "Appraisal" in wb.sheetnames
    sheet = wb["Appraisal"]
    rows = list(sheet.iter_rows(values_only=True))
    assert rows[0] == ("Record", fx.domain1_label, fx.domain2_label, "Overall")
    # One data row; its Overall (last cell) is the resolved scalar.
    assert rows[1][-1] == "High"

    await db_session.rollback()


async def test_qa_appraisal_marker_verdict_excluded_from_overall(
    db_session: AsyncSession,
) -> None:
    """ADR-0016 Phase 4, end-to-end: a coded-disposition verdict published into
    ExtractionPublishedState survives the read + ``to_export_value`` and reaches the
    Appraisal sheet as its stable LABEL (never a dict-stringify), while the
    worst-case Overall EXCLUDES it — so a "the source is silent" verdict cannot
    silently force a most-severe Overall. Pins the DB → resolve → sheet coupling
    the pure unit tests can't (they start from already-resolved scalars).
    """
    fx = await seed_finalized_qa_run(
        db_session,
        domain1_consensus={"value": None, "absent_reason": "no_information"},
    )
    if fx is None:
        pytest.skip("Missing fixtures.")

    layout = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )

    wb = load_workbook(
        __import__("io").BytesIO(build_workbook(layout, ExportShape.COMPLETE, include_matrix=True))
    )
    sheet = wb["Appraisal"]
    rows = list(sheet.iter_rows(values_only=True))
    assert rows[0] == ("Record", fx.domain1_label, fx.domain2_label, "Overall")
    # domain1 cell renders the resolved disposition LABEL — not a dict, not blank.
    assert rows[1][1] == "No information"
    assert rows[1][2] == "High"
    # Overall excludes the marker → the real "High" wins (NOT "No information").
    assert rows[1][-1] == "High"

    await db_session.rollback()


async def test_qa_out_of_scope_domain_reads_not_applicable_end_to_end(
    db_session: AsyncSession,
) -> None:
    """§5 scope fidelity, DB → resolve_layout → sheet.

    A domain the article's own classification takes out of play used to export
    as a BLANK cell while the run view showed a "Not applicable" badge. The
    marking happens once on ``value_map``, so the appraisal sheet AND the
    level sheet inherit it without a builder signature change.

    Domain 2 carries a POISON verdict ("High", the fixture default) that was
    recorded before the reclassification: a blank and "Not applicable" both
    rank -1 in the worst-case rollup, so an unanswered domain would make the
    Overall assertion below vacuous.
    """
    fx = await seed_finalized_qa_run(
        db_session,
        template_schema={
            "scope_rules": {
                # Section machine names are ``label.lower()`` (see ``entity_type``).
                "classifier": {"section": "participants", "field": "signalling"},
                "excludes": {"N": ["analysis"]},
            }
        },
        domain1_signalling={"value": "N"},
    )
    if fx is None:
        pytest.skip("Missing fixtures.")

    layout = await _service(db_session, fx).resolve_layout(
        project_id=fx.project_id,
        template_id=fx.qa_template_id,
        mode=ExportMode.CONSENSUS,
        article_ids=list(fx.article_ids),
        include_ai_metadata=False,
        anonymize_reviewer_names=False,
    )

    wb = load_workbook(
        __import__("io").BytesIO(build_workbook(layout, ExportShape.COMPLETE, include_matrix=True))
    )

    # 1. The appraisal sheet: domain 2 is inapplicable, domain 1 untouched.
    rows = list(wb["Appraisal"].iter_rows(values_only=True))
    assert rows[0] == ("Record", fx.domain1_label, fx.domain2_label, "Overall")
    assert rows[1][1] == "Low"
    assert rows[1][2] == "Not applicable"
    # The out-of-scope "High" no longer inflates the Overall — it is excluded
    # from the worst-case rank exactly as a blank is.
    assert rows[1][-1] == "Low"

    # 1b. The recorded "High" is kept in the value_map, flagged out of scope.
    article = layout.articles[0]
    section = next(s for s in layout.sections if s.label == fx.domain2_label)
    rob = next(f for f in section.fields if f.label == "Risk of bias")
    kept = layout.value_map[
        value_key(article.run_id, root_instance(article, section.entity_type_id), rob.field_id)
    ]
    assert (kept.value_text, kept.out_of_scope) == ("High", True)

    # 2. The publication Articles sheet: both root domains land there, their
    # "Risk of bias" columns in walk order, each named by its domain; the
    # recorded out-of-scope value shows the scope marker (D7).
    pub = load_workbook(
        __import__("io").BytesIO(
            build_workbook(layout, ExportShape.PUBLICATION, include_matrix=False)
        )
    )
    header, row = list(pub["Articles"].iter_rows(values_only=True))[:2]
    rob1, rob2 = (
        header.index(f"{fx.domain1_label}: Risk of bias"),
        header.index(f"{fx.domain2_label}: Risk of bias"),
    )
    assert row[rob2] == "NA*"
    # 3. The in-scope section is not touched.
    assert row[rob1] == "Low"
    # 4. The review workbook blanks an out-of-scope recorded value.
    review = list(wb["Articles"].iter_rows(values_only=True))
    assert review[1][rob2 + 2] is None and review[1][rob1 + 2] == "Low"

    await db_session.rollback()
