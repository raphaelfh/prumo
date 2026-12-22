"""Create the insert-only ``protocol_versions`` table.

One row per saved state of a project's protocol: who changed it, how, and the full state
after. The snapshot holds the whole protocol (every protocol column of the project, funding
and the rest of the page included, plus the "send to AI" switch), not only the counted part.

Insert-only is enforced by a trigger of its own, not by ``refuse_append_only_change``
(0081): that function exempts the table's owner, which is the role the backend connects
as, so it could not stop the backend from rewriting history. This one refuses every
UPDATE and DELETE for every role. The one exception is the cascade of a project delete
(0043): Postgres removes the parent row first and then cascades into this table, so a
DELETE whose project is already gone is let through. A manual DELETE of a version of a
live project is refused.

``author_id`` is ``ON DELETE RESTRICT``: ``SET NULL`` would be an UPDATE, which the
trigger refuses, so a profile that authored a version cannot be deleted. Everything
else about the writer (agent connection id and name) is a plain copy, no FK, so a
deleted connection leaves the history intact.

Backend-only table with the 0079 posture: RLS enabled, a single ``deny_all`` policy and
every privilege revoked from ``authenticated`` / ``anon``. The trigger function is not
callable by the client roles either.

Revision ID: 0105_protocol_versions
Revises: 0104_article_write_reviewer_rls
Create Date: 2026-12-22
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0105_protocol_versions"
down_revision = "0104_article_write_reviewer_rls"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "protocol_versions",
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.projects.id",
                ondelete="CASCADE",
                name="protocol_versions_project_id_fkey",
            ),
            nullable=False,
        ),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("origin", sa.Text(), nullable=False),
        sa.Column(
            "author_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.profiles.id",
                ondelete="RESTRICT",
                name="protocol_versions_author_id_fkey",
            ),
            nullable=True,
        ),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("agent_connection_id", PG_UUID(as_uuid=True), nullable=True),
        sa.Column("agent_name", sa.Text(), nullable=True),
        sa.Column("restored_from", sa.Integer(), nullable=True),
        sa.Column("protocol_revision", sa.Integer(), nullable=False),
        sa.Column("snapshot", JSONB(), nullable=False),
        sa.Column("changed_fields", ARRAY(sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("clock_timestamp()"),
            nullable=False,
        ),
        sa.UniqueConstraint("project_id", "number", name="uq_protocol_versions_project_number"),
        # SHORT names: the "ck" naming convention expands them to ck_protocol_versions_<name>.
        sa.CheckConstraint("number >= 1", name="number_positive"),
        sa.CheckConstraint(
            "origin IN ('edit', 'ai_draft', 'agent', 'restore', 'baseline', 'external')",
            name="origin",
        ),
        sa.CheckConstraint("char_length(note) BETWEEN 1 AND 500", name="note_len"),
        sa.CheckConstraint("(origin = 'baseline') = (number = 1)", name="baseline_first"),
        sa.CheckConstraint(
            "(origin IN ('baseline', 'external')) = (author_id IS NULL)", name="author_shape"
        ),
        sa.CheckConstraint(
            "((origin = 'agent') = (agent_connection_id IS NOT NULL)) "
            "AND (agent_name IS NULL OR origin = 'agent')",
            name="agent_shape",
        ),
        sa.CheckConstraint(
            "((origin = 'restore') = (restored_from IS NOT NULL)) "
            "AND (restored_from IS NULL OR restored_from < number)",
            name="restored_shape",
        ),
        schema="public",
    )
    op.create_index(
        "ix_protocol_versions_author_id", "protocol_versions", ["author_id"], schema="public"
    )
    op.execute('ALTER TABLE "public"."protocol_versions" ENABLE ROW LEVEL SECURITY;')
    op.execute('CREATE POLICY "deny_all" ON "public"."protocol_versions" FOR ALL USING (false);')
    op.execute('REVOKE ALL ON "public"."protocol_versions" FROM "authenticated", "anon";')
    op.execute(
        """
        CREATE FUNCTION public.refuse_protocol_version_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          -- A project delete removes the parent first, then cascades here (0043).
          IF TG_OP = 'DELETE' AND NOT EXISTS (
               SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION 'protocol_versions is insert-only' USING ERRCODE = '42501';
        END $$;
        """
    )
    op.execute("REVOKE EXECUTE ON FUNCTION public.refuse_protocol_version_change() FROM PUBLIC;")
    op.execute("REVOKE EXECUTE ON FUNCTION public.refuse_protocol_version_change() FROM anon;")
    op.execute(
        "REVOKE EXECUTE ON FUNCTION public.refuse_protocol_version_change() FROM authenticated;"
    )
    op.execute(
        "CREATE TRIGGER refuse_protocol_version_change BEFORE UPDATE OR DELETE "
        "ON public.protocol_versions FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_protocol_version_change();"
    )


def downgrade() -> None:
    op.drop_table("protocol_versions", schema="public")
    op.execute("DROP FUNCTION IF EXISTS public.refuse_protocol_version_change();")
