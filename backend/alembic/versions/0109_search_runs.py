"""Create ``search_runs`` and give the import tables the file and record ids.

A search run is one search of one source for a project's review. ``article_sync_runs`` may
point to it (same project, checked at commit) and keeps the imported file's name and hash in
columns; ``article_sync_events`` keeps the record's id in its source.

``search_runs`` has one member ``SELECT`` policy over ``public.is_project_member``; every
client write privilege is revoked (``anon`` loses everything), so writes go through the API.

The file name and hash of the RIS runs are COPIED into the columns. The JSON keys stay,
because the old container still reads them until the new one is healthy; a later migration
removes them (spec 8.4).

The migration is one transaction and holds its locks to the commit, so the indexes and the
copy run under them: until then every read and write of ``article_sync_runs`` and
``article_sync_events`` waits (import polling, PRISMA and Methods included), and so does every
write to ``projects`` and ``profiles``. ``lock_timeout`` bounds only its own wait: a lock it
cannot get in 10 seconds fails the upgrade and leaves 0108 as it was.

The downgrade loses the searches and the record ids. It first writes the file name and hash
of the runs the new code wrote back into the JSON, where the old code looks for them.

Revision ID: 0109_search_runs
Revises: 0108_review_type_scoping
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0109_search_runs"
down_revision = "0108_review_type_scoping"
branch_labels = None
depends_on = None

_TABLE = "search_runs"
_RUNS = "article_sync_runs"
_EVENTS = "article_sync_events"
_RUN_SEARCH_FKEY = "article_sync_runs_search_run_fkey"


def _uuid(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(name, PG_UUID(as_uuid=True), nullable=nullable)


def _link(column: str, target: str, ondelete: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_TABLE}_{column}_fkey"),
        nullable=nullable,
    )


def _text(name: str, *, nullable: bool = True) -> sa.Column:
    return sa.Column(name, sa.Text(), nullable=nullable)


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
        _link("created_by", "profiles", "RESTRICT"),
        _text("source", nullable=False),
        _text("kind", nullable=False),
        _text("source_label"),
        _text("platform"),
        _text("limits_note"),
        _text("not_imported_reason"),
        _text("query_text"),
        sa.Column("searched_on", sa.Date(), nullable=False),
        _text("query_origin", nullable=False),
        sa.Column("reported_count", sa.Integer(), nullable=True),
        sa.Column("source_detail", JSONB(), nullable=True),
        sa.Column("strategy_snapshot", JSONB(), nullable=True),
        sa.Column("found_ids", JSONB(), nullable=True),
        sa.Column("corrections", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True), nullable=True),
        _link("withdrawn_by", "profiles", "RESTRICT", nullable=True),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        # SHORT names: the "ck" convention expands them to ck_search_runs_<name>.
        sa.CheckConstraint(
            "source IN ('pubmed','embase','central','scopus','wos','lilacs','ictrp',"
            "'clinicaltrials','other')",
            name="source",
        ),
        sa.CheckConstraint(
            "(source = 'other' AND kind IN ('database','register')) "
            "OR (source IN ('ictrp','clinicaltrials') AND kind = 'register') "
            "OR (source NOT IN ('other','ictrp','clinicaltrials') AND kind = 'database')",
            name="kind",
        ),
        sa.CheckConstraint(
            "(source = 'other') = (source_label IS NOT NULL)", name="label_with_other"
        ),
        sa.CheckConstraint(
            "source_label IS NULL OR char_length(btrim(source_label)) BETWEEN 1 AND 200",
            name="label_len",
        ),
        sa.CheckConstraint(
            "query_origin IN ('run_here','as_copied','changed','pasted','not_recorded')",
            name="query_origin",
        ),
        sa.CheckConstraint(
            "query_origin NOT IN ('changed','pasted','run_here') "
            "OR char_length(btrim(coalesce(query_text, ''))) > 0",
            name="query_text",
        ),
        sa.CheckConstraint("reported_count IS NULL OR reported_count >= 0", name="reported_count"),
        sa.CheckConstraint("jsonb_typeof(corrections) = 'array'", name="corrections"),
        sa.CheckConstraint(
            "(withdrawn_at IS NULL) = (withdrawn_by IS NULL)", name="withdrawn_pair"
        ),
        sa.UniqueConstraint("project_id", "id", name="uq_search_runs_project_id_id"),
        schema="public",
    )
    # project_id leads the unique index above; the other FK columns need their own.
    op.create_index("ix_search_runs_created_by", _TABLE, ["created_by"], schema="public")
    op.create_index(
        "ix_search_runs_withdrawn_by",
        _TABLE,
        ["withdrawn_by"],
        schema="public",
        postgresql_where=sa.text("withdrawn_by IS NOT NULL"),
    )

    op.execute("ALTER TABLE public.search_runs ENABLE ROW LEVEL SECURITY;")
    op.execute(
        "CREATE POLICY search_runs_select ON public.search_runs FOR SELECT "
        "USING (public.is_project_member(project_id, (SELECT auth.uid())));"
    )
    op.execute("REVOKE ALL ON public.search_runs FROM anon, authenticated;")
    op.execute("GRANT SELECT ON public.search_runs TO authenticated;")

    op.add_column(_RUNS, _uuid("search_run_id", nullable=True), schema="public")
    op.add_column(_RUNS, _text("file_name"), schema="public")
    op.add_column(_RUNS, _text("file_sha256"), schema="public")
    op.create_foreign_key(
        _RUN_SEARCH_FKEY,
        _RUNS,
        _TABLE,
        ["project_id", "search_run_id"],
        ["project_id", "id"],
        source_schema="public",
        referent_schema="public",
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_index(
        "ix_article_sync_runs_project_search",
        _RUNS,
        ["project_id", "search_run_id"],
        schema="public",
    )
    op.add_column(_EVENTS, _text("source_record_id"), schema="public")
    op.create_index("ix_article_sync_events_article_id", _EVENTS, ["article_id"], schema="public")
    op.create_index(
        "ix_article_sync_events_project_record",
        _EVENTS,
        ["project_id", "source_record_id"],
        schema="public",
        postgresql_where=sa.text("source_record_id IS NOT NULL"),
    )
    op.execute(
        "UPDATE public.article_sync_runs "
        "SET file_name = failure_summary #>> '{file,name}', "
        "file_sha256 = failure_summary #>> '{file,sha256}' "
        "WHERE source = 'ris' AND failure_summary #>> '{file,sha256}' IS NOT NULL;"
    )


def downgrade() -> None:
    # Only the runs the new code wrote: the older ones kept their JSON keys.
    op.execute(
        "UPDATE public.article_sync_runs "
        "SET failure_summary = jsonb_set(coalesce(failure_summary, '{}'), '{file}', "
        "coalesce(failure_summary -> 'file', '{}') "
        "|| jsonb_build_object('name', file_name, 'sha256', file_sha256)) "
        "WHERE source = 'ris' AND file_sha256 IS NOT NULL "
        "AND failure_summary #>> '{file,sha256}' IS NULL;"
    )
    op.drop_index("ix_article_sync_events_project_record", _EVENTS, schema="public")
    op.drop_index("ix_article_sync_events_article_id", _EVENTS, schema="public")
    op.drop_column(_EVENTS, "source_record_id", schema="public")
    op.drop_index("ix_article_sync_runs_project_search", _RUNS, schema="public")
    op.drop_constraint(_RUN_SEARCH_FKEY, _RUNS, schema="public", type_="foreignkey")
    for column in ("file_sha256", "file_name", "search_run_id"):
        op.drop_column(_RUNS, column, schema="public")
    op.drop_table(_TABLE, schema="public")
