"""Create ``studies``, ``study_reports`` and ``study_overlap_flags``: related publications.

A manager groups several reports of one study (an abstract and its paper, a protocol and
its results). The tables hold only what the manager decided; whether a report is
included, and how many studies the included reports make, is derived on read.

``study_reports`` is the append-only membership history: a reversal stamps
``removed_at``/``removed_by`` (CHECK: both or neither) and a re-link inserts a new row.
Two partial unique indexes make the database refuse a second LIVE link for one article
and a second LIVE primary report in one study; the composite FK ``(study_id, project_id)``
keeps a link in the study's own project. ``study_overlap_flags`` stores one row per
unordered pair (``article_a < article_b``) and never feeds a count.

RLS enabled in this migration: ONE member ``SELECT`` policy per table over
``public.is_project_member`` (links and flags are not blind: every member reads them), no
INSERT/UPDATE/DELETE policy, and every client write privilege revoked (``anon`` loses
everything), so writes go through the API only. ``created_by``/``removed_by``/``decided_by``
are ``RESTRICT`` as ``article_duplicate_verdicts.decided_by``; ``project_id``, ``study_id``
and ``article_*`` cascade.

Additive; writes no rows. Downgrade drops the three tables: links and flags recorded under
this revision are lost.

Revision ID: 0100_related_publications
Revises: 0099_screening_ai
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0100_related_publications"
down_revision = "0099_screening_ai"
branch_labels = None
depends_on = None

_TABLES = ("studies", "study_reports", "study_overlap_flags")


def _link(
    table: str, column: str, target: str, ondelete: str, *, nullable: bool = False
) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=nullable,
    )


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _created_at() -> sa.Column:
    return sa.Column(
        "created_at",
        sa.DateTime(timezone=True),
        server_default=sa.text("clock_timestamp()"),
        nullable=False,
    )


def upgrade() -> None:
    op.create_table(
        "studies",
        _id(),
        _link("studies", "project_id", "projects", "CASCADE"),
        sa.Column("label", sa.Text(), nullable=False),
        _link("studies", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("char_length(btrim(label)) BETWEEN 1 AND 200", name="label_len"),
        sa.UniqueConstraint("id", "project_id", name="uq_studies_id_project"),
        schema="public",
    )
    op.create_index("ix_studies_project_id", "studies", ["project_id"], schema="public")
    op.create_index("ix_studies_created_by", "studies", ["created_by"], schema="public")

    op.create_table(
        "study_reports",
        _id(),
        _link("study_reports", "project_id", "projects", "CASCADE"),
        sa.Column("study_id", PG_UUID(as_uuid=True), nullable=False),
        _link("study_reports", "article_id", "articles", "CASCADE"),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("justification", sa.Text(), nullable=False),
        _link("study_reports", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        _link("study_reports", "removed_by", "profiles", "RESTRICT", nullable=True),
        sa.ForeignKeyConstraint(
            ["study_id", "project_id"],
            ["public.studies.id", "public.studies.project_id"],
            ondelete="CASCADE",
            name="study_reports_study_id_fkey",
        ),
        sa.CheckConstraint("role IN ('primary', 'secondary')", name="role"),
        sa.CheckConstraint(
            "char_length(btrim(justification)) BETWEEN 1 AND 2000", name="justification_len"
        ),
        sa.CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        schema="public",
    )
    op.create_index(
        "uq_study_reports_live_article",
        "study_reports",
        ["project_id", "article_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("removed_at IS NULL"),
    )
    op.create_index(
        "uq_study_reports_live_primary",
        "study_reports",
        ["study_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("role = 'primary' AND removed_at IS NULL"),
    )
    for column in ("project_id", "study_id", "article_id", "created_by"):
        op.create_index(f"ix_study_reports_{column}", "study_reports", [column], schema="public")
    op.create_index(
        "ix_study_reports_removed_by",
        "study_reports",
        ["removed_by"],
        schema="public",
        postgresql_where=sa.text("removed_by IS NOT NULL"),
    )

    op.create_table(
        "study_overlap_flags",
        _id(),
        _link("study_overlap_flags", "project_id", "projects", "CASCADE"),
        _link("study_overlap_flags", "article_a", "articles", "CASCADE"),
        _link("study_overlap_flags", "article_b", "articles", "CASCADE"),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="open"),
        _link("study_overlap_flags", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        _link("study_overlap_flags", "decided_by", "profiles", "RESTRICT", nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("article_a < article_b", name="pair_order"),
        sa.CheckConstraint("char_length(btrim(reason)) BETWEEN 1 AND 1000", name="reason_len"),
        sa.CheckConstraint("status IN ('open', 'dismissed', 'confirmed')", name="status"),
        sa.CheckConstraint("(decided_at IS NULL) = (decided_by IS NULL)", name="decided_pair"),
        sa.CheckConstraint(
            "(status = 'open') = (decided_by IS NULL)", name="decided_matches_status"
        ),
        sa.UniqueConstraint(
            "project_id", "article_a", "article_b", name="uq_study_overlap_flags_pair"
        ),
        schema="public",
    )
    for column in ("article_a", "article_b", "created_by"):
        op.create_index(
            f"ix_study_overlap_flags_{column}", "study_overlap_flags", [column], schema="public"
        )
    op.create_index(
        "ix_study_overlap_flags_decided_by",
        "study_overlap_flags",
        ["decided_by"],
        schema="public",
        postgresql_where=sa.text("decided_by IS NOT NULL"),
    )

    for table in _TABLES:
        op.execute(f'ALTER TABLE "public"."{table}" ENABLE ROW LEVEL SECURITY;')
        op.execute(
            f'CREATE POLICY "{table}_select" ON "public"."{table}" FOR SELECT '
            'USING ("public"."is_project_member"("project_id", (SELECT "auth"."uid"())));'
        )
        op.execute(f'REVOKE ALL ON "public"."{table}" FROM "anon";')
        op.execute(
            f'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "public"."{table}" '
            'FROM "authenticated";'
        )


def downgrade() -> None:
    op.drop_table("study_overlap_flags", schema="public")
    op.drop_table("study_reports", schema="public")
    op.drop_table("studies", schema="public")
