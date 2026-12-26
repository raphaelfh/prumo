"""Create ``search_suggestion_runs`` and ``search_suggestion_decisions``.

A run is one request for AI-suggested terms for one concept of the search strategy: who
asked, the engine and prompt it ran with, its candidates and how it ended. A project has at
most one open run per concept (``uq_search_suggestion_runs_open``) and one run per request
(``uq_search_suggestion_runs_request``). A decision says that a person accepted or dismissed
one candidate, named by its index. Decisions are append-only: the 0081 trigger refuses
UPDATE and DELETE for every role but the owner. Foreign-key actions run as the owner, so a
project delete cascades, and deleting a person leaves the rows without their name.

Members read both tables (one ``SELECT`` policy over ``public.is_project_member``). Every
client write privilege is revoked, and ``anon`` loses everything: writes go through the API.

``ai_usage_ledger.pass_kind`` accepts ``suggest``: the CHECK is dropped and re-added
``NOT VALID`` then validated, as in 0106. It comes last, because the migration is one
transaction and its locks last until it commits: from that DROP on, the ledger is closed to
reads and writes, scan included, and ``NOT VALID`` shortens nothing here. Count its rows
before a deploy. ``projects`` and ``profiles`` can be read but not written meanwhile: the
new foreign keys lock them (SHARE ROW EXCLUSIVE). A lock it cannot get in 10 seconds fails
the upgrade.

``env.py`` runs every pending revision in ONE transaction. Deployed with earlier ones, their
locks too last until this one has scanned the ledger, and a failure here undoes them all: the
database stays at the revision that was deployed, which need not be 0114.

The downgrade deletes the ``suggest`` ledger rows BEFORE narrowing the CHECK, which would
refuse them, then drops both tables. It loses every run, every decision and the record of
the usage of those calls. Ledger rows of every other kind stay, and so do the terms that
people added to their strategies. From each DROP to the commit it closes the ledger, and
then ``projects`` and ``profiles``, to reads and writes; it too gives up on a lock after 10
seconds.

Revision ID: 0115_search_suggestions
Revises: 0114_screening_entry
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0115_search_suggestions"
down_revision = "0114_screening_entry"
branch_labels = None
depends_on = None

_RUNS = "search_suggestion_runs"
_DECISIONS = "search_suggestion_decisions"

_PASS_WIDE = (
    "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen', 'draft', 'suggest')"
)
_PASS_NARROW = "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen', 'draft')"


def _pass_kind(expression: str) -> None:
    # Raw DDL names the full constraint (``ck_<table>_<name>``).
    op.execute("ALTER TABLE public.ai_usage_ledger DROP CONSTRAINT ck_ai_usage_ledger_pass_kind")
    op.execute(
        "ALTER TABLE public.ai_usage_ledger ADD CONSTRAINT ck_ai_usage_ledger_pass_kind "
        f"CHECK ({expression}) NOT VALID"
    )
    op.execute(
        "ALTER TABLE public.ai_usage_ledger VALIDATE CONSTRAINT ck_ai_usage_ledger_pass_kind"
    )


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _link(table: str, column: str, target: str, ondelete: str) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=ondelete == "SET NULL",
    )


def _created_at() -> sa.Column:
    # clock_timestamp(), not now(): the newest run of a concept is the latest INSERT.
    return sa.Column(
        "created_at",
        sa.DateTime(timezone=True),
        server_default=sa.func.clock_timestamp(),
        nullable=False,
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        _RUNS,
        _id(),
        _link(_RUNS, "project_id", "projects", "CASCADE"),
        _link(_RUNS, "created_by", "profiles", "SET NULL"),
        sa.Column("request_id", PG_UUID(as_uuid=True), nullable=False),
        sa.Column("concept_id", sa.Text(), nullable=False),
        sa.Column("strategy_version", sa.BigInteger(), nullable=False),
        sa.Column("sends_question", sa.Boolean(), nullable=False),
        sa.Column("engine", JSONB(), nullable=False),
        sa.Column("prompt", JSONB(), nullable=False),
        _created_at(),
        sa.Column("deadline", sa.DateTime(timezone=True), nullable=False),
        sa.Column("claimed_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("outcome", sa.Text()),
        sa.Column("error_code", sa.Text()),
        sa.Column("candidates", JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column("unknown_headings", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("unchecked_headings", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("generation_snapshot", JSONB()),
        # SHORT names: the "ck" convention expands them to ck_search_suggestion_runs_<name>.
        sa.CheckConstraint("outcome IN ('done', 'nothing', 'failed')", name="outcome"),
        sa.CheckConstraint("(finished_at IS NULL) = (outcome IS NULL)", name="finished_shape"),
        sa.CheckConstraint(
            "(error_code IS NOT NULL) = (outcome IS NOT DISTINCT FROM 'failed')",
            name="error_shape",
        ),
        # CASE: jsonb_array_length raises on anything but an array.
        sa.CheckConstraint(
            "CASE WHEN jsonb_typeof(candidates) = 'array' "
            "THEN jsonb_array_length(candidates) <= 20 ELSE false END",
            name="candidates",
        ),
        sa.CheckConstraint("char_length(concept_id) BETWEEN 1 AND 36", name="concept_id"),
        sa.UniqueConstraint("project_id", "request_id", name="uq_search_suggestion_runs_request"),
        schema="public",
    )
    op.create_index(
        "uq_search_suggestion_runs_open",
        _RUNS,
        ["project_id", "concept_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("finished_at IS NULL"),
    )
    op.create_index(
        "ix_search_suggestion_runs_concept_created",
        _RUNS,
        ["project_id", "concept_id", sa.text("created_at DESC")],
        schema="public",
    )
    op.create_index(f"ix_{_RUNS}_created_by", _RUNS, ["created_by"], schema="public")

    op.create_table(
        _DECISIONS,
        _id(),
        _link(_DECISIONS, "project_id", "projects", "CASCADE"),
        _link(_DECISIONS, "run_id", _RUNS, "CASCADE"),
        sa.Column("candidate", sa.SmallInteger(), nullable=False),
        sa.Column("verdict", sa.Text(), nullable=False),
        _link(_DECISIONS, "decided_by", "profiles", "SET NULL"),
        _created_at(),
        sa.CheckConstraint("candidate BETWEEN 0 AND 19", name="candidate"),
        sa.CheckConstraint("verdict IN ('accepted', 'dismissed')", name="verdict"),
        sa.UniqueConstraint(
            "run_id", "candidate", "verdict", name="uq_search_suggestion_decisions_verdict"
        ),
        schema="public",
    )
    for column in ("project_id", "decided_by"):
        op.create_index(f"ix_{_DECISIONS}_{column}", _DECISIONS, [column], schema="public")
    op.execute(
        "CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE "
        f"ON public.{_DECISIONS} FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_append_only_change();"
    )

    for table in (_RUNS, _DECISIONS):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(
            f"CREATE POLICY {table}_select ON public.{table} FOR SELECT TO authenticated "
            "USING (public.is_project_member(project_id, (SELECT auth.uid())));"
        )
        op.execute(f"REVOKE ALL ON public.{table} FROM anon, authenticated;")
        op.execute(f"GRANT SELECT ON public.{table} TO authenticated;")
    _pass_kind(_PASS_WIDE)


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("DELETE FROM public.ai_usage_ledger WHERE pass_kind = 'suggest'")
    _pass_kind(_PASS_NARROW)
    op.drop_table(_DECISIONS, schema="public")
    op.drop_table(_RUNS, schema="public")
