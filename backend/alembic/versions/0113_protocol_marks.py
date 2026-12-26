"""Create the insert-only ``protocol_marks`` table.

One row per step: a protocol version marked ``final``, an ``amendment`` to it, or the mark
``withdrawn``. ``number`` counts every mark of the project, so a client can name the last
one it saw. ``screening_begun`` and ``open_fields`` are stored, not derived: deleting a
record deletes its answers, and a mark must keep saying what was true when it was made.

Insert-only is enforced by a trigger of its own, shaped as the one of
``protocol_versions`` (0105): every UPDATE and DELETE is refused for every role, except
the cascade of a project delete. ``author_id`` is ``ON DELETE RESTRICT``, since
``SET NULL`` would be an UPDATE.

Backend-only table with the 0079 posture: RLS enabled, a single ``deny_all`` policy and
every privilege revoked from ``authenticated`` / ``anon``.

Revision ID: 0113_protocol_marks
Revises: 0112_search_strategies
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0113_protocol_marks"
down_revision = "0112_search_strategies"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "protocol_marks",
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.projects.id", ondelete="CASCADE", name="protocol_marks_project_id_fkey"
            ),
            nullable=False,
        ),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column(
            "author_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.profiles.id", ondelete="RESTRICT", name="protocol_marks_author_id_fkey"
            ),
            nullable=False,
        ),
        sa.Column("screening_begun", sa.Boolean(), nullable=False),
        sa.Column("open_fields", ARRAY(sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("clock_timestamp()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "version"],
            ["public.protocol_versions.project_id", "public.protocol_versions.number"],
            ondelete="CASCADE",
            name="protocol_marks_version_fkey",
        ),
        sa.UniqueConstraint("project_id", "number", name="uq_protocol_marks_project_number"),
        # SHORT names: the "ck" naming convention expands them to ck_protocol_marks_<name>.
        sa.CheckConstraint("kind IN ('final', 'amendment', 'withdrawn')", name="kind"),
        sa.CheckConstraint("number >= 1", name="number_positive"),
        sa.CheckConstraint("number <> 1 OR kind = 'final'", name="first_final"),
        sa.CheckConstraint("reason IS NULL OR kind = 'amendment'", name="reason_kind"),
        sa.CheckConstraint("char_length(reason) BETWEEN 1 AND 2000", name="reason_len"),
        sa.CheckConstraint(
            "kind <> 'withdrawn' OR (cardinality(open_fields) = 0 AND NOT screening_begun)",
            name="withdrawn_shape",
        ),
        schema="public",
    )
    op.create_index("ix_protocol_marks_author_id", "protocol_marks", ["author_id"], schema="public")
    op.execute('ALTER TABLE "public"."protocol_marks" ENABLE ROW LEVEL SECURITY;')
    op.execute('CREATE POLICY "deny_all" ON "public"."protocol_marks" FOR ALL USING (false);')
    op.execute('REVOKE ALL ON "public"."protocol_marks" FROM "authenticated", "anon";')
    op.execute(
        """
        CREATE FUNCTION public.refuse_protocol_mark_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          -- A project delete removes the parent first, then cascades here (0043).
          IF TG_OP = 'DELETE' AND NOT EXISTS (
               SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION 'protocol_marks is insert-only' USING ERRCODE = '42501';
        END $$;
        """
    )
    op.execute("REVOKE EXECUTE ON FUNCTION public.refuse_protocol_mark_change() FROM PUBLIC;")
    op.execute("REVOKE EXECUTE ON FUNCTION public.refuse_protocol_mark_change() FROM anon;")
    op.execute(
        "REVOKE EXECUTE ON FUNCTION public.refuse_protocol_mark_change() FROM authenticated;"
    )
    op.execute(
        "CREATE TRIGGER refuse_protocol_mark_change BEFORE UPDATE OR DELETE "
        "ON public.protocol_marks FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_protocol_mark_change();"
    )


def downgrade() -> None:
    """Loses the marks: the table and its function are dropped. A draft that failed with
    ``PROTOCOL_FINAL`` reads ``STOPPED``, since the previous image does not know the code.
    The protocol versions stay.

    To roll back: stop web and worker, run this one step with the new image, then start the
    previous one. Nothing may still write a draft or a mark while it runs."""
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(
        "UPDATE public.protocol_drafts SET error_code = 'STOPPED' "
        "WHERE error_code = 'PROTOCOL_FINAL'"
    )
    op.drop_table("protocol_marks", schema="public")
    op.execute("DROP FUNCTION IF EXISTS public.refuse_protocol_mark_change();")
