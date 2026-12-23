"""Create ``protocol_drafts`` (AI drafts of a protocol) and ``protocol_draft_uses`` (their count).

The row keeps the text the person sent, the engine and prompt it ran with and what came
of it (constitution IX). A project has at most one unfinished draft
(``uq_protocol_drafts_one_open``), and one draft per request of its author
(``uq_protocol_drafts_request``).

``deployment_key`` says whether the run may use the key the deployment keeps for drafts;
it is false unless the start says so.

``protocol_draft_uses`` has one row per draft started on that key, for the limit per
person. It names no project and its draft id is no foreign key, so deleting a project or
a draft gives nothing back. It holds no text.

Both are backend-only tables with the 0079 posture: RLS enabled, a single ``deny_all`` policy and
every privilege revoked from ``authenticated`` / ``anon``. The text is private to its
author, and only the API decides who reads it.

``ai_usage_ledger.pass_kind`` accepts ``draft``: the CHECK is dropped and re-added
``NOT VALID`` then validated, as in 0099. The migration is one transaction, so its locks
last until it commits. The ledger is closed to reads and writes, scan included; count its
rows before a deploy. ``projects`` and ``profiles`` can be read but not written: the new
foreign keys lock them (SHARE ROW EXCLUSIVE). A lock it cannot get in 10 seconds fails the
upgrade and leaves 0105 as it was.
The downgrade deletes the ``draft`` ledger rows BEFORE narrowing the CHECK, then drops
both tables.

Revision ID: 0106_protocol_drafts
Revises: 0105_protocol_versions
Create Date: 2026-12-22
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0106_protocol_drafts"
down_revision = "0105_protocol_versions"
branch_labels = None
depends_on = None

_PASS_WIDE = "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen', 'draft')"
_PASS_NARROW = "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen')"


def _pass_kind(expression: str) -> None:
    # Raw DDL names the full constraint (``ck_<table>_<name>``). NOT VALID then VALIDATE
    # shortens no lock here: the DROP's ACCESS EXCLUSIVE lock lasts to the commit.
    op.execute("ALTER TABLE public.ai_usage_ledger DROP CONSTRAINT ck_ai_usage_ledger_pass_kind")
    op.execute(
        "ALTER TABLE public.ai_usage_ledger ADD CONSTRAINT ck_ai_usage_ledger_pass_kind "
        f"CHECK ({expression}) NOT VALID"
    )
    op.execute(
        "ALTER TABLE public.ai_usage_ledger VALIDATE CONSTRAINT ck_ai_usage_ledger_pass_kind"
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it. For the
    # rest of the upgrade's one transaction, which rolls back whole.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "protocol_drafts",
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.projects.id", ondelete="CASCADE", name="protocol_drafts_project_id_fkey"
            ),
            nullable=False,
        ),
        sa.Column(
            "created_by",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.profiles.id", ondelete="RESTRICT", name="protocol_drafts_created_by_fkey"
            ),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.Column("request_id", PG_UUID(as_uuid=True), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("input_text", sa.Text(), nullable=False),
        sa.Column("engine", JSONB(), nullable=False),
        sa.Column("prompt", JSONB(), nullable=False),
        sa.Column("deployment_key", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("seen_version", sa.Integer(), nullable=False),
        sa.Column("deadline", sa.DateTime(timezone=True), nullable=False),
        sa.Column("claimed_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("outcome", sa.Text()),
        sa.Column("error_code", sa.Text()),
        sa.Column("filled", ARRAY(sa.Text()), nullable=False, server_default=sa.text("'{}'")),
        sa.Column("result", JSONB()),
        sa.Column("generation_snapshot", JSONB()),
        # SHORT names: the "ck" naming convention expands them to ck_protocol_drafts_<name>.
        sa.CheckConstraint("source IN ('idea', 'protocol')", name="source"),
        sa.CheckConstraint("char_length(input_text) BETWEEN 1 AND 60000", name="input_len"),
        sa.CheckConstraint("outcome IN ('done', 'nothing', 'failed')", name="outcome"),
        sa.CheckConstraint("(finished_at IS NULL) = (outcome IS NULL)", name="finished_shape"),
        sa.CheckConstraint(
            "(outcome IS NOT DISTINCT FROM 'failed') = (error_code IS NOT NULL)",
            name="error_shape",
        ),
        sa.CheckConstraint(
            "outcome IS NULL OR outcome = 'failed' "
            "OR (result IS NOT NULL AND generation_snapshot IS NOT NULL)",
            name="trace_shape",
        ),
        schema="public",
    )
    op.create_index(
        "uq_protocol_drafts_one_open",
        "protocol_drafts",
        ["project_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("finished_at IS NULL"),
    )
    op.create_index(
        "uq_protocol_drafts_request",
        "protocol_drafts",
        ["project_id", "created_by", "request_id"],
        unique=True,
        schema="public",
    )
    op.create_index(
        "ix_protocol_drafts_project_created",
        "protocol_drafts",
        ["project_id", "created_at"],
        schema="public",
    )
    op.create_index(
        "ix_protocol_drafts_created_by", "protocol_drafts", ["created_by"], schema="public"
    )
    op.create_table(
        "protocol_draft_uses",
        # The draft's id, on purpose no foreign key: the use outlives the draft.
        sa.Column("draft_id", PG_UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.profiles.id", ondelete="CASCADE", name="protocol_draft_uses_user_id_fkey"
            ),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        schema="public",
    )
    op.create_index(
        "ix_protocol_draft_uses_user_created",
        "protocol_draft_uses",
        ["user_id", "created_at"],
        schema="public",
    )
    for table in ("protocol_drafts", "protocol_draft_uses"):
        op.execute(f'ALTER TABLE "public"."{table}" ENABLE ROW LEVEL SECURITY;')
        op.execute(f'CREATE POLICY "deny_all" ON "public"."{table}" FOR ALL USING (false);')
        op.execute(f'REVOKE ALL ON "public"."{table}" FROM "authenticated", "anon";')
    _pass_kind(_PASS_WIDE)


def downgrade() -> None:
    op.execute("DELETE FROM public.ai_usage_ledger WHERE pass_kind = 'draft'")
    _pass_kind(_PASS_NARROW)
    op.drop_table("protocol_draft_uses", schema="public")
    op.drop_table("protocol_drafts", schema="public")
