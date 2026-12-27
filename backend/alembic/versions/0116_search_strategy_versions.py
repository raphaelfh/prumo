"""Create the insert-only ``search_strategy_versions`` table.

One row per strategy saved to the protocol: the document as it was, and the query it
printed then. ``strategy_version`` is the ``search_strategies.row_version`` it was taken
from.

Insert-only is enforced by a trigger of its own, shaped as the one of ``protocol_marks``
(0113): every UPDATE and DELETE is refused for every role, except the cascade of a
project delete. ``created_by`` is ``ON DELETE RESTRICT``, since ``SET NULL`` would be an
UPDATE.

Backend-only table with the 0079 posture: RLS enabled, a single ``deny_all`` policy and
every privilege revoked from ``authenticated`` / ``anon``.

Revision ID: 0116_search_strategy_versions
Revises: 0115_search_suggestions
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0116_search_strategy_versions"
down_revision = "0115_search_suggestions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "search_strategy_versions",
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.projects.id",
                ondelete="CASCADE",
                name="search_strategy_versions_project_id_fkey",
            ),
            nullable=False,
        ),
        sa.Column("strategy_version", sa.BigInteger(), nullable=False),
        sa.Column("document", JSONB(), nullable=False),
        sa.Column("query_text", sa.Text(), nullable=False),
        sa.Column(
            "created_by",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.profiles.id",
                ondelete="RESTRICT",
                name="search_strategy_versions_created_by_fkey",
            ),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("clock_timestamp()"),
            nullable=False,
        ),
        # SHORT names: the "ck" naming convention expands them to
        # ck_search_strategy_versions_<name>.
        sa.CheckConstraint("strategy_version >= 1", name="strategy_version"),
        sa.CheckConstraint("jsonb_typeof(document) = 'object'", name="document"),
        sa.CheckConstraint(r"query_text ~ '\S'", name="query_text"),
        schema="public",
    )
    op.create_index(
        "ix_search_strategy_versions_project_created",
        "search_strategy_versions",
        ["project_id", "created_at"],
        schema="public",
    )
    op.create_index(
        "ix_search_strategy_versions_created_by",
        "search_strategy_versions",
        ["created_by"],
        schema="public",
    )
    op.execute('ALTER TABLE "public"."search_strategy_versions" ENABLE ROW LEVEL SECURITY;')
    op.execute(
        'CREATE POLICY "deny_all" ON "public"."search_strategy_versions" FOR ALL USING (false);'
    )
    op.execute('REVOKE ALL ON "public"."search_strategy_versions" FROM "authenticated", "anon";')
    op.execute(
        """
        CREATE FUNCTION public.refuse_search_strategy_version_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          -- A project delete removes the parent first, then cascades here (0043).
          IF TG_OP = 'DELETE' AND NOT EXISTS (
               SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION 'search_strategy_versions is insert-only' USING ERRCODE = '42501';
        END $$;
        """
    )
    for role in ("PUBLIC", "anon", "authenticated"):
        op.execute(
            f"REVOKE EXECUTE ON FUNCTION public.refuse_search_strategy_version_change() "
            f"FROM {role};"
        )
    op.execute(
        "CREATE TRIGGER refuse_search_strategy_version_change BEFORE UPDATE OR DELETE "
        "ON public.search_strategy_versions FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_search_strategy_version_change();"
    )


def downgrade() -> None:
    """Loses the frozen strategies: the table and its function are dropped. The protocol
    keeps the query text it was given."""
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.drop_table("search_strategy_versions", schema="public")
    op.execute("DROP FUNCTION IF EXISTS public.refuse_search_strategy_version_change();")
