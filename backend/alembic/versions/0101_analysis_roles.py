"""Analysis mapping: nullable ``analysis_role`` and ``measure`` on ``extraction_fields``.

A manager may tag a field with the role it plays in an analysis dataset (estimate,
lower, upper, se, n, events, cohort, model, timepoint, outcome, none) and a free-text
measure label. Both are optional; no row is touched and nothing is backfilled, so every
existing field and every stored template version stays exactly as it was (the snapshot
builder emits the keys only when set).

Two CHECKs, both NULL-permissive so every existing row is valid. Short names: the ``ck``
naming convention expands them to ``ck_extraction_fields_analysis_role_enum`` and
``ck_extraction_fields_measure_len``. The role list is a literal copy of
``app.schemas.analysis_roles.ANALYSIS_ROLES`` (a migration must stay self-contained);
``tests/unit/test_analysis_role_parity.py`` pins the two together.

No new table, so no RLS block: the ``extraction_fields`` policies stay untouched.

Downgrade drops the constraints, then the columns: mappings recorded under this revision
are lost; values and templates are unaffected.

Revision ID: 0101_analysis_roles
Revises: 0100_related_publications
"""

import sqlalchemy as sa

from alembic import op

revision = "0101_analysis_roles"
down_revision = "0100_related_publications"
branch_labels = None
depends_on = None

_ROLES = (
    "estimate",
    "lower",
    "upper",
    "se",
    "n",
    "events",
    "cohort",
    "model",
    "timepoint",
    "outcome",
    "none",
)


def upgrade() -> None:
    op.add_column(
        "extraction_fields", sa.Column("analysis_role", sa.Text(), nullable=True), schema="public"
    )
    op.add_column(
        "extraction_fields", sa.Column("measure", sa.Text(), nullable=True), schema="public"
    )
    roles = ", ".join(f"'{role}'" for role in _ROLES)
    op.create_check_constraint(
        "analysis_role_enum",
        "extraction_fields",
        f"analysis_role IS NULL OR analysis_role IN ({roles})",
        schema="public",
    )
    op.create_check_constraint(
        "measure_len",
        "extraction_fields",
        "measure IS NULL OR char_length(measure) BETWEEN 1 AND 80",
        schema="public",
    )


def downgrade() -> None:
    op.drop_constraint("measure_len", "extraction_fields", type_="check", schema="public")
    op.drop_constraint("analysis_role_enum", "extraction_fields", type_="check", schema="public")
    op.drop_column("extraction_fields", "measure", schema="public")
    op.drop_column("extraction_fields", "analysis_role", schema="public")
