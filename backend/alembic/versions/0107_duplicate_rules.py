"""Let a rule author a duplicate verdict; store waiting pairs and checks.

``article_duplicate_verdicts`` rows have one author: a person (``decided_by``) or a matching
rule (``rule``, ``rule_version``, ``score``). A rule only ever writes ``duplicate``.

``article_duplicate_pairs`` holds the possible copies that wait for a person, one row per
unordered pair. ``article_duplicate_checks`` holds one row per project: the state of its
latest duplicate check. Both are backend-only tables with the 0079 posture: RLS enabled, a
single ``deny_all`` policy and every privilege revoked from ``authenticated`` / ``anon``.

No row is changed by the upgrade. It runs in one transaction; a lock it cannot get in 10
seconds fails it and leaves 0106 as it was.

The downgrade DELETES every verdict a rule wrote, so the records a rule removed come back,
and drops the waiting pairs and the checks. No person's verdict is touched.

Revision ID: 0107_duplicate_rules
Revises: 0106_protocol_drafts
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0107_duplicate_rules"
down_revision = "0106_protocol_drafts"
branch_labels = None
depends_on = None

_VERDICTS = "article_duplicate_verdicts"
_PAIRS = "article_duplicate_pairs"
_CHECKS = "article_duplicate_checks"


def _link(table: str, column: str, target: str, **kwargs: bool) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete="CASCADE", name=f"{table}_{column}_fkey"),
        nullable=False,
        **kwargs,
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")

    op.alter_column(_VERDICTS, "decided_by", nullable=True, schema="public")
    op.add_column(_VERDICTS, sa.Column("rule", sa.Text()), schema="public")
    op.add_column(_VERDICTS, sa.Column("rule_version", sa.Integer()), schema="public")
    op.add_column(_VERDICTS, sa.Column("score", sa.Double()), schema="public")
    # SHORT names: the "ck" naming convention expands them to ck_<table>_<name>.
    for name, condition in (
        ("one_author", "num_nonnulls(decided_by, rule) = 1"),
        (
            "rule_shape",
            "rule IS NULL OR (verdict = 'duplicate' AND rule_version IS NOT NULL "
            "AND score IS NOT NULL)",
        ),
        ("rule_value", "rule IN ('pmid', 'doi_title', 'title')"),
    ):
        op.create_check_constraint(name, _VERDICTS, condition, schema="public")

    op.create_table(
        _PAIRS,
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True),
        _link(_PAIRS, "project_id", "projects"),
        _link(_PAIRS, "article_id", "articles"),
        _link(_PAIRS, "kept_article_id", "articles"),
        sa.Column("certain", sa.Boolean(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("score", sa.Double(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.CheckConstraint(
            "label IN ('pmid', 'doi_title', 'title', 'doi_only', 'similar_title')", name="label"
        ),
        sa.CheckConstraint("article_id <> kept_article_id", name="not_self"),
        schema="public",
    )
    op.create_index(
        "uq_article_duplicate_pairs_pair",
        _PAIRS,
        [
            "project_id",
            sa.text("least(article_id, kept_article_id)"),
            sa.text("greatest(article_id, kept_article_id)"),
        ],
        unique=True,
        schema="public",
    )
    for column in ("article_id", "kept_article_id"):
        op.create_index(f"ix_{_PAIRS}_{column}", _PAIRS, [column], schema="public")

    op.create_table(
        _CHECKS,
        _link(_CHECKS, "project_id", "projects", primary_key=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("rule_version", sa.Integer()),
        sa.CheckConstraint("status IN ('pending', 'running', 'done', 'failed')", name="status"),
        schema="public",
    )

    for table in (_PAIRS, _CHECKS):
        op.execute(f'ALTER TABLE "public"."{table}" ENABLE ROW LEVEL SECURITY;')
        op.execute(f'CREATE POLICY "deny_all" ON "public"."{table}" FOR ALL USING (false);')
        op.execute(f'REVOKE ALL ON "public"."{table}" FROM "authenticated", "anon";')


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(f"DELETE FROM public.{_VERDICTS} WHERE rule IS NOT NULL")
    op.drop_table(_CHECKS, schema="public")
    op.drop_table(_PAIRS, schema="public")
    # Raw DDL names the full constraint (``ck_<table>_<name>``).
    for name in ("one_author", "rule_shape", "rule_value"):
        op.execute(f"ALTER TABLE public.{_VERDICTS} DROP CONSTRAINT ck_{_VERDICTS}_{name}")
    for column in ("rule", "rule_version", "score"):
        op.drop_column(_VERDICTS, column, schema="public")
    op.alter_column(_VERDICTS, "decided_by", nullable=False, schema="public")
