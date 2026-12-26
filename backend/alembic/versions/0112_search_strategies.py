"""Create ``search_strategies`` and keep the RIS file name and hash only in their columns.

A project has one strategy. ``search_strategies`` has one member ``SELECT`` policy over
``public.is_project_member``; every client write privilege is revoked (``anon`` loses
everything), so writes go through the API.

The file name and hash leave ``failure_summary``: a column that is still empty takes the
JSON value first, and a column that has one keeps it. The web container upgrades while the
old one serves. A web with the search log (0109) writes the columns and reads
``coalesce(column, JSON)``, so it is right before and after. Unsafe is only an older web that
imports RIS files and writes the hash to the JSON alone: a file it opens after this
migration would not be recognised later.

The downgrade drops the strategies. It does not put the keys back: code at 0111 reads the
columns first, and 0109's downgrade writes the JSON again for older code.

Revision ID: 0112_search_strategies
Revises: 0111_screening_policies
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0112_search_strategies"
down_revision = "0111_screening_policies"
branch_labels = None
depends_on = None

_TABLE = "search_strategies"


def _link(column: str, target: str, ondelete: str) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_TABLE}_{column}_fkey"),
        nullable=False,
    )


def _timestamp(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        _TABLE,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("project_id", "projects", "CASCADE"),
        sa.Column("document", JSONB(), nullable=False),
        sa.Column("row_version", sa.BigInteger(), nullable=False, server_default=sa.text("1")),
        _link("created_by", "profiles", "RESTRICT"),
        _link("updated_by", "profiles", "RESTRICT"),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        # SHORT names: the "ck" convention expands them to ck_search_strategies_<name>.
        sa.CheckConstraint("row_version >= 1", name="row_version"),
        sa.CheckConstraint("jsonb_typeof(document) = 'object'", name="document"),
        sa.UniqueConstraint("project_id", name="search_strategies_project_id_key"),
        schema="public",
    )
    for column in ("created_by", "updated_by"):
        op.create_index(f"ix_{_TABLE}_{column}", _TABLE, [column], schema="public")

    op.execute("ALTER TABLE public.search_strategies ENABLE ROW LEVEL SECURITY;")
    op.execute(
        "CREATE POLICY search_strategies_select ON public.search_strategies "
        "FOR SELECT TO authenticated "
        "USING (public.is_project_member(project_id, (SELECT auth.uid())));"
    )
    op.execute("REVOKE ALL ON public.search_strategies FROM anon, authenticated;")
    op.execute("GRANT SELECT ON public.search_strategies TO authenticated;")

    op.execute(
        "UPDATE public.article_sync_runs "
        "SET file_name = coalesce(file_name, failure_summary #>> '{file,name}'), "
        "file_sha256 = coalesce(file_sha256, failure_summary #>> '{file,sha256}'), "
        "failure_summary = failure_summary #- '{file,name}' #- '{file,sha256}' "
        "WHERE source = 'ris' AND (failure_summary #> '{file,name}' IS NOT NULL "
        "OR failure_summary #> '{file,sha256}' IS NOT NULL);"
    )


def downgrade() -> None:
    op.drop_table(_TABLE, schema="public")
