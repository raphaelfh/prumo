"""Create ``external_selections``: reports chosen outside prumo.

A manager records that an article was selected outside prumo (hand search, a
registry, an earlier review) with a source, an optional date and a note. The
row is the only fact stored; whether the report is in the external review scope
is derived on read (the internal screening outcome wins, spec 5.6).

Soft removal: ``removed_at``/``removed_by`` travel together (CHECK). One row per
``(project_id, article_id)``; a re-selection after a removal reuses the row
(the API clears the removal columns), so nothing else is ever updated in place.

RLS enabled in this migration: ONE member ``SELECT`` policy over
``public.is_project_member``, limited to active rows (``removed_at IS NULL``; the
selection is not blind: every member reads source and date), no INSERT/UPDATE/DELETE policy, and every client write
privilege revoked (``anon`` loses everything), so writes go through the API only.
``created_by``/``removed_by`` are ``RESTRICT`` as ``article_duplicate_verdicts.decided_by``;
``project_id``/``article_id`` cascade.

Additive; writes no rows. Downgrade drops the table: selections recorded under
this revision are lost.

Revision ID: 0098_external_selections
Revises: 0097_project_protocol_metadata
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0098_external_selections"
down_revision = "0097_project_protocol_metadata"
branch_labels = None
depends_on = None

_TABLE = "external_selections"


def _link(column: str, target: str, ondelete: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_TABLE}_{column}_fkey"),
        nullable=nullable,
    )


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("project_id", "projects", "CASCADE"),
        _link("article_id", "articles", "CASCADE"),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("selected_on", sa.Date(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        _link("created_by", "profiles", "RESTRICT"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        _link("removed_by", "profiles", "RESTRICT", nullable=True),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("char_length(btrim(source)) BETWEEN 1 AND 200", name="source_len"),
        sa.CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="note_len"),
        sa.CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        sa.UniqueConstraint("project_id", "article_id", name="uq_external_selections_article"),
        schema="public",
    )
    # project_id leads the unique index above; the other FK columns need their own.
    op.create_index(f"ix_{_TABLE}_article_id", _TABLE, ["article_id"], schema="public")
    op.create_index(f"ix_{_TABLE}_created_by", _TABLE, ["created_by"], schema="public")
    op.create_index(
        f"ix_{_TABLE}_removed_by",
        _TABLE,
        ["removed_by"],
        schema="public",
        postgresql_where=sa.text("removed_by IS NOT NULL"),
    )

    op.execute(f'ALTER TABLE "public"."{_TABLE}" ENABLE ROW LEVEL SECURITY;')
    op.execute(
        f'CREATE POLICY "{_TABLE}_select" ON "public"."{_TABLE}" FOR SELECT '
        'USING ("removed_at" IS NULL AND '
        '"public"."is_project_member"("project_id", (SELECT "auth"."uid"())));'
    )
    op.execute(f'REVOKE ALL ON "public"."{_TABLE}" FROM "anon";')
    op.execute(
        f'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "public"."{_TABLE}" '
        'FROM "authenticated";'
    )


def downgrade() -> None:
    op.drop_table(_TABLE, schema="public")
