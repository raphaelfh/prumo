"""AI pre-screening: runs, suggestions and the per-decision visibility flag.

``screening_ai_runs`` (mutable only through ``cancelled_at``) and the INSERT-only
``screening_ai_suggestions`` (``refuse_append_only_change`` trigger, ``shape``
CHECK in both directions, ``UNIQUE (run_id, assignment_id)``; an ``ok`` row
carries its ``generation_snapshot``, constitution §IX). Both are backend-only:
RLS enabled, a ``deny_all`` policy and every privilege revoked from ``anon`` and
``authenticated`` (the 0094 posture). A member-read policy is deliberately NOT
created: it would let a reviewer read the AI's verdict on a record they have not
decided, defeating the hidden-AI protocol; only the API decides who sees one.

``screening_decisions`` and ``screening_arbitrations`` gain ``ai_suggestion_id``
(nullable FK, NO ACTION so an assignment delete cascades both in one statement)
and ``ai_visible_at_decision`` (``NOT NULL DEFAULT false``, metadata-only on
PG >= 11), tied by the ``ai_flag`` CHECK. Existing rows keep ``false`` / NULL.
``ai_usage_ledger.pass_kind`` accepts ``screen``: the CHECK is dropped and
re-added ``NOT VALID`` then validated (short lock), no row is written.

Downgrade deletes the ``ai_usage_ledger`` rows with ``pass_kind = 'screen'``
BEFORE narrowing the CHECK, drops the columns, then both tables (their policy,
trigger and indexes go with them). The append-only trigger lets the owner
delete, which is the migration role.

Revision ID: 0099_screening_ai
Revises: 0098_external_selections
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0099_screening_ai"
down_revision = "0098_external_selections"
branch_labels = None
depends_on = None

_TABLES = ("screening_ai_runs", "screening_ai_suggestions")
_FLAGGED = ("screening_decisions", "screening_arbitrations")
_PASS_WIDE = "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen')"
_PASS_NARROW = "pass_kind IN ('extract', 'identify', 'verify', 'entailment')"
# Verbatim copy of ``app.models.screening_ai._SHAPE``: a migration never imports app code.
_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL "
    "AND generation_snapshot IS NOT NULL) "
    "OR (outcome = 'failed' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NOT NULL) "
    "OR (outcome = 'no_abstract' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NULL "
    "AND input_text IS NULL AND generation_snapshot IS NULL)"
)


def _pass_kind(expression: str) -> None:
    # Raw DDL names the full constraint (``ck_<table>_<name>``). NOT VALID then VALIDATE
    # keeps the ACCESS EXCLUSIVE lock to the swap: the scan runs under a weaker lock.
    op.execute("ALTER TABLE public.ai_usage_ledger DROP CONSTRAINT ck_ai_usage_ledger_pass_kind")
    op.execute(
        "ALTER TABLE public.ai_usage_ledger ADD CONSTRAINT ck_ai_usage_ledger_pass_kind "
        f"CHECK ({expression}) NOT VALID"
    )
    op.execute(
        "ALTER TABLE public.ai_usage_ledger VALIDATE CONSTRAINT ck_ai_usage_ledger_pass_kind"
    )


def upgrade() -> None:
    op.create_table(
        "screening_ai_runs",
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "project_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey("public.projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_by",
            PG_UUID(as_uuid=True),
            sa.ForeignKey("public.profiles.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("cancelled_at", sa.DateTime(timezone=True)),
        sa.Column("engine", JSONB, nullable=False),
        sa.Column("prompt", JSONB, nullable=False),
        sa.Column("assignment_ids", ARRAY(PG_UUID(as_uuid=True)), nullable=False),
        sa.CheckConstraint("cardinality(assignment_ids) > 0", name="ids_nonempty"),
        schema="public",
    )
    op.create_index(
        "ix_screening_ai_runs_project_created",
        "screening_ai_runs",
        ["project_id", "created_at"],
        schema="public",
    )
    op.create_index(
        "ix_screening_ai_runs_created_by", "screening_ai_runs", ["created_by"], schema="public"
    )
    op.create_table(
        "screening_ai_suggestions",
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "run_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey("public.screening_ai_runs.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "assignment_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("suggestion", sa.Text()),
        sa.Column("criteria", JSONB),
        sa.Column("confidence", sa.Float()),
        sa.Column("reason", sa.Text()),
        sa.Column("error_code", sa.Text()),
        sa.Column("input_text", sa.Text()),
        sa.Column("request_id", sa.Text()),
        sa.Column("generation_snapshot", JSONB),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.CheckConstraint("outcome IN ('ok', 'failed', 'no_abstract')", name="outcome"),
        sa.CheckConstraint(
            "suggestion IS NULL OR suggestion IN ('include', 'exclude', 'maybe')",
            name="suggestion_value",
        ),
        sa.CheckConstraint(
            "confidence IS NULL OR confidence BETWEEN 0 AND 1", name="confidence_range"
        ),
        sa.CheckConstraint(_SHAPE, name="shape"),
        sa.UniqueConstraint(
            "run_id", "assignment_id", name="uq_screening_ai_suggestions_run_assignment"
        ),
        schema="public",
    )
    op.execute(
        "CREATE INDEX ix_screening_ai_suggestions_current ON public.screening_ai_suggestions "
        "(assignment_id, created_at DESC, id DESC)"
    )
    for table in _TABLES:
        op.execute(f'ALTER TABLE "public"."{table}" ENABLE ROW LEVEL SECURITY;')
        op.execute(f'CREATE POLICY "deny_all" ON "public"."{table}" FOR ALL USING (false);')
        op.execute(f'REVOKE ALL ON "public"."{table}" FROM "authenticated", "anon";')
    op.execute(
        "CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE ON "
        "public.screening_ai_suggestions FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_append_only_change();"
    )
    for table in _FLAGGED:
        op.add_column(
            table,
            sa.Column("ai_suggestion_id", PG_UUID(as_uuid=True), nullable=True),
            schema="public",
        )
        op.add_column(
            table,
            sa.Column(
                "ai_visible_at_decision", sa.Boolean(), nullable=False, server_default=sa.false()
            ),
            schema="public",
        )
        op.create_foreign_key(
            f"fk_{table}_ai_suggestion_id",
            table,
            "screening_ai_suggestions",
            ["ai_suggestion_id"],
            ["id"],
            source_schema="public",
            referent_schema="public",
        )
        op.create_check_constraint(
            "ai_flag",
            table,
            "ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)",
            schema="public",
        )
        op.create_index(
            f"ix_{table}_ai_suggestion",
            table,
            ["ai_suggestion_id"],
            schema="public",
            postgresql_where=sa.text("ai_suggestion_id IS NOT NULL"),
        )
    _pass_kind(_PASS_WIDE)


def downgrade() -> None:
    op.execute("DELETE FROM public.ai_usage_ledger WHERE pass_kind = 'screen'")
    _pass_kind(_PASS_NARROW)
    for table in reversed(_FLAGGED):
        op.drop_index(f"ix_{table}_ai_suggestion", table_name=table, schema="public")
        op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT ck_{table}_ai_flag")
        op.drop_constraint(
            f"fk_{table}_ai_suggestion_id", table, schema="public", type_="foreignkey"
        )
        op.drop_column(table, "ai_visible_at_decision", schema="public")
        op.drop_column(table, "ai_suggestion_id", schema="public")
    op.drop_table("screening_ai_suggestions", schema="public")
    op.drop_table("screening_ai_runs", schema="public")
